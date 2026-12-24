-- Read-only. One row per club, including clubs with no upcoming trips.
-- psql -X -v ON_ERROR_STOP=1 -f apps/api/scripts/club-import-preflight.sql
WITH verified_sources AS (
  SELECT source_id AS id, club_id FROM club_import_channels WHERE decision = 'eligible'
), rides AS (
  SELECT t.id, t.organizer_id, t.management_mode, v.id IS NOT NULL AS verified_source,
    t.moderation_status = 'pending_review' OR t.pending_revision IS NOT NULL
      OR p.has_revision AS awaiting_review,
    p.primary_count = 1 AND p.resolved AS resolved,
    p.primary_count = 1 AND p.has_snapshot AS has_snapshot,
    EXISTS (SELECT 1 FROM imported_posts d WHERE d.candidate_trip_id = t.id AND d.trip_id IS NULL) AS possible_duplicate
  FROM trips t
  LEFT JOIN verified_sources v ON v.id = t.import_source_id AND v.club_id = t.organizer_id
  CROSS JOIN LATERAL (
    SELECT count(*) AS primary_count, coalesce(bool_or(source_revision IS NOT NULL), false) AS has_revision,
      bool_or(source_id = t.import_source_id AND attribution_status = 'resolved'
        AND organizer_resolution->>'organizerId' = t.organizer_id::text) AS resolved,
      bool_or(source_snapshot IS NOT NULL) AS has_snapshot
    FROM imported_posts WHERE trip_id = t.id AND NOT secondary
  ) p
  WHERE t.source = 'telegram_import' AND t.start_at > now() AND t.status IN ('published', 'pending_review')
)
SELECT c.id AS club_id, c.is_claimed, c.archived_at IS NOT NULL AS archived,
  (SELECT count(*) FROM verified_sources WHERE club_id = c.id) AS verified_channels,
  count(r.id) AS upcoming,
  count(*) FILTER (WHERE management_mode = 'organizer') AS already_managed,
  count(*) FILTER (WHERE NOT verified_source) AS unverified_source,
  count(r.id) FILTER (WHERE resolved IS NOT TRUE) AS unresolved,
  count(*) FILTER (WHERE possible_duplicate) AS possible_duplicates,
  count(*) FILTER (WHERE awaiting_review) AS awaiting_review,
  count(r.id) FILTER (WHERE has_snapshot IS NOT TRUE) AS missing_snapshot
FROM organizers c LEFT JOIN rides r ON r.organizer_id = c.id
WHERE c.kind = 'club' AND c.merged_into_organizer_id IS NULL
GROUP BY c.id ORDER BY c.id;

-- With the policy migration installed, list every reason without changing ownership.
SELECT club_id, source_id, trip_id, decision, can_transfer, eligible_for_auto_publish, can_auto_publish, review_reason, can_sync, publication_mode, revision
FROM club_import_assessment ORDER BY club_id, source_id, trip_id;
