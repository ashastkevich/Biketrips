import { clubActivityKinds, type ClubActivityKind, type ClubActivitySummary } from "@biketrips/domain";
import { IsIn, IsUUID } from "class-validator";
import type { EntityManager } from "typeorm";

export class ClubActivityDto {
  @IsUUID("4")
  eventId!: string;

  @IsUUID()
  targetId!: string;

  @IsIn(clubActivityKinds)
  kind!: ClubActivityKind;
}

// The client supplies only the opened resource, never the club to credit for a trip.
const attributable = `(t.source = 'native' OR EXISTS (
  SELECT 1 FROM imported_posts p WHERE p.trip_id = t.id AND NOT p.secondary
    AND p.attribution_status = 'resolved' AND p.organizer_resolution->>'organizerId' = t.organizer_id::text
))`;

export async function recordClubActivity(manager: EntityManager, event: ClubActivityDto) {
  const target = event.kind === "offer"
    ? `SELECT $1, c.id, NULL, $3 FROM organizers c
       WHERE c.id = $2 AND NOT c.is_claimed
       AND NOT EXISTS (SELECT 1 FROM import_sources s WHERE s.fallback_organizer_id = c.id)`
    : `SELECT $1, c.id, t.id, $3 FROM trips t JOIN organizers c ON c.id = t.organizer_id
       WHERE t.id = $2 AND t.status = 'published' AND t.start_at > now() AND ${attributable}
       AND ($3 = 'view' OR (t.source = 'telegram_import' AND
         CASE WHEN $3 = 'registration' THEN coalesce(t.external_registration_url, t.source_url)
              ELSE t.source_url END IS NOT NULL))`;
  await manager.query(
    `INSERT INTO club_activity(event_id, club_id, trip_id, kind) ${target}
     AND c.kind = 'club' AND c.archived_at IS NULL AND c.merged_into_organizer_id IS NULL
     ON CONFLICT (event_id) DO NOTHING`,
    [event.eventId, event.targetId, event.kind],
  );
}

export async function clubActivitySummary(manager: EntityManager, clubId: string): Promise<ClubActivitySummary | undefined> {
  const [row] = await manager.query(`
    WITH public_trips AS (
      SELECT t.id, t.first_published_at FROM trips t WHERE t.organizer_id = $1
        AND (t.status = 'published' OR (t.status = 'finished' AND t.moderation_status = 'approved'))
        AND ${attributable}
    ), observations AS (
      SELECT a.recorded_at AS at, a.kind FROM club_activity a JOIN public_trips t ON t.id = a.trip_id
      WHERE a.club_id = $1 AND a.recorded_at >= now() - interval '30 days'
      UNION ALL
      SELECT first_published_at, 'published' FROM public_trips WHERE first_published_at >= now() - interval '30 days'
    )
    SELECT min(at) AS since, count(*) FILTER (WHERE kind = 'published')::int AS published,
      count(*) FILTER (WHERE kind = 'view')::int AS views,
      count(*) FILTER (WHERE kind = 'registration')::int AS "registrationClicks"
    FROM observations WHERE kind <> 'source'
  `, [clubId]);
  return row.since ? { ...row, since: new Date(row.since).toISOString() } : undefined;
}
