import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { DataSource, type DataSourceOptions } from "typeorm";

import { appDataSource } from "../../infrastructure/database/data-source.js";
import { AuditEventEntity } from "../../infrastructure/database/entities/audit-event.entity.js";
import { CityEntity } from "../../infrastructure/database/entities/city.entity.js";
import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { ImportedPostEntity } from "../../infrastructure/database/entities/imported-post.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerAliasEntity } from "../../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { RouteFileEntity } from "../../infrastructure/database/entities/route-file.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripUpdateEntity } from "../../infrastructure/database/entities/trip-update.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import { OrganizerAccessService } from "../organizers/organizer-access.service.js";
import { ImportedOrganizerResolverService } from "../organizers/imported-organizer-resolver.service.js";
import { TripsService, type ImportedTripFields } from "../trips/trips.service.js";
import { ImportSettingsService } from "./import-settings.service.js";
import { TripImportsService } from "./trip-imports.service.js";

const adminUrlValue = process.env.TEST_DATABASE_ADMIN_URL;
const describeDatabase = describe.skipIf(!adminUrlValue);
let adminClient: pg.Client;
let dataSource: DataSource;
let trips: TripsService;
let imports: TripImportsService;
let databaseName = "";
const changedNotifications: TripEntity[] = [];
const cancelledNotifications: TripEntity[] = [];

const fields: ImportedTripFields = {
  title: "Imported ride",
  description: "Source description",
  startAt: new Date(Date.now() + 86400_000),
  startLocationName: "Park",
  startLat: null,
  startLng: null,
  distanceKm: null,
  paceMin: null,
  paceMax: null,
  difficulty: null,
  asphaltPercent: null,
  unpavedPercent: null,
  unpavedSurfaceDetails: [],
  routeDescription: null,
  equipmentRequirements: null,
  rules: null,
  sourceUrl: "https://t.me/source/1",
  externalRegistrationUrl: "https://t.me/source/1",
};

