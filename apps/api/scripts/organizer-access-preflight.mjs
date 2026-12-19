/* global console, process, URL */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";
import { organizerBaseline } from "./organizer-access-baseline.mjs";

const connectionString =
  process.env.DATABASE_URL ?? "postgres://biketrips:biketrips@localhost:5432/biketrips";
const databaseUrl = new URL(connectionString);
const localHosts = new Set(["localhost", "127.0.0.1", "::1"]);

if (!localHosts.has(databaseUrl.hostname) && process.env.ALLOW_NONLOCAL_PREFLIGHT !== "true") {
  throw new Error("Refusing a non-local preflight without ALLOW_NONLOCAL_PREFLIGHT=true");
}

const client = new pg.Client({ connectionString });
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDirectory, "../../..");

async function rows(sql) {
  const result = await client.query(sql);
  return result.rows;
}

async function count(sql) {
  const result = await client.query(sql);
  return result.rows[0].count;
}

await client.connect();

try {
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const integrity = await organizerBaseline(client);

  // Usernames are matched case-insensitively by the backfill but stored case-sensitively.
  // Two profiles sharing a lowercased handle make leader attribution a coin flip, so they
  // have to be resolved by a human before the migration runs.
  const duplicateUsernames = await rows(`
    SELECT lower(telegram_username) AS username,
      array_agg(id::text ORDER BY id) AS organizer_ids,
      array_agg(kind ORDER BY id) AS kinds
    FROM organizers
    WHERE telegram_username IS NOT NULL
    GROUP BY lower(telegram_username)
    HAVING count(*) > 1
    ORDER BY lower(telegram_username)
  `);
  const nativeWithoutCreator = await rows(`
    SELECT trip.id FROM trips trip
    LEFT JOIN organizers organizer ON organizer.id = trip.organizer_id
    LEFT JOIN users rider ON rider.id = organizer.user_id
    WHERE trip.source = 'native' AND rider.id IS NULL
    ORDER BY trip.id
  `);
  const placeholderUsersWithDependencies = await rows(`
    SELECT rider.id FROM users rider
    WHERE EXISTS (
      SELECT 1 FROM organizers organizer
      WHERE organizer.user_id = rider.id AND organizer.is_claimed = false
    )
    AND (
      EXISTS (SELECT 1 FROM trip_participants item WHERE item.user_id = rider.id)
      OR EXISTS (SELECT 1 FROM waitlist_entries item WHERE item.user_id = rider.id)
      OR EXISTS (SELECT 1 FROM telegram_accounts item WHERE item.user_id = rider.id)
    )
    ORDER BY rider.id
  `);

  // PRD 13.5: the organizer chain ends at the source channel. A trip whose posts span no
  // source or several sources has no channel to fall back to, so it needs a manual decision
  // before the switch — otherwise it stays the only kind of trip without an organizer.
  const importedTripsChainCannotFill = await rows(`
    SELECT trip.id
    FROM trips trip
    WHERE trip.source <> 'native'
      AND trip.imported_organizer_id IS NULL
      AND (
        SELECT count(DISTINCT post.source_id)
        FROM imported_posts post
        WHERE post.trip_id = trip.id
      ) <> 1
    ORDER BY trip.id
  `);

  const report = {
    generatedAt: new Date().toISOString(),
    integrity,
    organizers: await rows(`
      SELECT kind, is_claimed, count(*)::int AS count
      FROM organizers
      GROUP BY kind, is_claimed
      ORDER BY kind, is_claimed
    `),
    duplicateTelegramUsernameGroups: duplicateUsernames.length,
    duplicateTelegramUsernames: duplicateUsernames,
    importedTripsByAttribution: await rows(`
      SELECT
        source,
        imported_organizer_id IS NOT NULL AS has_imported_organizer,
        count(*)::int AS count
      FROM trips
      WHERE source <> 'native'
      GROUP BY source, imported_organizer_id IS NOT NULL
      ORDER BY source, has_imported_organizer
    `),
    importedTripsWithoutImportedPostSource: await count(`
      SELECT count(*)::int AS count
      FROM trips trip
      WHERE trip.source <> 'native'
        AND NOT EXISTS (
          SELECT 1
          FROM imported_posts post
          WHERE post.trip_id = trip.id AND post.source_id IS NOT NULL
        )
    `),
    importedTripsChainCannotFill: importedTripsChainCannotFill.length,
    tripsNeedingFallbackReview: await count(`
      SELECT count(*)::int AS count FROM trips t
      LEFT JOIN organizers o ON o.id=t.imported_organizer_id
      WHERE t.source <> 'native' AND (o.id IS NULL OR o.kind='channel')
    `),
    placeholderUsersWithUnexpectedDependencies: placeholderUsersWithDependencies.length,
    channelOrganizersUsedAsImportedOrganizer: await count(`
      SELECT count(*)::int AS count
      FROM trips trip
      JOIN organizers organizer ON organizer.id = trip.imported_organizer_id
      WHERE organizer.kind = 'channel'
    `),
    duplicateClubNameGroups: await count(`
      SELECT count(*)::int AS count FROM (
        SELECT lower(trim(display_name))
        FROM organizers
        WHERE kind = 'club'
        GROUP BY lower(trim(display_name))
        HAVING count(*) > 1
      ) duplicates
    `),
    nativeTripsWithoutExistingCreator: nativeWithoutCreator.length,
    // Baseline for reconcile: the same checksum and counts must survive the migration.
    publicTripIdentityChecksum: (await rows(`
      SELECT md5(COALESCE(string_agg(id::text || ':' || public_slug || ':' || COALESCE(source_url, ''), '|' ORDER BY id), '')) AS value
      FROM trips
    `))[0].value,
    preservationCounts: {
      trips: await count("SELECT count(*)::int AS count FROM trips"),
      tripParticipants: await count("SELECT count(*)::int AS count FROM trip_participants"),
      waitlistEntries: await count("SELECT count(*)::int AS count FROM waitlist_entries"),
      routeFiles: await count("SELECT count(*)::int AS count FROM route_files"),
      importedPosts: await count("SELECT count(*)::int AS count FROM imported_posts"),
    },
  };

  const blockers = [
    {
      key: "duplicate_telegram_username",
      reason: "Profiles share a case-insensitive Telegram handle; leader attribution would be arbitrary",
      ids: duplicateUsernames.map((row) => row.username),
    },
    {
      key: "native_trip_without_creator",
      reason: "Native trip has no existing user behind its organizer",
      ids: nativeWithoutCreator.map((row) => row.id),
    },
    {
      key: "placeholder_user_with_dependencies",
      reason: "Unclaimed placeholder user owns participants, waitlist entries or a Telegram account",
      ids: placeholderUsersWithDependencies.map((row) => row.id),
    },
    {
      key: "imported_trip_without_single_source",
      reason: "Imported trip has no single source, so the organizer chain cannot fill it; attribute it manually",
      ids: importedTripsChainCannotFill.map((row) => row.id),
    },
  ].filter((item) => item.ids.length > 0);

  report.ok = blockers.length === 0;
  report.blockers = blockers;

  await client.query("ROLLBACK");

  const outputDirectory = path.join(workspaceRoot, "storage");
  await mkdir(outputDirectory, { recursive: true });
  const outputPath = path.join(
    outputDirectory,
    `organizer-access-preflight-${report.generatedAt.replaceAll(":", "-")}.json`
  );
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(JSON.stringify(report, null, 2));
  console.log(`Preflight report: ${outputPath}`);
  if (report.tripsNeedingFallbackReview > 0) {
    console.warn(`${report.tripsNeedingFallbackReview} imports lack a person or club. Check the fallback queue after migration.`);
  }
  if (!report.ok) {
    console.error(`Preflight blocked: ${blockers.map((item) => item.key).join(", ")}. Resolve the listed ids first.`);
    process.exitCode = 1;
  }
} finally {
  await client.end();
}