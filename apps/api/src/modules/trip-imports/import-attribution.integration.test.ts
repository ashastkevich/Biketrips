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
});