describeDatabase("Import attribution and takeover PostgreSQL integration", () => {
  beforeAll(async () => {
    const adminUrl = new URL(adminUrlValue!);
    if (!new Set(["localhost", "127.0.0.1", "::1"]).has(adminUrl.hostname)) {
      throw new Error("Import integration tests require a local database");
    }
    databaseName = `biketrips_import_${randomUUID().replaceAll("-", "")}`;
    adminClient = new pg.Client({ connectionString: adminUrlValue });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    const testUrl = new URL(adminUrlValue!);
    testUrl.pathname = `/${databaseName}`;
    dataSource = new DataSource({ ...appDataSource.options, url: testUrl.toString() } as DataSourceOptions);
    await dataSource.initialize();
    await dataSource.runMigrations();
    const access = new OrganizerAccessService(
      dataSource.getRepository(OrganizerMembershipEntity),
      dataSource.getRepository(TripLeaderEntity),
    );
    trips = new TripsService(
      dataSource.getRepository(TripEntity),
      dataSource.getRepository(TripUpdateEntity),
      dataSource.getRepository(OrganizerEntity),
      dataSource.getRepository(UserEntity),
      dataSource.getRepository(CityEntity),
      dataSource.getRepository(RouteFileEntity),
      {
        enqueueTripCancelled: async (trip: TripEntity) => { cancelledNotifications.push(trip); },
        enqueueTripKeyChanges: async () => undefined,
        enqueueModerationSubmitted: async () => undefined,
        enqueueOrganizerEvent: async () => undefined,
      } as unknown as NotificationsService,
      access,
      dataSource,
    );
    imports = new TripImportsService(
      dataSource.getRepository(ImportSourceEntity),
      dataSource.getRepository(ImportedPostEntity),
      trips,
      {} as never,
      {
        enqueueTripCancelled: async (trip: TripEntity) => { cancelledNotifications.push(trip); },
        enqueueTripKeyChanges: async (trip: TripEntity) => { changedNotifications.push(trip); },
        enqueueOrganizerEvent: async () => undefined,
      } as never,
      {} as never,
      dataSource,
    );
  }, 60_000);

  afterAll(async () => {
    await dataSource?.destroy();
    await adminClient?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminClient?.end();
  });

  it("reviews unknown attribution, takes over safely and reviews source changes without losing registration", async () => {
    const owner = await dataSource.getRepository(UserEntity).save({ name: "Owner", role: "user" });
    const outsider = await dataSource.getRepository(UserEntity).save({ name: "Outsider", role: "user" });
    const club = await dataSource.getRepository(OrganizerEntity).save({
      userId: owner.id, kind: "club", displayName: "Club", isClaimed: true, isVerified: false,
    });
    await dataSource.getRepository(OrganizerMembershipEntity).save({
      organizerId: club.id, userId: owner.id, role: "owner", status: "active", createdByUserId: owner.id,
    });
    const city = await dataSource.getRepository(CityEntity).findOneByOrFail({ slug: "moscow" });
    const source = await dataSource.getRepository(ImportSourceEntity).save({
      handle: `source-${randomUUID()}`, title: "Source", organizerId: club.id,
      cityId: city.id, attributionMode: "mixed", enabled: true,
    });
    // Last step of the organizer chain (PRD 13.5): an unclaimed club standing for the channel.
    const placeholder = await dataSource.getRepository(UserEntity).save({ name: "Channel", role: "user" });
    const channelCandidate = await dataSource.getRepository(OrganizerEntity).save({
      userId: placeholder.id, kind: "club", displayName: "Source channel", isClaimed: false, isVerified: false,
    });
    const created = await trips.createImported(fields, {
      importSourceId: source.id, organizerId: channelCandidate.id, importedOrganizerId: channelCandidate.id,
      cityId: city.id, moderationComment: null,
      leaders: [{ personOrganizerId: club.id, isPrimary: false }],
    });
    expect(created).toMatchObject({
      organizerId: channelCandidate.id, managementMode: "platform", sourceSyncMode: "automatic",
    });
    expect(await dataSource.getRepository(TripLeaderEntity).findOneByOrFail({ tripId: created.id }))
      .toMatchObject({ status: "active", isPublic: true, canManage: false, source: "telegram_import" });

    const post = await dataSource.getRepository(ImportedPostEntity).save({
      sourceId: source.id, messageId: 1, url: fields.sourceUrl, postedAt: new Date(),
      text: fields.description, textHash: "hash", kind: "single_trip", status: "imported",
      tripId: created.id, attributionStatus: "unknown",
    });
    const secondary = await dataSource.getRepository(ImportedPostEntity).save({
      sourceId: source.id, messageId: 99, url: "https://t.me/source/99", postedAt: new Date(),
      text: fields.description, textHash: "secondary", kind: "single_trip", status: "imported",
      tripId: created.id, attributionStatus: "resolved", secondary: true,
      organizerResolution: { organizerId: channelCandidate.id },
    });
    await expect(imports.reviewAttribution(secondary.id, club.id, owner.id)).rejects.toMatchObject({ status: 409 });
    await expect(imports.applyManualAttribution(secondary.id, {leaderRefs:[]}, owner.id)).rejects.toMatchObject({status:409});
    // IMP-027: a filled organizer proves nothing, takeover waits for a confirmed attribution.
    // The owner even manages the fallback club, so only the attribution gate can stop them.
    await dataSource.getRepository(OrganizerMembershipEntity).save({
      organizerId: channelCandidate.id, userId: owner.id, role: "owner", status: "active",
      createdByUserId: owner.id,
    });
    await expect(trips.takeOverImported(created.id, { id: owner.id, role: "user" }))
      .rejects.toMatchObject({ status: 400 });
    await imports.reviewAttribution(post.id, null, owner.id);
    await expect(trips.takeOverImported(created.id, { id: owner.id, role: "user" }))
      .rejects.toMatchObject({ status: 400 });
    const reviewed = await imports.reviewAttribution(post.id, club.id, owner.id);
    expect(reviewed).toMatchObject({ organizerId: club.id, status: "resolved" });
    expect((await dataSource.getRepository(ImportedPostEntity).findOneByOrFail({ id: post.id }))
      .attributionReviewedByUserId).toBe(owner.id);

    await expect(trips.takeOverImported(created.id, { id: outsider.id, role: "user" }))
      .rejects.toMatchObject({ status: 403 });
    await dataSource.getRepository(TripEntity).update(created.id, { status: "published" });
    const takenOver = await trips.takeOverImported(created.id, { id: owner.id, role: "user" });
    expect(takenOver).toMatchObject({ managementMode: "organizer", sourceSyncMode: "compare" });
    await expect(imports.applyManualAttribution(post.id, { leaderRefs: [] }, owner.id)).rejects.toMatchObject({ status: 409 });
    await expect(imports.reviewAttribution(post.id, null, owner.id)).rejects.toMatchObject({ status: 409 });
    const originalRegistration = takenOver.externalRegistrationUrl;
    const originalSource = takenOver.sourceUrl;

    await expect(trips.updateImported(created.id, { ...fields, title: "Changed in source" }, null))
      .resolves.toBe("locked");
    await expect(trips.cancelImported(created.id)).resolves.toBe(false);
    post.sourceRevision = {
      ...fields, kind: "trip", title: "Reviewed source title", startAt: fields.startAt.toISOString(),
    } as unknown as Record<string, unknown>;
    post.sourceRevisionReceivedAt = new Date();
    await dataSource.getRepository(ImportedPostEntity).save(post);
    const reviewer = { id: owner.id, role: "user" as const };
    const preview = await imports.previewSourceRevision(created.id, reviewer);
    expect(preview.changes).toContainEqual(expect.objectContaining({
      field: "title", before: fields.title, after: "Reviewed source title",
    }));
    expect(preview.canApply).toBe(true);
    await expect(imports.previewSourceRevision(created.id, { id: outsider.id, role: "user" }))
      .rejects.toMatchObject({ status: 403 });
    await expect(imports.reviewSourceRevision(created.id, false, { id: outsider.id, role: "user" }, preview.version))
      .rejects.toMatchObject({ status: 403 });
    await dataSource.getRepository(TripEntity).update(created.id, { title: "Local update" });
    await expect(imports.reviewSourceRevision(created.id, true, reviewer, preview.version)).rejects.toMatchObject({ status: 409 });
    const refreshed = await imports.previewSourceRevision(created.id, reviewer);
    await imports.reviewSourceRevision(created.id, true, reviewer, refreshed.version);
    const applied = await dataSource.getRepository(TripEntity).findOneByOrFail({ id: created.id });
    expect(applied.title).toBe("Reviewed source title");
    expect(applied.externalRegistrationUrl).toBe(originalRegistration);
    expect(applied.sourceUrl).toBe(originalSource);
    expect((await dataSource.getRepository(ImportedPostEntity).findOneByOrFail({ id: post.id })).sourceRevision).toBeNull();

    expect(changedNotifications).toHaveLength(1);
    post.sourceRevision = { kind: "unrecognized", url: fields.sourceUrl };
    post.sourceRevisionReceivedAt = new Date();
    await dataSource.getRepository(ImportedPostEntity).save(post);
    const unknown = await imports.previewSourceRevision(created.id, reviewer);
    expect(unknown.canApply).toBe(false);
    await expect(imports.reviewSourceRevision(created.id, true, reviewer, unknown.version)).rejects.toMatchObject({ status: 400 });
    await imports.reviewSourceRevision(created.id, false, reviewer, unknown.version);
    expect((await dataSource.getRepository(TripEntity).findOneByOrFail({ id: created.id })).title).toBe(applied.title);

    post.sourceRevision = { kind: "cancellation", url: fields.sourceUrl };
    post.sourceRevisionReceivedAt = new Date();
    await dataSource.getRepository(ImportedPostEntity).save(post);
    const cancellation = await imports.previewSourceRevision(created.id, reviewer);
    expect(cancellation).toMatchObject({ kind: "cancellation", canApply: true, changes: [] });
    await expect(imports.reviewSourceRevision(created.id, false, reviewer, refreshed.version)).rejects.toMatchObject({ status: 409 });
    await imports.reviewSourceRevision(created.id, true, reviewer, cancellation.version);
    await expect(imports.reviewSourceRevision(created.id, true, reviewer, cancellation.version)).rejects.toMatchObject({ status: 404 });
    expect((await dataSource.getRepository(TripEntity).findOneByOrFail({ id: created.id })).status).toBe("cancelled");
    expect(cancelledNotifications).toHaveLength(1);
    expect(cancelledNotifications[0]).toMatchObject({ id: created.id, status: "cancelled" });

    const audit = await dataSource.getRepository(AuditEventEntity).find({ where: { tripId: created.id } });
    expect(audit.map((event) => event.action)).toEqual(expect.arrayContaining([
      "import.attribution_reviewed", "trip.taken_over", "import.source_revision_applied",
    ]));
  });

  it("IMP-029 applies a moderator's correction and keeps it through a later source edit", async () => {
    const resolver = new ImportedOrganizerResolverService(
      dataSource.getRepository(OrganizerEntity),
      dataSource.getRepository(UserEntity),
      dataSource.getRepository(OrganizerAliasEntity),
      dataSource.getRepository(OrganizerExternalIdentityEntity),
      dataSource.getRepository(TelegramAccountEntity),
      dataSource.getRepository(ImportSourceEntity),
    );
    const editor = new TripImportsService(
      dataSource.getRepository(ImportSourceEntity),
      dataSource.getRepository(ImportedPostEntity),
      trips,
      {} as never,
      { enqueueTripCancelled: async () => undefined, enqueueOrganizerEvent: async () => undefined } as never,
      resolver,
      dataSource,
    );
    const admin = await dataSource.getRepository(UserEntity).save({ name: "Moderator", role: "admin" });
    const channelUser = await dataSource.getRepository(UserEntity).save({ name: "Channel", role: "user" });
    const channel = await dataSource.getRepository(OrganizerEntity).save({
      userId: channelUser.id, kind: "channel", displayName: "Source channel", isClaimed: false,
    });
    const candidate = await dataSource.getRepository(OrganizerEntity).save({
      userId: channelUser.id, kind: "club", displayName: "Source channel", isClaimed: false,
    });
    const city = await dataSource.getRepository(CityEntity).findOneByOrFail({ slug: "moscow" });
    const source = await dataSource.getRepository(ImportSourceEntity).save({
      handle: `editor-${randomUUID()}`, title: "Source", organizerId: channel.id,
      fallbackOrganizerId: candidate.id, cityId: city.id, attributionMode: "mixed", enabled: true,
    });
    const rideFields = { ...fields, sourceUrl: "https://t.me/editor/7" };
    const created = await trips.createImported(rideFields, {
      importSourceId: source.id, organizerId: candidate.id, importedOrganizerId: candidate.id,
      cityId: city.id, moderationComment: null, leaders: [],
    });
    const post = await dataSource.getRepository(ImportedPostEntity).save({
      sourceId: source.id, messageId: 7, url: rideFields.sourceUrl, postedAt: new Date(),
      text: "Ведут Анна и Пётр, вопросы @petr", textHash: `hash-${randomUUID()}`,
      kind: "single_trip", status: "imported", tripId: created.id, attributionStatus: "unknown",
      extraction: {
        schemaVersion: 2, kind: "single_trip", kindReason: "Анонс", confidence: "high", notes: null,
        trip: {
          title: "Imported ride",
          startDate: null, startTime: null, endDate: null,
          startLocationName: "Park", startLat: null, startLng: null, finishLocationName: null,
          distanceKm: null, paceMinKmh: null, paceMaxKmh: null,
          asphaltPercent: null, unpavedPercent: null, unpavedSurfaceDetails: [],
          difficulty: null, difficultyIsGuess: false, isPaid: false, priceText: null, minAge: null,
          registrationUrl: null, routeUrl: null, routeDescription: null,
          equipmentRequirements: null, rules: null,
          attribution: {
            organizations: [{
              name: "Велоклуб Тест", role: "organizer", telegram: "testclub", url: null,
              evidence: "организует Велоклуб Тест", confidence: "high",
            }],
            people: [
              { name: "Анна", telegram: "anna_lead", role: "leader", evidence: "ведёт Анна", confidence: "high" },
              { name: "Пётр", telegram: "petr_lead", role: "leader", evidence: "ведёт Пётр", confidence: "high" },
            ],
            contacts: [{
              label: "Вопросы", telegram: "petr_lead", url: null, role: "questions", evidence: "вопросы @petr",
            }],
            sourceUsage: "third_party_announcement",
          },
        },
      } as unknown as Record<string, unknown>,
    });

    const options = await resolver.describeAttributionOptions(
      (post.extraction as never as { trip: { attribution: never } }).trip.attribution,
    );
    // The same person named as a leader and as a contact is offered once, with the leader role.
    expect(options.map((option) => option.displayName)).toEqual(["Велоклуб Тест", "Анна", "Пётр"]);
    expect(options.map((option) => option.isContact)).toEqual([false, false, false]);

    await expect(editor.applyManualAttribution(post.id, { version: "stale", leaderRefs: [] }, admin.id))
      .rejects.toMatchObject({ status: 409 });
    const applied = await editor.applyManualAttribution(post.id, {
      organizerRef: "organization:0",
      leaderRefs: ["person:0", "person:1"],
      primaryLeaderRef: "person:1",
      registrationUrl: "https://t.me/anna_lead",
    }, admin.id);
    expect(applied.status).toBe("resolved");

    const corrected = await trips.getBySlugOrId(created.id);
    expect(corrected.organizer?.displayName).toBe("Велоклуб Тест");
    expect(corrected.organizer?.kind).toBe("club");
    expect(corrected.externalRegistrationUrl).toBe("https://t.me/anna_lead");
    expect(corrected.sourceSyncMode).toBe("compare");
    const leaders = corrected.leaders.filter((leader) => leader.status === "active");
    expect(leaders).toHaveLength(2);
    expect(leaders.find((leader) => leader.isPrimary)?.personOrganizer.displayName).toBe("Пётр");
    expect(leaders.every((leader) => leader.source === "manual" && !leader.canManage)).toBe(true);
    const reviewedPost = await dataSource.getRepository(ImportedPostEntity).findOneByOrFail({ id: post.id });
    expect(reviewedPost.attributionStatus).toBe("resolved");
    expect(reviewedPost.attributionReviewedByUserId).toBe(admin.id);
    expect(reviewedPost.organizerResolution?.leaderPersonOrganizerIds).toEqual([
      leaders.find(row => row.isPrimary)!.personOrganizerId,
      leaders.find(row => !row.isPrimary)!.personOrganizerId,
    ]);

    // The channel edits its post: the manual choice must survive, the edit waits for review.
    const outcome = await trips.updateImported(
      created.id,
      { ...rideFields, title: "Changed in the channel" },
      "Пост изменён",
      {
        importSourceId: source.id, organizerId: candidate.id, importedOrganizerId: candidate.id,
        cityId: city.id, moderationComment: null, leaders: [],
      },
    );
    expect(outcome).toBe("locked");
    const afterEdit = await trips.getBySlugOrId(created.id);
    expect(afterEdit.organizer?.displayName).toBe("Велоклуб Тест");
    expect(afterEdit.externalRegistrationUrl).toBe("https://t.me/anna_lead");
    expect(afterEdit.leaders.filter((leader) => leader.status === "active")).toHaveLength(2);
    expect(afterEdit.title).toBe(rideFields.title);

    // A leader the post cannot represent is offered as its own profile, so it is never dropped.
    const outsiderUser = await dataSource.getRepository(UserEntity).save({ name: "Guest leader", role: "user" });
    const guest = await dataSource.getRepository(OrganizerEntity).save({
      userId: outsiderUser.id, kind: "person", displayName: "Guest leader", isClaimed: false,
    });
    await editor.applyManualAttribution(post.id, {
      leaderRefs: [`profile:${guest.id}`, "person:0"],
      primaryLeaderRef: `profile:${guest.id}`,
    }, admin.id);
    const kept = (await trips.getBySlugOrId(created.id)).leaders.filter((leader) => leader.status === "active");
    expect(kept).toHaveLength(2);
    expect(kept.map((leader) => leader.personOrganizer.displayName))
      .toEqual(expect.arrayContaining(["Анна", "Guest leader"]));
    expect(kept.find((leader) => leader.isPrimary)?.personOrganizer.displayName).toBe("Guest leader");
  }, 60_000);
  it.each([
    { mode: "own_club", first: true, day: "11" },
    { mode: "own_club", first: false, day: "12" },
    { mode: "mixed", first: true, day: "13" },
    { mode: "mixed", first: false, day: "14" },
  ] as const)("links $mode announcements, repost first $first", async ({ mode, first, day }) => {
    const city = await dataSource.getRepository(CityEntity).findOneByOrFail({ slug: "moscow" });
    const club = await dataSource.getRepository(OrganizerEntity).findOneByOrFail({ kind:"club" });
    const sources = dataSource.getRepository(ImportSourceEntity);
    const posts = dataSource.getRepository(ImportedPostEntity);
    const make = (handle:string, attributionMode:ImportSourceEntity["attributionMode"]) => sources.save({
      handle, attributionMode, title:handle, organizerId:club.id, cityId:city.id, enabled:true,
    });
    const original = await make("club"+day, mode);
    const copy = await make("copy"+day, "aggregator");
    let messageId = 1;
    let text = "Ride to park";
    const gateway = {
      fetchPosts: async (handle:string) => [{
        channel:handle, messageId, text, postedAt:handle === copy.handle ? "2099-06-01T10:30:00Z" : "2099-06-01T10:00:00Z", url:`https://t.me/${handle}/${messageId}`,
        forwardedFrom:mode === "own_club" && handle === copy.handle && messageId === 1 ? {name:original.title,url:`https://t.me/${original.handle}/1`} : null,
      }],
      extract: async () => ({extraction:{kind:text==="cancel"?"cancellation":"single_trip",trip:{
        title:"Park",startDate:"2099-06-"+day,startTime:"10:00",startLocationName:"Station",
        distanceKm:messageId===1?45:50, paceMinKmh:null,paceMaxKmh:null, startLat:null,startLng:null,
        asphaltPercent:null,unpavedPercent:null, attribution:{sourceUsage:"own_announcement",organizations:[],people:[],contacts:[]},
      }}}),
    };
    const service = new TripImportsService(sources,posts,trips,gateway as never,
      {enqueueImportSummary:async()=>undefined} as never,
      {resolve:async()=>({status:"resolved",organizerId:club.id,leaders:[],reasons:[],candidates:[]})} as never,dataSource);
    const run = async (s:ImportSourceEntity) => {
      await service.runSource(s);
      expect(s.lastError).toBeNull();
      return posts.findOneByOrFail({sourceId:s.id,messageId});
    };
    const a=await run(first?copy:original);
    const b=await run(first?original:copy);
    expect(a.tripId).toBeTruthy();
    expect(b.tripId).toBe(a.tripId);
    expect((await trips.getBySlugOrId(a.tripId!)).importSourceId).toBe(original.id);
    expect((await posts.findOneByOrFail({sourceId: original.id, messageId})).secondary).toBe(false);
    expect((await posts.findOneByOrFail({sourceId: copy.id, messageId})).secondary).toBe(true);
    expect((await trips.getBySlugOrId(a.tripId!)).sourceUrl).toBe(`https://t.me/${original.handle}/1`);
    text="cancel";
    expect((await run(copy)).secondary).toBe(true);
    expect((await trips.getBySlugOrId(a.tripId!)).status).toBe("pending_review");
    messageId=2;
    text="Another ride";
    const pending=await run(copy);
    expect(pending.candidateTripId).toBe(a.tripId);
    expect(pending.tripId).toBeNull();
    const [review]=await service.listDuplicates();
    const decision=first?"copy":"separate";
    const result=await service.decideDuplicate(pending.id,review.version,decision,club.userId);
    expect(result.tripId===a.tripId).toBe(first);
    await expect(service.decideDuplicate(pending.id,review.version,decision,club.userId)).rejects.toThrow();
    expect((await run(copy)).tripId).toBe(result.tripId);
  });

  it.each([true, false])("keeps the club and both leaders when the aggregator names a leader, copy first %s", async first => {
    const city = await dataSource.getRepository(CityEntity).findOneByOrFail({ slug: "moscow" });
    const profiles = dataSource.getRepository(OrganizerEntity);
    const makeProfile = async (displayName: string, kind: "club" | "person") => {
      const user = await dataSource.getRepository(UserEntity).save({ name: displayName, role: "user" });
      return profiles.save({ displayName, kind, userId: user.id, isClaimed: false });
    };
    const club = await makeProfile("Cycling club", "club");
    const anna = await makeProfile("Anna", "person");
    const max = await makeProfile("Max", "person");
    const sources = dataSource.getRepository(ImportSourceEntity);
    const posts = dataSource.getRepository(ImportedPostEntity);
    const common = { title: "Announcements", organizerId: club.id, cityId: city.id, enabled: true };
    const original = await sources.save({ ...common, handle: "direct" + first, attributionMode: "own_club",
      defaultOrganizerId: club.id });
    const copy = await sources.save({ ...common, handle: "digest" + first, attributionMode: "aggregator" });
    const body = "Мы едем в субботу с вокзала к маяку по восточному берегу реки. " +
      "Берите чай и запасную камеру. Встречаемся у башни в 10:00, дистанция 50 км.";
    const gateway = {
      fetchPosts: async (handle: string) => [{
        channel: handle, messageId: 1, url: `https://t.me/${handle}/1`,
        postedAt: handle === copy.handle ? "2099-06-01T10:30:00Z" : "2099-06-01T10:00:00Z",
        text: handle === copy.handle ? body : body + "\nПоддержать наши заезды можно донатом",
      }],
      extract: async () => ({ extraction: { kind: "single_trip", trip: {
        title: "До маяка", startDate: first ? "2099-06-20" : "2099-06-21", startTime: "10:00",
        startLocationName: "Башня", distanceKm: 50, paceMinKmh: null, paceMaxKmh: null,
        startLat: null, startLng: null, asphaltPercent: null, unpavedPercent: null,
        attribution: { sourceUsage: "own_announcement", organizations: [], people: [], contacts: [] },
      } } }),
    };
    const resolver = {
      resolve: async (source: ImportSourceEntity) => {
        const aggregator = source.id === copy.id;
        const ids = aggregator ? [anna.id] : [anna.id, max.id];
        return {
          status: aggregator ? "needs_review" : "resolved", organizerId: aggregator ? anna.id : club.id,
          reasons: aggregator ? ["aggregator_organizer_requires_review"] : ["verified_source_default_rule"],
          leaderPersonOrganizerIds: ids,
          leaders: ids.map(personOrganizerId => ({ personOrganizerId, isPrimary: aggregator })),
        };
      },
    };
    const service = new TripImportsService(sources, posts, trips, gateway as never,
      { enqueueImportSummary: async () => undefined } as never, resolver as never, dataSource);
    for (const source of first ? [copy, original] : [original, copy]) {
      await service.runSource(source);
      expect(source.lastError).toBeNull();
    }
    const main = await posts.findOneByOrFail({ sourceId: original.id });
    const secondary = await posts.findOneByOrFail({ sourceId: copy.id });
    expect(main.tripId).toBeTruthy();
    expect(secondary).toMatchObject({ tripId: main.tripId, secondary: true });
    const trip = await trips.getBySlugOrId(main.tripId!);
    expect(trip).toMatchObject({ organizerId: club.id, importSourceId: original.id, sourceUrl: main.url });
    expect(trip.leaders.map(l => l.personOrganizerId).sort()).toEqual([anna.id, max.id].sort());
    expect(trip.leaders.every(l => !l.canManage)).toBe(true);
  }, 60000);

  it("creates a channel atomically, enforces club eligibility and preserves schedule settings",async()=>{
    const city=await dataSource.getRepository(CityEntity).findOneByOrFail({slug:"moscow"});
    const admin=await dataSource.getRepository(UserEntity).save({name:"Source admin",role:"admin"});
    const service=new ImportSettingsService(dataSource,{fetchPosts: async()=>[{channel:"NewClub"}]} as never);
    const club=(await service.options()).clubs[0]!;
    const input={handle:"@NewClub",title:"New Club",cityId:city.id,enabled:false,attributionMode:"own_club" as const,defaultOrganizerId:club.id,intervalMinutes:45};
    const {id}=await service.save(input,admin.id);
    const saved=(await imports.listSources()).find(s=>s.id===id)!;
    expect(saved).toMatchObject({...input,handle:"NewClub",clubName:club.name});
    await expect(service.save({...input,handle:"newclub"},admin.id)).rejects.toMatchObject({status:409});
    await expect(service.save({...input,attributionMode:"aggregator"},admin.id,id,saved.version)).rejects.toMatchObject({status:400});
    const channel=await dataSource.getRepository(ImportSourceEntity).findOneByOrFail({id});
    await expect(service.save({...input,defaultOrganizerId:channel.organizerId},admin.id,id,saved.version)).rejects.toMatchObject({status:400});
    await service.save({...input,attributionMode:"aggregator",defaultOrganizerId:null,enabled:true,intervalMinutes:null},admin.id,id,saved.version);
    await expect(service.save(input,admin.id,id,saved.version)).rejects.toMatchObject({status:409});
    expect(await dataSource.getRepository(ImportSourceEntity).findOneByOrFail({id})).toMatchObject({enabled:true,defaultOrganizerId:null,intervalMinutes:null});
  });
});
