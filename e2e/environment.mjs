import pg from "pg";

const databaseName = "biketrips_e2e";
const adminUrl = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://biketrips:biketrips@localhost:5432/biketrips";
const admin = new URL(adminUrl);
if (!new Set(["localhost", "127.0.0.1", "::1"]).has(admin.hostname)) throw new Error("E2E requires a local PostgreSQL server");

const users = [
  ["00000000-0000-4000-8000-000000000101", "E2E Owner", "owner", "owner@e2e.test"],
  ["00000000-0000-4000-8000-000000000102", "E2E Admin", "admin", "admin@e2e.test"],
  ["00000000-0000-4000-8000-000000000103", "E2E Organizer", "organizer", "organizer@e2e.test"],
  ["00000000-0000-4000-8000-000000000104", "E2E Leader", "leader", "leader@e2e.test"],
  ["00000000-0000-4000-8000-000000000105", "E2E Platform", "platform", "platform@e2e.test"],
  ["00000000-0000-4000-8000-000000000106", "E2E Participant", "participant", "participant@e2e.test"],
  ["00000000-0000-4000-8000-000000000107", "E2E Claimant", "claimant", "claimant@e2e.test"],
];

async function prepare() {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  await client.query(`DROP DATABASE IF EXISTS ${databaseName} WITH (FORCE)`);
  await client.query(`CREATE DATABASE ${databaseName}`);
  await client.end();
  console.log(`Prepared local database ${databaseName}`);
}

