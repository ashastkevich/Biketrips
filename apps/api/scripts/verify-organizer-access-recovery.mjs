/* global console, process, URL */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import pg from "pg";

const adminConnectionString =
  process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://biketrips:biketrips@localhost:5432/biketrips";
const adminUrl = new URL(adminConnectionString);
if (!new Set(["localhost", "127.0.0.1", "::1"]).has(adminUrl.hostname)) {
  throw new Error("The recovery verification database must be local");
}
for (const command of ["pg_dump", "psql"]) {
  const available = spawnSync("which", [command], { stdio: "ignore" });
  assert.equal(available.status, 0, `${command} is required for recovery verification`);
}

const suffix = randomUUID().replaceAll("-", "");
const sourceName = `biketrips_recovery_source_${suffix}`;
const restoredName = `biketrips_recovery_restored_${suffix}`;
const sourceUrl = new URL(adminConnectionString);
sourceUrl.pathname = `/${sourceName}`;
const restoredUrl = new URL(adminConnectionString);
restoredUrl.pathname = `/${restoredName}`;
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDirectory, "../../..");
const dumpDirectory = path.join(workspaceRoot, "storage", "recovery");
const dumpPath = path.join(dumpDirectory, `organizer-access-${suffix}.sql`);
const adminClient = new pg.Client({ connectionString: adminConnectionString });
let sourceClient;
let restoredClient;

function run(command, args, environment = {}) {
  const result = spawnSync(command, args, {
    cwd: workspaceRoot, env: { ...process.env, ...environment }, stdio: "inherit",
  });
  assert.equal(result.status, 0, `${command} must succeed`);
}

async function counts(client) {
  const result = await client.query(`SELECT
    (SELECT count(*)::int FROM organizers) AS organizers,
    (SELECT count(*)::int FROM organizer_memberships) AS memberships,
    (SELECT count(*)::int FROM trips) AS trips`);
  return result.rows[0];
}

try {
  await mkdir(dumpDirectory, { recursive: true });
  await adminClient.connect();
  await adminClient.query(`CREATE DATABASE "${sourceName}"`);
  run("npm", ["run", "migration:run", "-w", "@biketrips/api"], { DATABASE_URL: sourceUrl.toString() });
  sourceClient = new pg.Client({ connectionString: sourceUrl.toString() });
  await sourceClient.connect();
  const userId = (await sourceClient.query("INSERT INTO users (name) VALUES ('Recovery owner') RETURNING id")).rows[0].id;
  const organizerId = (await sourceClient.query(
    `INSERT INTO organizers (user_id, kind, display_name, is_claimed, claimed_at)
     VALUES ($1, 'club', 'Recovery club', true, now()) RETURNING id`, [userId],
  )).rows[0].id;
  await sourceClient.query(
    `INSERT INTO organizer_memberships (organizer_id, user_id, role, status, created_by_user_id)
     VALUES ($1, $2, 'owner', 'active', $2)`, [organizerId, userId],
  );
  const cityId = (await sourceClient.query("SELECT id FROM cities ORDER BY slug LIMIT 1")).rows[0].id;
  const publicSlug = randomUUID();
  await sourceClient.query(
    `INSERT INTO trips (
      organizer_id, created_by_user_id, city_id, title, description, start_at,
      start_location_name, public_slug, status, moderation_status, management_mode
    ) VALUES ($1, $2, $3, 'Recovery trip', 'Restore check', now() + interval '1 day',
      'Park', $4, 'published', 'approved', 'organizer')`,
    [organizerId, userId, cityId, publicSlug],
  );
  const sourceCounts = await counts(sourceClient);
  run("pg_dump", ["--format=plain", "--no-owner", "--no-privileges", "--file", dumpPath, sourceUrl.toString()]);
  // pg_dump 18 emits this setting, while older PostgreSQL servers reject it.
  const compatibleDump = (await readFile(dumpPath, "utf8")).replace(/^SET transaction_timeout = 0;\r?\n/m, "");
  await writeFile(dumpPath, compatibleDump);
  const backupBytes = (await stat(dumpPath)).size;
  assert.ok(backupBytes > 0, "Backup must not be empty");

  await adminClient.query(`CREATE DATABASE "${restoredName}"`);
  run("psql", ["--set", "ON_ERROR_STOP=1", "--no-psqlrc", "--dbname", restoredUrl.toString(), "--file", dumpPath]);
  restoredClient = new pg.Client({ connectionString: restoredUrl.toString() });
  await restoredClient.connect();
  assert.deepEqual(await counts(restoredClient), sourceCounts);
  const restoredTrip = (await restoredClient.query(
    `SELECT trip.public_slug, trip.title, organizer.display_name, membership.role
     FROM trips trip
     INNER JOIN organizers organizer ON organizer.id = trip.organizer_id
     INNER JOIN organizer_memberships membership ON membership.organizer_id = organizer.id
     WHERE trip.public_slug = $1`, [publicSlug],
  )).rows[0];
  assert.deepEqual(restoredTrip, {
    public_slug: publicSlug, title: "Recovery trip", display_name: "Recovery club", role: "owner",
  });
  console.log(JSON.stringify({
    event: "organizer.access_recovery_verified",
    backupBytes,
    counts: sourceCounts,
    // Report exactly what was compared, not a blanket "related records verified".
    verifiedRelations: ["trip -> organizer", "organizer -> owner membership"],
    verifiedCounts: ["organizers", "organizer_memberships", "trips"],
    notCovered: [
      "trip_participants", "waitlist_entries", "route_files", "trip_leaders",
      "organizer_invitations", "imported_posts", "audit_events",
    ],
  }));
} finally {
  await sourceClient?.end();
  await restoredClient?.end();
  await adminClient.query(`DROP DATABASE IF EXISTS "${restoredName}" WITH (FORCE)`);
  await adminClient.query(`DROP DATABASE IF EXISTS "${sourceName}" WITH (FORCE)`);
  await adminClient.end();
  await unlink(dumpPath).catch(() => undefined);
}
