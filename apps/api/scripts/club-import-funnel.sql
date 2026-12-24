-- An application starts when the server creates an ownership request.
-- Existing team access requests do not count as claims.
WITH seen AS (
  SELECT club_id, min(recorded_at) AS first_seen, count(*) AS impressions
  FROM club_activity WHERE kind = 'offer' AND recorded_at >= now() - interval '30 days'
  GROUP BY club_id
), funnel AS (
  SELECT s.club_id, s.impressions, count(r.id) AS started,
    count(r.id) FILTER (WHERE r.status = 'approved') AS approved,
    count(r.id) FILTER (WHERE r.status = 'pending') AS pending
  FROM seen s LEFT JOIN organizer_claim_requests r ON r.organizer_id = s.club_id
    AND r.created_at >= s.first_seen AND r.evidence->>'accessRequest' IS DISTINCT FROM 'true'
  GROUP BY s.club_id, s.impressions
)
SELECT count(*) AS clubs_seen, coalesce(sum(impressions),0) AS impressions,
  count(*) FILTER (WHERE started > 0) AS clubs_with_requests,
  coalesce(sum(started),0) AS requests, coalesce(sum(approved),0) AS approved,
  coalesce(sum(pending),0) AS pending FROM funnel;

-- Measure only first publications captured since the migration, never later edits.
SELECT count(*) AS published,
  percentile_cont(0.5) WITHIN GROUP (ORDER BY t.first_published_at - p.posted_at) AS median_delay,
  percentile_cont(0.95) WITHIN GROUP (ORDER BY t.first_published_at - p.posted_at) AS p95_delay
FROM trips t JOIN imported_posts p ON p.trip_id = t.id AND NOT p.secondary
JOIN organizers c ON c.id = t.organizer_id AND c.kind = 'club'
WHERE t.first_published_at >= now() - interval '30 days' AND p.posted_at <= t.first_published_at
  AND p.attribution_status = 'resolved' AND p.organizer_resolution->>'organizerId' = c.id::text;
