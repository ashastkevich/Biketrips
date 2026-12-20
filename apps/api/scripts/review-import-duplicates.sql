-- Read-only preflight, compatible with the schema before ImportOrigins.
-- Counts matching pairs, not rides to delete. Run with psql -X -v ON_ERROR_STOP=1.
BEGIN READ ONLY;
SET LOCAL statement_timeout = '15s';
WITH rides AS (
  SELECT id, city_id, start_at, organizer_id, import_source_id, distance_km,
    lower(trim(start_location_name)) AS place, lower(trim(title)) AS title,
    md5(regexp_replace(lower(description), '[[:space:]]+', ' ', 'g')) AS body
  FROM trips WHERE source='telegram_import'
), pairs AS (
  SELECT a.id, b.id AS other, a.import_source_id IS DISTINCT FROM b.import_source_id AS cross_channel,
    greatest(a.start_at,b.start_at)>now() AS upcoming,
    a.start_at=b.start_at AND a.body=b.body AND a.place=b.place AS exact
  FROM rides a JOIN rides b ON a.id<b.id AND a.city_id=b.city_id
    AND b.start_at BETWEEN a.start_at - interval '3 hours' AND a.start_at + interval '3 hours'
  WHERE (a.start_at=b.start_at OR a.place=b.place) AND
    ((a.start_at=b.start_at)::int + (a.place=b.place)::int + (a.title=b.title)::int +
     coalesce((a.distance_km=b.distance_km)::int,0) + (a.body=b.body)::int +
     coalesce((a.organizer_id=b.organizer_id AND NOT EXISTS
        (SELECT FROM import_sources WHERE fallback_organizer_id=a.organizer_id))::int,0))>=3
)
SELECT (SELECT count(*) FROM rides) AS scanned, count(*) AS candidate_pairs,
  count(*) FILTER(WHERE cross_channel) AS cross_channel,
  count(*) FILTER(WHERE upcoming) AS upcoming, count(*) FILTER(WHERE exact) AS exact
FROM pairs;
ROLLBACK;
