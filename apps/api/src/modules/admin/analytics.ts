import type { AdminAnalytics, AnalyticsPeriod } from "@biketrips/domain";
import type { DataSource } from "typeorm";

// One snapshot for the cards, daily series and rankings. Aggregate independent events
// before comparing them so that several views never multiply the number of signups.
export async function readAnalytics(db: DataSource, days: AnalyticsPeriod): Promise<AdminAnalytics> {
  const [report] = await db.query(`
    WITH dates AS (
      SELECT (now() AT TIME ZONE 'Europe/Moscow')::date + 1 - $1::int AS first_day
    ), bounds AS (
      SELECT first_day,
        (first_day - $1::int)::timestamp AT TIME ZONE 'Europe/Moscow' AS since,
        first_day::timestamp AT TIME ZONE 'Europe/Moscow' AS start_at
      FROM dates
    ), accounts AS (
      -- Import jobs also create placeholder users without a login.
      SELECT id, created_at FROM users u WHERE email_verified_at IS NOT NULL
        OR EXISTS (SELECT FROM telegram_accounts a WHERE a.user_id = u.id)
    ), events AS (
      SELECT created_at AS at, 'user' AS kind, NULL::uuid AS trip_id, NULL::uuid AS actor
        FROM accounts WHERE created_at >= (SELECT since FROM bounds)
      UNION ALL
      SELECT first_published_at, CASE WHEN source = 'native' THEN 'native' ELSE 'import' END,
        id, CASE WHEN source = 'native' THEN created_by_user_id END
        FROM trips WHERE first_published_at >= (SELECT since FROM bounds)
      UNION ALL
      SELECT created_at, CASE WHEN status='confirmed' THEN 'confirmed' ELSE 'apply' END, trip_id, user_id
        FROM trip_participants
        WHERE created_at >= (SELECT since FROM bounds)
      UNION ALL
      SELECT updated_at, 'cancel', trip_id, NULL FROM trip_participants
        WHERE status = 'cancelled' AND updated_at >= (SELECT since FROM bounds)
      UNION ALL
      SELECT recorded_at, kind, trip_id, NULL FROM club_activity
        WHERE kind IN ('view','registration') AND recorded_at >= (SELECT since FROM bounds)
    ), activity AS (
      SELECT (at AT TIME ZONE 'Europe/Moscow')::date AS day, at >= b.start_at AS recent,
        kind, trip_id, actor FROM events CROSS JOIN bounds b WHERE at <= now()
    ), calendar AS (
      SELECT first_day + i AS day, i >= 0 AS recent
      FROM bounds CROSS JOIN generate_series(-$1::int, $1::int - 1) AS offsets(i)
    ), totals AS (
      SELECT day, recent,
        count(*) FILTER (WHERE kind = 'user') AS users,
        count(DISTINCT actor) AS active,
        count(*) FILTER (WHERE kind IN ('native','import')) AS published,
        count(*) FILTER (WHERE kind = 'import') AS imported,
        count(*) FILTER (WHERE kind IN ('apply','confirmed')) AS applications,
        count(*) FILTER (WHERE kind = 'cancel') AS cancellations,
        count(*) FILTER (WHERE kind = 'view') AS views,
        count(*) FILTER (WHERE kind = 'registration') AS clicks
      FROM calendar LEFT JOIN activity USING (day, recent)
      GROUP BY GROUPING SETS ((recent, day), (recent))
    ), limited AS (
      SELECT t.id, t.max_participants, count(p.id) AS confirmed
      FROM trips t LEFT JOIN trip_participants p ON p.trip_id=t.id AND p.status='confirmed'
      WHERE t.first_published_at BETWEEN (SELECT start_at FROM bounds) AND now()
        AND t.source='native' AND t.status IN ('published','finished') AND t.max_participants > 0
      GROUP BY t.id
    ), breakdown AS (
      SELECT dimension, item AS id, label AS name,
        count(*) FILTER (WHERE recent AND a.kind IN ('native','import')) AS published,
        count(*) FILTER (WHERE recent AND a.kind IN ('apply','confirmed')) AS applications,
        count(DISTINCT actor) FILTER (WHERE recent AND a.kind = 'confirmed') AS participants,
        count(*) FILTER (WHERE recent AND a.kind = 'view') AS views,
        count(*) FILTER (WHERE recent AND a.kind = 'registration') AS clicks,
        count(*) FILTER (WHERE NOT recent AND a.kind IN ('apply','confirmed')) AS "previousApplications",
        count(*) FILTER (WHERE NOT recent AND a.kind = 'registration') AS "previousClicks"
      FROM activity a JOIN trips t ON t.id=a.trip_id
      JOIN cities c ON c.id=t.city_id
      LEFT JOIN organizers o ON o.id=t.organizer_id AND o.kind IN ('club','person')
        AND o.archived_at IS NULL AND o.merged_into_organizer_id IS NULL
        AND NOT EXISTS (SELECT FROM import_sources f WHERE f.fallback_organizer_id=o.id)
      LEFT JOIN import_sources s ON s.id=t.import_source_id
      CROSS JOIN LATERAL (VALUES
        ('trips', t.id, t.title),
        ('organizers', o.id, o.display_name),
        ('clubs', CASE WHEN o.kind='club' THEN o.id END, o.display_name),
        ('cities', c.id, c.name),
        ('channels', s.id, s.title || ' · @' || ltrim(s.handle,'@'))
      ) groups(dimension,item,label)
      WHERE item IS NOT NULL AND a.kind <> 'cancel'
      GROUP BY dimension, item, label
      HAVING bool_or(recent) OR dimension IN ('cities','channels')
    ), with_channels AS (
      SELECT * FROM breakdown
      UNION ALL
      SELECT 'channels', s.id, s.title || ' · @' || ltrim(s.handle,'@'), 0, 0, 0, 0, 0, 0, 0
      FROM import_sources s
      WHERE NOT EXISTS (SELECT FROM breakdown b WHERE b.dimension='channels' AND b.id=s.id)
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY dimension ORDER BY views DESC,
        applications DESC, clicks DESC, published DESC, name, id) AS position
      FROM with_channels
    ), lists AS (
      SELECT dimension, jsonb_agg(to_jsonb(r) - 'dimension' - 'position' ORDER BY position) AS items
      FROM ranked r WHERE position <= 100 OR dimension IN ('cities','channels') GROUP BY dimension
    )
    SELECT (SELECT count(*)::int FROM accounts) AS "totalUsers",
      (SELECT count(*)::int FROM limited) AS "limitedTrips",
      (SELECT round(avg(100.0 * confirmed / max_participants))::int FROM limited) AS occupancy,
      (SELECT to_jsonb(t) - 'recent' - 'day' FROM totals t WHERE recent AND day IS NULL) AS current,
      (SELECT to_jsonb(t) - 'recent' - 'day' FROM totals t WHERE NOT recent AND day IS NULL) AS previous,
      (SELECT jsonb_agg(to_jsonb(t) - 'recent' - 'day' || jsonb_build_object('date', day) ORDER BY day)
        FROM totals t WHERE recent AND day IS NOT NULL) AS daily,
      (SELECT jsonb_object_agg(dimension, items) FROM lists) AS rankings
  `, [days]);
  return {
    ...report,
    rankings: { trips: [], organizers: [], clubs: [], cities: [], channels: [], ...report.rankings },
  };
}
