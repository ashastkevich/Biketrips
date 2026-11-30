/* global console, process, URL */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import pg from "pg";

const adminConnectionString =
  process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://biketrips:biketrips@localhost:5432/biketrips";
const adminUrl = new URL(adminConnectionString);
const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);

if (!localHosts.has(adminUrl.hostname)) {
  throw new Error("The migration verification database must be local");
}

const databaseName = `biketrips_access_${randomUUID().replaceAll("-", "")}`;
const testUrl = new URL(adminConnectionString);
testUrl.pathname = `/${databaseName}`;
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDirectory, "../../..");
const adminClient = new pg.Client({ connectionString: adminConnectionString });
let testClient;

function runMigration(command) {
  const result = spawnSync("npm", ["run", command, "-w", "@biketrips/api"], {
    cwd: workspaceRoot,
    env: { ...process.env, DATABASE_URL: testUrl.toString() },
    stdio: "inherit",
  });
  assert.equal(result.status, 0, `${command} must succeed`);
}

async function revertThrough(migrationName) {
  const executed = await rows("SELECT name FROM migrations ORDER BY timestamp DESC");
  assert.ok(executed.length > 0, `Cannot revert through ${migrationName}: no migrations remain`);
  const targetIndex = executed.findIndex((row) => row.name.startsWith(migrationName));
  assert.notEqual(targetIndex, -1, `${migrationName} must still be applied`);
  for (let index = 0; index <= targetIndex; index += 1) runMigration("migration:revert");
}

async function rows(sql, parameters = []) {
  const result = await testClient.query(sql, parameters);
  return result.rows;
}

async function insertUser(name) {
  const result = await testClient.query("INSERT INTO users (name) VALUES ($1) RETURNING id", [
    name,
  ]);
  return result.rows[0].id;
}

async function insertOrganizer(userId, kind, displayName) {
  const result = await testClient.query(
    `INSERT INTO organizers (user_id, kind, display_name, is_claimed)
     VALUES ($1, $2, $3, true) RETURNING id`,
    [userId, kind, displayName]
  );
  return result.rows[0].id;
}

async function expectViolation(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code);
    return true;
  });
}

async function assertFoundationTables(expected) {
  const expectedTables = [
    "audit_events",
    "organizer_aliases",
    "organizer_claim_requests",
    "organizer_external_identities",
    "organizer_invitations",
    "organizer_memberships",
    "trip_leaders",
  ];
  const result = await rows(
    "SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name = ANY($1)",
    [expectedTables]
  );
  assert.deepEqual(
    result.map((row) => row.table_name).sort(),
    expected ? expectedTables.sort() : []
  );
}

