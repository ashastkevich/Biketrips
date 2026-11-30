import { randomUUID } from "node:crypto";

import pg from "pg";
import { DataSource, type DataSourceOptions, type QueryRunner } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { appDataSource } from "./data-source.js";
import { BackfillOrganizerTripAttribution1739900000000 } from "./migrations/1739900000000-BackfillOrganizerTripAttribution.js";

const adminUrlValue = process.env.TEST_DATABASE_ADMIN_URL;
const describeDatabase = describe.skipIf(!adminUrlValue);
let adminClient: pg.Client;
let dataSource: DataSource;
let databaseName = "";
let testUrl = "";

async function openDataSource(lastMigrationTimestamp?: number) {
  const migrationClasses = appDataSource.options.migrations as Array<new () => { name: string }>;
  const migrations = migrationClasses
    .filter((migration) => !lastMigrationTimestamp ||
      Number(migration.name.match(/\d+$/)?.[0]) <= lastMigrationTimestamp);
  dataSource = new DataSource({
    ...appDataSource.options,
    url: testUrl,
    migrations,
  } as unknown as DataSourceOptions);
  await dataSource.initialize();
  await dataSource.runMigrations();
}

async function insertUser(name: string): Promise<string> {
  return (await dataSource.query(`INSERT INTO users (name, role) VALUES ($1, 'user') RETURNING id`, [name]))[0].id;
}

async function insertOrganizer(userId: string, name: string, kind: string, claimed: boolean, username?: string) {
  return (await dataSource.query(
    `INSERT INTO organizers (user_id, display_name, kind, is_claimed, telegram_username)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [userId, name, kind, claimed, username ?? null],
  ))[0].id;
}

async function insertTrip(organizerId: string, importedOrganizerId: string | null, slug: string) {
  const cityId = (await dataSource.query(`SELECT id FROM cities WHERE slug = 'moscow'`))[0].id;
  return (await dataSource.query(
    `INSERT INTO trips (
      organizer_id, imported_organizer_id, city_id, title, description,
      start_at, start_location_name, public_slug, source, source_url
    ) VALUES ($1, $2, $3, $4, 'Test', now() + interval '1 day', 'Park', $5, $6, $7)
    RETURNING id`,
    [
      organizerId,
      importedOrganizerId,
      cityId,
      slug,
      slug,
      slug === "native-ride" ? "native" : "telegram_import",
      slug === "native-ride" ? null : `https://example.invalid/${slug}`,
    ],
  ))[0].id;
}

async function insertPost(sourceId: string, tripId: string, messageId: number, extraction?: object) {
  await dataSource.query(
    `INSERT INTO imported_posts (
      source_id, trip_id, message_id, url, posted_at, text, text_hash, status, extraction
    ) VALUES ($1, $2, $3, $4, now(), 'Post', $5, 'imported', $6)`,
    [sourceId, tripId, messageId, `https://t.me/test/${messageId}`, randomUUID(), extraction ?? null],
  );
}

