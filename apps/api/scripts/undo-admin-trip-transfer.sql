-- Run via psql with -v event_id=... -v trip_id=... -v actor_id=... after checking audit_events.
-- One atomic statement. Zero returned rows means no change. Never pick an event by recency.
WITH candidate AS (
  SELECT t.id, t.organizer_id, e.id AS event_id, e.actor_user_id,
    CASE
      WHEN e.metadata ? 'previousSourceSyncMode' THEN e.metadata->>'previousSourceSyncMode'
      -- Legacy platform imports started in automatic mode. Manual attribution set compare.
      WHEN p.attribution_reviewed_at IS NULL AND NOT history.reviewed THEN 'automatic'
      WHEN p.attribution_reviewed_at <= e.created_at AND history.reviewed THEN 'compare'
    END AS prior_mode
  FROM trips t
  JOIN audit_events e ON e.trip_id = t.id AND e.organizer_id = t.organizer_id
  JOIN users u ON u.id = e.actor_user_id AND u.role = 'admin'
  JOIN imported_posts p ON p.trip_id = t.id AND NOT p.secondary
  CROSS JOIN LATERAL (
    SELECT EXISTS (SELECT FROM audit_events a WHERE a.trip_id = t.id
      AND a.action = 'import.attribution_reviewed' AND a.created_at < e.created_at) AS reviewed
  ) history
  WHERE t.id = :'trip_id'::uuid AND e.id = :'event_id'::uuid AND u.id = :'actor_id'::uuid
    AND e.action = 'trip.taken_over' AND e.target_type = 'trip' AND e.target_id = t.id::text
    AND e.metadata->>'sourceSyncMode' = 'compare' AND NOT (e.metadata ? 'method')
    AND t.source = 'telegram_import' AND t.management_mode = 'organizer' AND t.source_sync_mode = 'compare'
    AND t.updated_at = e.created_at
    AND NOT EXISTS (SELECT FROM imported_posts other WHERE other.trip_id = t.id
      AND NOT other.secondary AND other.id <> p.id)
    AND NOT EXISTS (SELECT FROM audit_events a WHERE a.trip_id = t.id AND a.id <> e.id
      AND (a.created_at >= e.created_at OR a.action = 'trip.taken_over'))
  FOR UPDATE OF t, p
), restored AS (
  UPDATE trips t SET management_mode = 'platform', source_sync_mode = c.prior_mode, updated_at = now()
  FROM candidate c WHERE t.id = c.id AND c.prior_mode IN ('automatic', 'compare')
    AND t.management_mode = 'organizer' AND t.source_sync_mode = 'compare'
  RETURNING t.id, t.organizer_id, c.actor_user_id, c.event_id, t.source_sync_mode
)
INSERT INTO audit_events (actor_user_id, organizer_id, trip_id, action, target_type, target_id, metadata)
SELECT actor_user_id, organizer_id, id, 'trip.takeover_reverted', 'trip', id::text,
  jsonb_build_object('revertedEventId', event_id, 'sourceSyncMode', source_sync_mode)
FROM restored RETURNING trip_id, metadata;