try {
  await adminClient.connect();
  await adminClient.query(`CREATE DATABASE "${databaseName}"`);
  testClient = new pg.Client({ connectionString: testUrl.toString() });
  await testClient.connect();

  runMigration("migration:run");
  await assertFoundationTables(true);

  const expandedColumns = await rows(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (
        (table_name = 'organizers' AND column_name IN ('avatar_url', 'city_id', 'verified_at', 'claimed_at', 'archived_at'))
        OR (table_name = 'trips' AND column_name IN ('created_by_user_id', 'import_source_id', 'management_mode', 'source_sync_mode'))
        OR (table_name = 'import_sources' AND column_name IN ('external_id', 'attribution_mode', 'default_organizer_id'))
        OR (table_name = 'imported_posts' AND column_name IN ('organizer_resolution', 'attribution_status', 'attribution_reviewed_by_user_id', 'attribution_reviewed_at', 'source_revision', 'source_revision_received_at'))
      )
  `);
  assert.equal(expandedColumns.length, 18);

  const mergeColumn = await rows(`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'organizers' AND column_name = 'merged_into_organizer_id'`);
  assert.equal(mergeColumn.length, 1);
  // Revert by name: a single migration:revert would undo whichever migration is newest.
  await revertThrough("AddOrganizerMergeTarget");
  const revertedMergeColumn = await rows(`SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'organizers' AND column_name = 'merged_into_organizer_id'`);
  assert.equal(revertedMergeColumn.length, 0);
  runMigration("migration:run");

  const legacyColumns = await rows(`
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND ((table_name = 'organizers' AND column_name IN ('user_id', 'is_claimed'))
        OR (table_name = 'trips' AND column_name = 'imported_organizer_id'))
  `);
  assert.equal(legacyColumns.length, 3, "expand must preserve legacy columns");

  const ownerId = await insertUser("Owner");
  const secondUserId = await insertUser("Second user");
  const thirdUserId = await insertUser("Third user");
  const clubId = await insertOrganizer(ownerId, "club", "Test club");
  const firstPersonId = await insertOrganizer(secondUserId, "person", "First leader");
  const secondPersonId = await insertOrganizer(thirdUserId, "person", "Second leader");

  const clubOperationColumns = await rows(`
    SELECT table_name, column_name FROM information_schema.columns
    WHERE table_schema = 'public'
      AND ((table_name = 'organizer_invitations' AND column_name = 'previous_owner_role')
        OR (table_name = 'telegram_login_nonces' AND column_name = 'purpose'))
  `);
  assert.equal(clubOperationColumns.length, 2);
  const leaderInvitationColumn = await rows(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'organizer_invitations'
      AND column_name = 'trip_leader_id'
  `);
  assert.equal(leaderInvitationColumn.length, 1);
  // Revert A9/A6/A5 and the named A4 migration without fragile command counts.
  await revertThrough("LinkTripLeaderInvitations");
  const revertedLeaderInvitationColumn = await rows(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'organizer_invitations'
      AND column_name = 'trip_leader_id'
  `);
  assert.equal(revertedLeaderInvitationColumn.length, 0);
  runMigration("migration:run");

  await revertThrough("AddClubOperations");
  const revertedClubOperationColumns = await rows(`
    SELECT column_name FROM information_schema.columns
    WHERE table_schema = 'public'
      AND ((table_name = 'organizer_invitations' AND column_name = 'previous_owner_role')
        OR (table_name = 'telegram_login_nonces' AND column_name = 'purpose'))
  `);
  assert.equal(revertedClubOperationColumns.length, 0);
  runMigration("migration:run");

  // Re-run owner backfill against rows inserted before the rollback checks.
  await revertThrough("BackfillOrganizerOwnerMemberships");
  runMigration("migration:run");

  // The attribution backfill must be exercised on rows that exist BEFORE it runs.
  // Inserting a trip after every migration would leave that migration untested here.
  await revertThrough("BackfillOrganizerTripAttribution");
  const backfillCityId = (await rows("SELECT id FROM cities ORDER BY slug LIMIT 1"))[0].id;
  const channelUserId = await insertUser("Import channel placeholder");
  const importedLeaderUserId = await insertUser("Imported leader");
  const channelOrganizerId = (await rows(
    `INSERT INTO organizers (user_id, kind, display_name, is_claimed)
     VALUES ($1, 'channel', 'Import channel', false) RETURNING id`,
    [channelUserId]
  ))[0].id;
  const importedPersonId = (await rows(
    `INSERT INTO organizers (user_id, kind, display_name, is_claimed, telegram_username)
     VALUES ($1, 'person', 'Imported leader', false, 'imported_leader') RETURNING id`,
    [importedLeaderUserId]
  ))[0].id;
  const importSourceId = (await rows(
    `INSERT INTO import_sources (handle, title, organizer_id, city_id)
     VALUES ('verify-source', 'Verify source', $1, $2) RETURNING id`,
    [channelOrganizerId, backfillCityId]
  ))[0].id;
  const importedTripId = (await rows(
    `INSERT INTO trips (
      organizer_id, imported_organizer_id, city_id, title, description, start_at,
      start_location_name, public_slug, source, source_url
    ) VALUES ($1, $2, $3, 'Imported ride', 'Test', now() + interval '1 day', 'Park', $4, 'telegram_import', $5)
    RETURNING id`,
    [channelOrganizerId, importedPersonId, backfillCityId, randomUUID(), `https://example.invalid/${randomUUID()}`]
  ))[0].id;
  await rows(
    `INSERT INTO imported_posts (source_id, trip_id, message_id, url, posted_at, text, text_hash, status)
     VALUES ($1, $2, 1, 'https://t.me/verify/1', now(), 'Post', $3, 'imported')`,
    [importSourceId, importedTripId, randomUUID()]
  );
  runMigration("migration:run");

  const switchedTrip = (await rows(
    `SELECT organizer_id, imported_organizer_id, created_by_user_id, import_source_id,
      management_mode, source_sync_mode
     FROM trips WHERE id = $1`,
    [importedTripId]
  ))[0];
  assert.deepEqual(switchedTrip, {
    organizer_id: importedPersonId,
    imported_organizer_id: importedPersonId,
    created_by_user_id: null,
    import_source_id: importSourceId,
    management_mode: "platform",
    source_sync_mode: "automatic",
  }, "attribution backfill must switch a pre-existing imported trip");
  assert.deepEqual(
    await rows(
      "SELECT person_organizer_id, can_manage, is_public FROM trip_leaders WHERE trip_id = $1",
      [importedTripId]
    ),
    [{ person_organizer_id: importedPersonId, can_manage: false, is_public: true }],
    "historical leader is public but gets no management rights"
  );
  assert.deepEqual(
    await rows("SELECT attribution_status FROM imported_posts WHERE trip_id = $1", [importedTripId]),
    [{ attribution_status: "resolved" }]
  );

  const cityId = (await rows("SELECT id FROM cities ORDER BY slug LIMIT 1"))[0].id;
  const tripId = (
    await rows(
      `INSERT INTO trips (
        organizer_id, city_id, title, description, start_at, start_location_name, public_slug
      ) VALUES ($1, $2, 'Test trip', 'Test', now(), 'Test location', $3)
      RETURNING id`,
      [clubId, cityId, randomUUID()]
    )
  )[0].id;

  const backfilledOwners = await rows(
    `SELECT organizer_id, claimed_at IS NOT NULL AS has_claimed_at
     FROM organizer_memberships membership
     INNER JOIN organizers organizer ON organizer.id = membership.organizer_id
     WHERE membership.organizer_id = ANY($1)
       AND membership.role = 'owner'
       AND membership.status = 'active'
       AND membership.user_id = organizer.user_id
       AND membership.created_by_user_id = organizer.user_id`,
    [[clubId, firstPersonId, secondPersonId]]
  );
  assert.equal(backfilledOwners.length, 3);
  assert.ok(backfilledOwners.every((row) => row.has_claimed_at));

  await expectViolation(
    testClient.query(
      `INSERT INTO organizer_memberships (organizer_id, user_id, role)
       VALUES ($1, $2, 'owner')`,
      [clubId, secondUserId]
    ),
    "23505"
  );
  await expectViolation(
    testClient.query(
      `INSERT INTO organizer_memberships (organizer_id, user_id, role)
       VALUES ($1, $2, 'trip_organizer')`,
      [clubId, ownerId]
    ),
    "23505"
  );
  await testClient.query(
    `INSERT INTO organizer_memberships (organizer_id, user_id, role, status, revoked_at)
     VALUES ($1, $2, 'trip_organizer', 'revoked', now())`,
    [clubId, ownerId]
  );

  await testClient.query(
    `INSERT INTO trip_leaders (trip_id, person_organizer_id, status, is_primary, can_manage)
     VALUES ($1, $2, 'active', true, true)`,
    [tripId, firstPersonId]
  );
  await expectViolation(
    testClient.query(
      `INSERT INTO trip_leaders (trip_id, person_organizer_id, status, is_primary)
       VALUES ($1, $2, 'active', true)`,
      [tripId, secondPersonId]
    ),
    "23505"
  );
  await expectViolation(
    testClient.query(
      `INSERT INTO trip_leaders (trip_id, person_organizer_id, status, is_primary)
       VALUES ($1, $2, 'active', false)`,
      [tripId, firstPersonId]
    ),
    "23505"
  );
  await testClient.query(
    `INSERT INTO trip_leaders (trip_id, person_organizer_id, status, revoked_at)
     VALUES ($1, $2, 'revoked', now())`,
    [tripId, firstPersonId]
  );

  await expectViolation(
    testClient.query(
      `INSERT INTO organizer_invitations (
        kind, organizer_id, trip_id, role, token_hash, invited_by_user_id, expires_at
      ) VALUES ('club_membership', $1, $2, 'admin', $3, $4, now() + interval '7 days')`,
      [clubId, tripId, randomUUID(), ownerId]
    ),
    "23514"
  );

  await revertThrough("BackfillOrganizerOwnerMemberships");
  const ownersAfterBackfillRevert = await rows(
    "SELECT count(*)::int AS count FROM organizer_memberships WHERE role = 'owner'"
  );
  assert.equal(ownersAfterBackfillRevert[0].count, 0);

  await revertThrough("AddOrganizerAccessFoundation");
  await assertFoundationTables(false);
  const organizersAfterRevert = await rows(
    "SELECT count(*)::int AS count FROM organizers WHERE id = ANY($1)",
    [[clubId, firstPersonId, secondPersonId]]
  );
  assert.equal(organizersAfterRevert[0].count, 3, "revert must preserve legacy organizers");

  runMigration("migration:run");
  await assertFoundationTables(true);

  console.log("Organizer access migration verification passed");
} finally {
  if (testClient) {
    await testClient.end();
  }
  await adminClient.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
  await adminClient.end();
}