async function seed() {
  const url = new URL(adminUrl);
  url.pathname = `/${databaseName}`;
  const client = new pg.Client({ connectionString: url.toString() });
  await client.connect();
  const city = await client.query("SELECT id FROM cities ORDER BY name LIMIT 1");
  const cityId = city.rows[0]?.id ?? null;
  for (const [id, name, telegram, email] of users) {
    await client.query(
      `INSERT INTO users (id, name, email, email_verified_at, role, telegram_username, city_id)
       VALUES ($1, $2, $4, NOW(), $5, $3, $6)`,
      [id, name, telegram, email, telegram === "platform" ? "admin" : "user", cityId],
    );
    await client.query(
      `INSERT INTO telegram_accounts (telegram_id, username, first_name, user_id)
       VALUES ($1, $2, $3, $4)`,
      [String(900000 + Number(id.slice(-2))), telegram, name, id],
    );
  }
  await client.query(
    `INSERT INTO organizers (id, user_id, display_name, kind, is_claimed, is_verified, city_id)
     VALUES ('00000000-0000-4000-8000-000000000219', $1, 'E2E Group Club', 'club', false, false, $2)`,
    [users[6][0], cityId],
  );
  await client.query(
    `INSERT INTO organizer_external_identities (organizer_id, provider, external_id, handle, metadata)
     VALUES ('00000000-0000-4000-8000-000000000219', 'telegram_channel', '-1009000000019', 'e2e_group', '{"chatType":"supergroup"}')`,
  );
  await client.query(
    `INSERT INTO organizers (id, user_id, display_name, kind, is_claimed, is_verified, telegram_username, city_id)
     VALUES ('00000000-0000-4000-8000-000000000201', $2, 'E2E Imported Club', 'club', false, false, 'e2e_imported_club', $1)`,
    [cityId, users[6][0]],
  );
  await client.query(
    `INSERT INTO organizer_external_identities
       (organizer_id, provider, external_id, handle, normalized_url, is_verified, metadata)
     VALUES ('00000000-0000-4000-8000-000000000201', 'telegram_channel', '-1009000000001', 'e2e_imported_club', 'https://t.me/e2e_imported_club', false, '{}')`,
  );
  await client.query(
    `INSERT INTO organizers (id, user_id, display_name, kind, is_claimed, is_verified, city_id)
     VALUES ('00000000-0000-4000-8000-000000000209', $1, 'E2E Duplicate', 'club', false, false, $2)`,
    [users[6][0], cityId],
  );
  if (!cityId) throw new Error("E2E seed requires a city");
  const channel = await client.query("SELECT id FROM organizers WHERE kind = 'channel' ORDER BY created_at LIMIT 1");
  const channelId = channel.rows[0]?.id;
  if (!channelId) throw new Error("E2E seed requires an import channel");
  await client.query(
    `INSERT INTO organizers (id, user_id, display_name, kind, is_claimed, is_verified, telegram_username, city_id)
     VALUES ('00000000-0000-4000-8000-000000000202', $1, 'E2E Imported Leader', 'person', true, false, 'leader', $2)`,
    [users[3][0], cityId],
  );
  await client.query(
    `INSERT INTO organizer_memberships (organizer_id, user_id, role, status, created_by_user_id)
     VALUES ('00000000-0000-4000-8000-000000000202', $1, 'owner', 'active', $1)`,
    [users[3][0]],
  );
  await client.query(
    `INSERT INTO import_sources (id, handle, title, organizer_id, city_id, attribution_mode, enabled)
     VALUES ('00000000-0000-4000-8000-000000000301', 'e2e_source', 'E2E Source', $1, $2, 'mixed', false)`,
    [channelId, cityId],
  );
  await client.query(
    `INSERT INTO trips (organizer_id, city_id, title, description, start_at, start_location_name,
                        public_slug, status, moderation_status, source)
     SELECT id, city_id, 'Архивная поездка ' || kind, 'Описание прошедшей поездки',
            now() - interval '7 days', 'Старт', 'archive-' || kind, 'finished', 'approved', 'native'
     FROM organizers WHERE id IN ('00000000-0000-4000-8000-000000000219', '00000000-0000-4000-8000-000000000202')`,
  );
  // Raw SQL fixtures bypass the TypeORM slug subscriber.
  await client.query(`
    WITH profiles AS (
      UPDATE organizers SET public_slug = trim(both '-' FROM regexp_replace(lower(display_name), '[^a-z0-9]+', '-', 'g'))
      WHERE display_name LIKE 'E2E %' AND kind IN ('club', 'person')
      RETURNING id, public_slug
    )
    INSERT INTO organizer_slugs (organizer_id, slug) SELECT id, public_slug FROM profiles
  `);
  const resolution = {
    status: "needs_review",
    organizerId: null,
    leaderPersonOrganizerIds: [],
    leaders: [],
    candidates: [{ organizerId: "00000000-0000-4000-8000-000000000201", displayName: "E2E Imported Club", matchedBy: "alias", evidence: "E2E alias" }],
    reasons: ["needs_admin_review"],
    algorithmVersion: "e2e-v1",
  };
  const revision = {
    kind: "trip",
    title: "E2E Source Ride Updated",
    description: "Обновлённое описание из источника",
    startAt: "2099-09-20T07:00:00.000Z",
    startLocationName: "Новый старт E2E",
    startLat: 55.755864,
    startLng: 37.617698,
    distanceKm: 50,
    paceMin: 20,
    paceMax: 22,
    difficulty: "medium",
    asphaltPercent: 80,
    unpavedPercent: 20,
    unpavedSurfaceDetails: [],
    routeDescription: null,
    equipmentRequirements: null,
    rules: null,
    coverUrl: null,
    externalRegistrationUrl: "https://t.me/e2e_source/1",
    sourceUrl: "https://t.me/e2e_source/1",
  };
  for (const suffix of [1, 2]) {
    const tripId = `00000000-0000-4000-8000-00000000050${suffix}`;
    await client.query(
      `INSERT INTO trips
         (id, title, description, start_at, start_location_name, public_slug, city_id, source, source_url,
          external_registration_url, status, moderation_status, organizer_id, import_source_id, management_mode, source_sync_mode)
       VALUES ($1, $2, 'Импортированная поездка для E2E', '2099-09-20T07:00:00.000Z', 'Старт E2E', $3, $4,
          'telegram_import', $5, $5, 'pending_review', 'pending_review', $6,
          '00000000-0000-4000-8000-000000000301', 'platform', 'automatic')`,
      [tripId, suffix === 1 ? "E2E Source Ride" : "E2E Club Leader Ride", suffix === 1 ? "e2e-source-ride" : "e2e-club-leader-ride", cityId, `https://t.me/e2e_source/${suffix}`, channelId],
    );
    await client.query(
      `INSERT INTO imported_posts
         (id, source_id, message_id, url, posted_at, text, text_hash, status, trip_id, extracted_at,
          attribution_status, organizer_resolution, source_revision, source_revision_received_at, extraction)
       VALUES ($1, '00000000-0000-4000-8000-000000000301', $2, $3, NOW(), $4, $5, 'imported', $6, NOW(),
          'needs_review', $7::jsonb, $8::jsonb, CASE WHEN $8::jsonb IS NULL THEN NULL ELSE NOW() END,
          jsonb_build_object('kind','single_trip','trip',jsonb_build_object('clubName','E2E Imported Club',
            'leaderUsernames',CASE WHEN $2::integer=1 THEN '["legacy_handle"]'::jsonb ELSE '[]'::jsonb END)))`,
      [`00000000-0000-4000-8000-00000000040${suffix}`, suffix, `https://t.me/e2e_source/${suffix}`, suffix === 1 ? "E2E Source Ride" : "E2E Club Leader Ride", `e2e-hash-${suffix}`, tripId, JSON.stringify(resolution), JSON.stringify(suffix === 1 ? revision : { kind: "cancellation" })],
    );
  }
  await client.query(
    `INSERT INTO trip_leaders (trip_id, person_organizer_id, status, is_primary, is_public, can_manage, source, accepted_at)
     VALUES ('00000000-0000-4000-8000-000000000502', '00000000-0000-4000-8000-000000000202', 'active', true, true, false, 'telegram_import', NOW())`,
  );
  await client.query(
    `INSERT INTO imported_posts (source_id, message_id, url, posted_at, text, text_hash, status,
       candidate_trip_id, match_info, organizer_resolution)
     SELECT id, 990, 'https://t.me/MskVelo/990', NOW(), 'E2E copy', 'copy', 'skipped',
       '00000000-0000-4000-8000-000000000502',
       '{"reasons":["Время","Место старта","Название"],"fields":{"title":"E2E repost","startAt":"2099-09-20T07:00:00Z","startLocationName":"Старт E2E"}}',
       '{}' FROM import_sources WHERE lower(handle)='mskvelo'`,
  );
  await client.end();
  console.log(`Seeded ${users.length} E2E accounts`);
}

const mode = process.argv[2];
if (mode === "prepare") await prepare();
else if (mode === "seed") await seed();
else throw new Error("Usage: node e2e/environment.mjs prepare|seed");