describeDatabase("Organizer attribution backfill", () => {
  beforeAll(async () => {
    const adminUrl = new URL(adminUrlValue!);
    if (!new Set(["localhost", "127.0.0.1", "::1"]).has(adminUrl.hostname)) {
      throw new Error("Backfill integration tests require a local database");
    }
    databaseName = `biketrips_backfill_${randomUUID().replaceAll("-", "")}`;
    adminClient = new pg.Client({ connectionString: adminUrlValue });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    const databaseUrl = new URL(adminUrlValue!);
    databaseUrl.pathname = `/${databaseName}`;
    testUrl = databaseUrl.toString();
  }, 60_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) await dataSource.destroy();
    await adminClient?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminClient?.end();
  });

  it("backfills legacy trips conservatively and survives a non-destructive rollback", async () => {
    await openDataSource(1739400000000);
    const nativeUserId = await insertUser("Native owner");
    const personUserId = await insertUser("Imported person");
    const clubUserId = await insertUser("Imported club placeholder");
    const channelUserId = await insertUser("Channel placeholder");
    const secondChannelUserId = await insertUser("Second channel placeholder");
    const nativeOrganizerId = await insertOrganizer(nativeUserId, "Native owner", "person", true);
    const personId = await insertOrganizer(personUserId, "Imported person", "person", false, "Real_Leader");
    const clubId = await insertOrganizer(clubUserId, "Explicit club", "club", false);
    const channelId = await insertOrganizer(channelUserId, "Source channel", "channel", false);
    const secondChannelId = await insertOrganizer(secondChannelUserId, "Second channel", "channel", false);
    const cityId = (await dataSource.query(`SELECT id FROM cities WHERE slug = 'moscow'`))[0].id;
    const sourceId = (await dataSource.query(
      `INSERT INTO import_sources (handle, title, organizer_id, city_id)
       VALUES ('source', 'Source', $1, $2) RETURNING id`,
      [channelId, cityId],
    ))[0].id;
    const secondSourceId = (await dataSource.query(
      `INSERT INTO import_sources (handle, title, organizer_id, city_id)
       VALUES ('second-source', 'Second source', $1, $2) RETURNING id`,
      [secondChannelId, cityId],
    ))[0].id;

    const nativeTripId = await insertTrip(nativeOrganizerId, null, "native-ride");
    const personTripId = await insertTrip(channelId, personId, "person-ride");
    const clubTripId = await insertTrip(channelId, clubId, "club-ride");
    const channelTripId = await insertTrip(channelId, channelId, "channel-ride");
    const unknownTripId = await insertTrip(channelId, null, "unknown-ride");
    const ambiguousTripId = await insertTrip(channelId, clubId, "ambiguous-ride");
    await insertPost(sourceId, personTripId, 1);
    await insertPost(sourceId, clubTripId, 2, { leaderUsernames: ["@real_leader"] });
    await insertPost(sourceId, channelTripId, 3);
    await insertPost(sourceId, unknownTripId, 4);
    await insertPost(sourceId, ambiguousTripId, 5);
    await insertPost(secondSourceId, ambiguousTripId, 6);
    await dataSource.destroy();

    await openDataSource(1739800000000);
    await dataSource.query(`UPDATE import_sources SET external_id = '-100123' WHERE id = $1`, [sourceId]);
    await dataSource.destroy();
    await openDataSource();

    const trips = (await dataSource.query(
      `SELECT id, public_slug, organizer_id, imported_organizer_id, created_by_user_id,
        import_source_id, management_mode, source_sync_mode
       FROM trips WHERE id = ANY($1)`,
      [[nativeTripId, personTripId, clubTripId, channelTripId, unknownTripId, ambiguousTripId]],
    )) as Record<string, string | null>[];
    const byId = new Map(trips.map((trip) => [trip.id, trip]));
    expect(byId.get(nativeTripId)).toMatchObject({
      organizer_id: nativeOrganizerId,
      created_by_user_id: nativeUserId,
      import_source_id: null,
      management_mode: "organizer",
    });
    expect(byId.get(personTripId)).toMatchObject({
      organizer_id: personId,
      imported_organizer_id: personId,
      created_by_user_id: null,
      import_source_id: sourceId,
      management_mode: "platform",
      source_sync_mode: "automatic",
    });
    expect(byId.get(clubTripId)).toMatchObject({ organizer_id: clubId, import_source_id: sourceId });
    expect(byId.get(channelTripId)).toMatchObject({ organizer_id: channelId, import_source_id: sourceId });
    expect(byId.get(unknownTripId)).toMatchObject({ organizer_id: null, import_source_id: sourceId });
    expect(byId.get(ambiguousTripId)).toMatchObject({ organizer_id: clubId, import_source_id: null });

    expect(await dataSource.query(
      `SELECT trip_id, person_organizer_id, is_primary, is_public, can_manage
       FROM trip_leaders WHERE trip_id = ANY($1) ORDER BY trip_id`,
      [[personTripId, clubTripId, channelTripId]],
    )).toEqual(expect.arrayContaining([
      { trip_id: personTripId, person_organizer_id: personId, is_primary: true, is_public: true, can_manage: false },
      { trip_id: clubTripId, person_organizer_id: personId, is_primary: true, is_public: true, can_manage: false },
    ]));

    expect(await dataSource.query(
      `SELECT trip_id, attribution_status FROM imported_posts WHERE trip_id = ANY($1) ORDER BY trip_id`,
      [[personTripId, clubTripId, channelTripId, unknownTripId, ambiguousTripId]],
    )).toEqual(expect.arrayContaining([
      { trip_id: personTripId, attribution_status: "resolved" },
      { trip_id: clubTripId, attribution_status: "resolved" },
      { trip_id: channelTripId, attribution_status: "needs_review" },
      { trip_id: unknownTripId, attribution_status: "unknown" },
      { trip_id: ambiguousTripId, attribution_status: "needs_review" },
    ]));
    expect(await dataSource.query(
      `SELECT provider, external_id, handle FROM organizer_external_identities WHERE organizer_id = $1`,
      [channelId],
    )).toEqual([{ provider: "telegram_channel", external_id: "-100123", handle: "source" }]);

    const countsBefore = (await dataSource.query(`SELECT
      (SELECT count(*)::int FROM trip_leaders) AS leaders,
      (SELECT count(*)::int FROM organizer_aliases) AS aliases,
      (SELECT count(*)::int FROM organizer_external_identities) AS identities`))[0];
    await new BackfillOrganizerTripAttribution1739900000000().up({
      query: (sql: string, parameters?: unknown[]) => dataSource.query(sql, parameters),
    } as QueryRunner);
    expect((await dataSource.query(`SELECT
      (SELECT count(*)::int FROM trip_leaders) AS leaders,
      (SELECT count(*)::int FROM organizer_aliases) AS aliases,
      (SELECT count(*)::int FROM organizer_external_identities) AS identities`))[0]).toEqual(countsBefore);

    await dataSource.undoLastMigration();
    expect((await dataSource.query(`SELECT organizer_id FROM trips WHERE id = $1`, [personTripId]))[0].organizer_id)
      .toBe(personId);
    await dataSource.runMigrations();
    expect((await dataSource.query(`SELECT
      (SELECT count(*)::int FROM trip_leaders) AS leaders,
      (SELECT count(*)::int FROM organizer_aliases) AS aliases,
      (SELECT count(*)::int FROM organizer_external_identities) AS identities`))[0]).toEqual(countsBefore);
  }, 60_000);
});
