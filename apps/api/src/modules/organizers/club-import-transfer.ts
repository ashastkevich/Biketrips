import type { EntityManager } from "typeorm";
import { AuditService } from "../audit/audit.service.js";

/** Only validated channel links can enroll. A manual profile claim alone does not qualify. */
export async function connectClubImports(manager: EntityManager, clubId: string, userId: string) {
  // An admin-created source can point to a legacy channel profile and a separate official club.
  // Bind only after Telegram has verified this club's identity. Never replace a different chat ID.
  await manager.query(`
    UPDATE import_sources s SET external_id = i.external_id, updated_at = now()
    FROM organizer_external_identities i
    WHERE s.default_organizer_id = $1 AND s.attribution_mode = 'own_club' AND s.external_id IS NULL
      AND i.organizer_id = $1 AND i.provider = 'telegram_channel' AND i.is_verified
      AND lower(i.handle) = lower(s.handle) AND i.metadata->>'needs_reverification' IS DISTINCT FROM 'true'
      AND NOT EXISTS (SELECT FROM organizer_external_identities other WHERE other.provider = i.provider
        AND other.is_verified AND lower(other.handle) = lower(i.handle) AND other.id <> i.id)
  `, [clubId]);
  await manager.query(`
    INSERT INTO club_import_settings(club_id, source_id, channel_external_id, publication_mode, updated_by)
    SELECT club_id, source_id, external_id, 'auto', $2 FROM club_import_channels
    WHERE club_id = $1 AND decision = 'eligible'
    ON CONFLICT (club_id, source_id) DO NOTHING
  `, [clubId, userId]);
}

/** A rerunnable batch. Re-read eligibility after acquiring locks, never overwrite a manual takeover. */
export async function transferClubImports(manager: EntityManager, scope: { clubId?: string; tripId?: string }) {
  const conditions = `
    FROM club_import_assessment a
    JOIN club_import_settings cfg ON cfg.club_id = a.club_id AND cfg.source_id = a.source_id
    JOIN trips t ON t.id = a.trip_id
    WHERE a.can_transfer AND cfg.publication_mode <> 'manual'
      AND ($1::uuid IS NULL OR a.club_id = $1) AND ($2::uuid IS NULL OR a.trip_id = $2)`;
  const args = [scope.clubId ?? null, scope.tripId ?? null];
  const locked: { id: string }[] = await manager.query(
    `SELECT t.id ${conditions} ORDER BY t.start_at, t.id LIMIT 50 FOR UPDATE OF t, cfg SKIP LOCKED`, args,
  );
  if (!locked.length) return 0;
  const changed: { id: string; club_id: string; source_sync_mode: string }[] = await manager.query(`
    WITH candidates AS (
      SELECT t.id, a.club_id, a.can_sync AND cfg.publication_mode = 'auto' AS automatic
      ${conditions} AND t.id = ANY($3::uuid[])
    ), changed AS (
      UPDATE trips t SET management_mode = 'organizer', updated_at = now(),
        source_sync_mode = CASE WHEN c.automatic THEN 'automatic' ELSE 'compare' END
      FROM candidates c WHERE c.id = t.id AND t.management_mode = 'platform' AND t.organizer_id = c.club_id
      RETURNING t.id, t.organizer_id AS club_id, t.source_sync_mode
    ) SELECT * FROM changed
  `, [...args, locked.map(row => row.id)]);
  for (const row of changed) {
    await AuditService.record(manager, {
      actorUserId: null, organizerId: row.club_id, tripId: row.id, action: "trip.taken_over",
      targetType: "trip", targetId: row.id, metadata: { method: "verified_channel", sourceSyncMode: row.source_sync_mode },
    });
  }
  return changed.length;
}
