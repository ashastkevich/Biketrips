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
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { RouteFileEntity } from "../../infrastructure/database/entities/route-file.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripUpdateEntity } from "../../infrastructure/database/entities/trip-update.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import { OrganizerAccessService } from "../organizers/organizer-access.service.js";
import { TripsService, type ImportedTripFields } from "../trips/trips.service.js";
import { TripImportsService } from "./trip-imports.service.js";

const adminUrlValue = process.env.TEST_DATABASE_ADMIN_URL;
const describeDatabase = describe.skipIf(!adminUrlValue);
let adminClient: pg.Client;
let dataSource: DataSource;
let trips: TripsService;
let imports: TripImportsService;
let databaseName = "";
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
    const created = await trips.createImported(fields, {
      importSourceId: source.id, organizerId: null, importedOrganizerId: null,
      cityId: city.id, moderationComment: null,
      leaders: [{ personOrganizerId: club.id, isPrimary: false }],
    });
    expect(created).toMatchObject({ organizerId: null, managementMode: "platform", sourceSyncMode: "automatic" });
    expect(await dataSource.getRepository(TripLeaderEntity).findOneByOrFail({ tripId: created.id }))
      .toMatchObject({ status: "active", isPublic: true, canManage: false, source: "telegram_import" });

    const post = await dataSource.getRepository(ImportedPostEntity).save({
      sourceId: source.id, messageId: 1, url: fields.sourceUrl, postedAt: new Date(),
      text: fields.description, textHash: "hash", kind: "single_trip", status: "imported",
      tripId: created.id, attributionStatus: "unknown",
    });
    const reviewed = await imports.reviewAttribution(post.id, club.id, owner.id);
    expect(reviewed).toMatchObject({ organizerId: club.id, status: "resolved" });
    expect((await dataSource.getRepository(ImportedPostEntity).findOneByOrFail({ id: post.id }))
      .attributionReviewedByUserId).toBe(owner.id);

    await expect(trips.takeOverImported(created.id, { id: outsider.id, role: "user" }))
      .rejects.toMatchObject({ status: 403 });
    const takenOver = await trips.takeOverImported(created.id, { id: owner.id, role: "user" });
    expect(takenOver).toMatchObject({ managementMode: "organizer", sourceSyncMode: "compare" });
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
    await expect(imports.reviewSourceRevision(created.id, false, { id: outsider.id, role: "user" }))
      .rejects.toMatchObject({ status: 403 });
    await imports.reviewSourceRevision(created.id, true, { id: owner.id, role: "user" });
    const applied = await dataSource.getRepository(TripEntity).findOneByOrFail({ id: created.id });
    expect(applied.title).toBe("Reviewed source title");
    expect(applied.externalRegistrationUrl).toBe(originalRegistration);
    expect(applied.sourceUrl).toBe(originalSource);
    expect((await dataSource.getRepository(ImportedPostEntity).findOneByOrFail({ id: post.id })).sourceRevision).toBeNull();

    post.sourceRevision = { kind: "cancellation", url: fields.sourceUrl };
    post.sourceRevisionReceivedAt = new Date();
    await dataSource.getRepository(ImportedPostEntity).save(post);
    await imports.reviewSourceRevision(created.id, true, { id: owner.id, role: "user" });
    expect((await dataSource.getRepository(TripEntity).findOneByOrFail({ id: created.id })).status).toBe("cancelled");
    expect(cancelledNotifications).toHaveLength(1);
    expect(cancelledNotifications[0]).toMatchObject({ id: created.id, status: "cancelled" });

    const audit = await dataSource.getRepository(AuditEventEntity).find({ where: { tripId: created.id } });
    expect(audit.map((event) => event.action)).toEqual(expect.arrayContaining([
      "import.attribution_reviewed", "trip.taken_over", "import.source_revision_applied",
    ]));
  });
});
