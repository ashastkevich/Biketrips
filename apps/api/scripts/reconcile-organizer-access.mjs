/* global console, process, URL */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import pg from "pg";

const connectionString =
  process.env.DATABASE_URL ?? "postgres://biketrips:biketrips@localhost:5432/biketrips";
const databaseUrl = new URL(connectionString);
if (!new Set(["localhost", "127.0.0.1", "::1"]).has(databaseUrl.hostname) &&
  process.env.ALLOW_NONLOCAL_RECONCILIATION !== "true") {
  throw new Error("Refusing non-local reconciliation without ALLOW_NONLOCAL_RECONCILIATION=true");
}

const client = new pg.Client({ connectionString });
const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(scriptDirectory, "../../..");

async function rows(sql) {
  return (await client.query(sql)).rows;
}

function discrepancy(key, severity, reason, ids) {
  return { key, severity, reason, count: ids.length, ids };
}

await client.connect();
try {
  await client.query("BEGIN READ ONLY");
  const organizers = await rows("SELECT count(*)::int AS count FROM organizers");
  const trips = await rows("SELECT count(*)::int AS count FROM trips");
  const importedPosts = await rows("SELECT count(*)::int AS count FROM imported_posts");
  const importSources = await rows("SELECT count(*)::int AS count FROM import_sources");
  const nativeWithoutCreator = await rows(`
    SELECT trip.id FROM trips trip
    WHERE trip.source = 'native' AND trip.created_by_user_id IS NULL
    ORDER BY trip.id
  `);
  const importedWithoutSource = await rows(`
    SELECT trip.id,
      (SELECT count(DISTINCT post.source_id) FROM imported_posts post WHERE post.trip_id = trip.id) AS sources
    FROM trips trip
    WHERE trip.source <> 'native' AND trip.import_source_id IS NULL
    ORDER BY trip.id
  `);
  // Several sources for one trip is a documented, reviewable outcome of the backfill.
  // Exactly one known source that still did not land on the trip is a real inconsistency.
  const lostSingleSource = importedWithoutSource.filter((row) => Number(row.sources) === 1);
  const ambiguousSource = importedWithoutSource.filter((row) => Number(row.sources) !== 1);
  const claimedWithoutOwner = await rows(`
    SELECT organizer.id FROM organizers organizer
    WHERE organizer.kind IN ('person', 'club') AND organizer.is_claimed = true
      AND NOT EXISTS (
        SELECT 1 FROM organizer_memberships membership
        WHERE membership.organizer_id = organizer.id
          AND membership.user_id = organizer.user_id
          AND membership.role = 'owner' AND membership.status = 'active'
      )
    ORDER BY organizer.id
  `);
  const unclaimedWithOwner = await rows(`
    SELECT organizer.id FROM organizers organizer
    WHERE organizer.is_claimed = false
      AND EXISTS (
        SELECT 1 FROM organizer_memberships membership
        WHERE membership.organizer_id = organizer.id
          AND membership.role = 'owner' AND membership.status = 'active'
      )
    ORDER BY organizer.id
  `);
  const importedOrganizerMismatch = await rows(`
    SELECT trip.id FROM trips trip
    INNER JOIN organizers imported ON imported.id = trip.imported_organizer_id
    WHERE trip.source <> 'native' AND imported.kind IN ('person', 'club')
      AND trip.organizer_id IS DISTINCT FROM trip.imported_organizer_id
    ORDER BY trip.id
  `);
  const channelPromotedToClub = await rows(`
    SELECT trip.id FROM trips trip
    INNER JOIN organizers imported ON imported.id = trip.imported_organizer_id
    INNER JOIN organizers current ON current.id = trip.organizer_id
    WHERE trip.source <> 'native' AND imported.kind = 'channel' AND current.kind = 'club'
    ORDER BY trip.id
  `);
  const duplicateOwners = await rows(`
    SELECT organizer_id AS id, count(*)::int AS count FROM organizer_memberships
    WHERE role = 'owner' AND status = 'active'
    GROUP BY organizer_id HAVING count(*) > 1 ORDER BY organizer_id
  `);
  const duplicateMemberships = await rows(`
    SELECT (organizer_id::text || ':' || user_id::text) AS id, count(*)::int AS count
    FROM organizer_memberships WHERE status = 'active'
    GROUP BY organizer_id, user_id HAVING count(*) > 1 ORDER BY organizer_id, user_id
  `);
  const duplicateLeaders = await rows(`
    SELECT (trip_id::text || ':' || person_organizer_id::text) AS id, count(*)::int AS count
    FROM trip_leaders WHERE status = 'active'
    GROUP BY trip_id, person_organizer_id HAVING count(*) > 1 ORDER BY trip_id, person_organizer_id
  `);
  const reviewRequired = await rows(`
    SELECT trip.id FROM trips trip
    WHERE trip.source <> 'native'
      AND EXISTS (
        SELECT 1 FROM imported_posts post
        WHERE post.trip_id = trip.id AND post.attribution_status IN ('needs_review', 'unknown')
      )
    ORDER BY trip.id
  `);
  const checksum = await rows(`
    SELECT md5(COALESCE(string_agg(id::text || ':' || public_slug || ':' || COALESCE(source_url, ''), '|' ORDER BY id), '')) AS value
    FROM trips
  `);
  // The attribution backfill leaves organizer_id NULL for imported trips with no known
  // organizer. That is correct data, but the application build deployed before this
  // migration dereferences trip.organizer unconditionally and returns 500 for those rows.
  // Rolling the application back is therefore only safe with a NULL-tolerant build.
  const nullOrganizerTrips = await rows(`
    SELECT trip.id FROM trips trip
    WHERE trip.organizer_id IS NULL
    ORDER BY trip.id
  `);
  const preservationCounts = {
    trips: trips[0].count,
    tripParticipants: (await rows("SELECT count(*)::int AS count FROM trip_participants"))[0].count,
    waitlistEntries: (await rows("SELECT count(*)::int AS count FROM waitlist_entries"))[0].count,
    routeFiles: (await rows("SELECT count(*)::int AS count FROM route_files"))[0].count,
    importedPosts: importedPosts[0].count,
  };

  // The preflight report taken before the migration is the baseline. Without it the
  // checksum is only a number: nothing proves that slugs, participants and files survived.
  const baselinePath = process.env.ORGANIZER_ACCESS_BASELINE ?? null;
  const baseline = baselinePath ? JSON.parse(await readFile(baselinePath, "utf8")) : null;
  const baselineDiscrepancies = [];
  if (!baseline) {
    baselineDiscrepancies.push(discrepancy(
      "baseline_not_compared", "review",
      "No ORGANIZER_ACCESS_BASELINE preflight report supplied; preservation was not compared",
      ["no-baseline"],
    ));
  } else {
    if (baseline.publicTripIdentityChecksum !== checksum[0].value) {
      baselineDiscrepancies.push(discrepancy(
        "public_identity_changed", "blocker",
        "Trip ids, public slugs or source URLs differ from the preflight baseline",
        [`${baseline.publicTripIdentityChecksum} -> ${checksum[0].value}`],
      ));
    }
    for (const [key, before] of Object.entries(baseline.preservationCounts ?? {})) {
      const after = preservationCounts[key];
      if (typeof after !== "number" || after < before) {
        baselineDiscrepancies.push(discrepancy(
          `lost_${key}`, "blocker",
          `${key} shrank across the migration`,
          [`${before} -> ${after}`],
        ));
      }
    }
  }

  const discrepancies = [
    discrepancy("native_without_creator", "blocker", "Native trip has no creator", nativeWithoutCreator.map((row) => row.id)),
    discrepancy("imported_source_lost", "blocker", "Trip has exactly one known source that was not recorded", lostSingleSource.map((row) => row.id)),
    discrepancy("imported_source_ambiguous", "review", "Trip has no single source; attribution stays reviewable", ambiguousSource.map((row) => row.id)),
    discrepancy("claimed_without_owner", "blocker", "Claimed profile has no matching active owner", claimedWithoutOwner.map((row) => row.id)),
    discrepancy("unclaimed_with_owner", "blocker", "Unclaimed profile unexpectedly has an owner", unclaimedWithOwner.map((row) => row.id)),
    discrepancy("imported_organizer_mismatch", "blocker", "Person/club attribution differs from legacy data", importedOrganizerMismatch.map((row) => row.id)),
    discrepancy("channel_promoted_to_club", "blocker", "Channel was incorrectly converted into a club", channelPromotedToClub.map((row) => row.id)),
    discrepancy("duplicate_active_owner", "blocker", "Organizer has multiple active owners", duplicateOwners.map((row) => row.id)),
    discrepancy("duplicate_active_membership", "blocker", "User has duplicate active memberships", duplicateMemberships.map((row) => row.id)),
    discrepancy("duplicate_active_leader", "blocker", "Person has duplicate active leadership", duplicateLeaders.map((row) => row.id)),
    discrepancy("attribution_review_required", "review", "Trip requires attribution review; legacy data remains intact", reviewRequired.map((row) => row.id)),
    ...baselineDiscrepancies,
  ].filter((item) => item.count > 0);

  const report = {
    generatedAt: new Date().toISOString(),
    ok: !discrepancies.some((item) => item.severity === "blocker"),
    counts: {
      organizers: organizers[0].count,
      trips: trips[0].count,
      importedPosts: importedPosts[0].count,
      importSources: importSources[0].count,
    },
    tripsBySourceAndMode: await rows(`
      SELECT source, management_mode, organizer_id IS NOT NULL AS has_organizer, count(*)::int AS count
      FROM trips GROUP BY source, management_mode, organizer_id IS NOT NULL
      ORDER BY source, management_mode, has_organizer
    `),
    importedPostsByAttributionStatus: await rows(`
      SELECT attribution_status, count(*)::int AS count FROM imported_posts
      GROUP BY attribution_status ORDER BY attribution_status
    `),
    publicTripIdentityChecksum: checksum[0].value,
    preservationCounts,
    baseline: { path: baselinePath, compared: Boolean(baseline) },
    rollbackCompatibility: {
      appRollbackSafe: nullOrganizerTrips.length === 0,
      tripIdsWithoutOrganizer: nullOrganizerTrips.map((row) => row.id),
      reason: nullOrganizerTrips.length === 0
        ? "Every trip still has an organizer row, so the pre-migration application build can read all of them"
        : "These trips have no organizer row; the pre-migration build dereferences trip.organizer and fails on them. Roll back only to a NULL-tolerant build, or restore the backup",
    },
    discrepancies,
  };
  await client.query("ROLLBACK");

  const outputDirectory = path.join(workspaceRoot, "storage");
  await mkdir(outputDirectory, { recursive: true });
  const outputPath = path.join(
    outputDirectory,
    `organizer-access-reconciliation-${report.generatedAt.replaceAll(":", "-")}.json`,
  );
  await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report, null, 2));
  console.log(`Reconciliation report: ${outputPath}`);
  if (!report.rollbackCompatibility.appRollbackSafe) {
    console.warn(
      `WARNING: ${report.rollbackCompatibility.tripIdsWithoutOrganizer.length} trip(s) have no organizer row. ` +
      "An application rollback to the pre-migration build will fail on them; see the switch runbook.",
    );
  }
  if (!report.ok) process.exitCode = 1;
} finally {
  await client.end();
}
