import type { MigrationInterface, QueryRunner } from "typeorm";

export class ClubImportPolicy1740900000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE club_import_settings (
        club_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
        source_id uuid NOT NULL REFERENCES import_sources(id) ON DELETE CASCADE,
        channel_external_id text NOT NULL CHECK (btrim(channel_external_id) <> ''),
        publication_mode text NOT NULL CHECK (publication_mode IN ('auto', 'review', 'manual')),
        revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
        effective_at timestamptz NOT NULL DEFAULT now(),
        updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
        paused_reason text,
        PRIMARY KEY (club_id, source_id)
      );

      CREATE FUNCTION version_club_import_settings() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.revision := OLD.revision + 1;
        NEW.effective_at := now();
        RETURN NEW;
      END $$;
      CREATE TRIGGER club_import_revision BEFORE UPDATE ON club_import_settings
        FOR EACH ROW EXECUTE FUNCTION version_club_import_settings();

      -- A setting never establishes ownership. All prerequisites are checked against live rows.
      CREATE VIEW club_import_channels AS
      SELECT s.id AS source_id, c.id AS club_id, s.external_id, cfg.publication_mode, cfg.revision,
        CASE
          WHEN NOT c.is_claimed OR c.archived_at IS NOT NULL OR c.merged_into_organizer_id IS NOT NULL
            OR NOT EXISTS (SELECT FROM organizer_memberships m WHERE m.organizer_id = c.id
              AND m.role = 'owner' AND m.status = 'active')
            OR EXISTS (SELECT FROM import_sources f WHERE f.fallback_organizer_id = c.id) THEN 'inactive'
          WHEN NOT s.enabled OR cfg.paused_reason IS NOT NULL THEN 'paused'
          WHEN s.attribution_mode <> 'own_club' OR s.default_organizer_id IS DISTINCT FROM c.id THEN 'other_source'
          WHEN i.id IS NULL OR NOT i.is_verified OR i.metadata->>'needs_reverification' = 'true'
            OR lower(i.handle) IS DISTINCT FROM lower(s.handle) OR nullif(btrim(s.external_id), '') IS NULL
            OR (cfg.source_id IS NOT NULL AND cfg.channel_external_id <> s.external_id) THEN 'unverified'
          ELSE 'eligible'
        END AS decision
      FROM import_sources s
      JOIN organizers c ON c.kind = 'club' AND (s.default_organizer_id = c.id OR s.organizer_id = c.id)
      LEFT JOIN organizer_external_identities i ON i.provider = 'telegram_channel'
        AND i.organizer_id = c.id AND i.external_id = s.external_id
      LEFT JOIN club_import_settings cfg ON cfg.source_id = s.id AND cfg.club_id = c.id;

      CREATE VIEW club_import_evidence AS
      SELECT t.id AS trip_id, t.organizer_id AS club_id, t.import_source_id AS source_id,
        CASE
          WHEN p.attribution_reviewed_at IS NOT NULL THEN 'protected'
          WHEN p.source_snapshot->'attribution' IS NOT NULL AND p.source_snapshot->'attribution'
            IS DISTINCT FROM p.extraction#>'{trip,attribution}' THEN 'attribution'
          WHEN t.status <> 'published' OR t.moderation_status <> 'approved' OR t.pending_revision IS NOT NULL
            OR t.pending_cover_storage_key IS NOT NULL OR (p.source_revision IS NOT NULL AND
              (t.management_mode <> 'organizer' OR p.source_revision->>'kind' IS DISTINCT FROM 'trip'))
            THEN 'review'
          WHEN EXISTS (SELECT FROM imported_posts d WHERE d.candidate_trip_id = t.id) THEN 'duplicate'
          WHEN ch.decision IS DISTINCT FROM 'eligible' THEN coalesce(ch.decision, 'other_source')
          WHEN p.id IS NULL OR p.primary_count <> 1 OR p.source_id IS DISTINCT FROM t.import_source_id
            OR p.url IS DISTINCT FROM t.source_url OR p.status <> 'imported'
            OR p.attribution_status IS DISTINCT FROM 'resolved'
            OR p.organizer_resolution->>'organizerId' IS DISTINCT FROM t.organizer_id::text THEN 'attribution'
          WHEN p.forwarded_from IS NOT NULL OR p.extraction#>>'{trip,attribution,sourceUsage}'
            IN ('repost','third_party_announcement') THEN 'repost'
          WHEN p.kind IS DISTINCT FROM 'single_trip' OR p.extraction#>>'{trip,attribution,sourceUsage}'
            IS DISTINCT FROM 'own_announcement' THEN 'unknown'
          ELSE 'eligible'
        END AS decision
      FROM trips t JOIN organizers c ON c.id = t.organizer_id AND c.kind = 'club'
      LEFT JOIN club_import_channels ch ON ch.club_id = c.id AND ch.source_id = t.import_source_id
      LEFT JOIN LATERAL (
        SELECT ip.*, count(*) OVER () AS primary_count FROM imported_posts ip
        WHERE ip.trip_id = t.id AND NOT ip.secondary ORDER BY ip.id LIMIT 1
      ) p ON true
      WHERE t.source = 'telegram_import' AND t.start_at > now() AND t.status IN ('published', 'pending_review');
      CREATE VIEW club_import_assessment AS
      SELECT e.trip_id, e.club_id, e.source_id, cfg.revision, cfg.publication_mode,
        e.decision AS evidence,
        e.decision = 'eligible' AND t.management_mode = 'platform' AND t.source_sync_mode = 'automatic' AS can_transfer,
        -- T2 only establishes eligibility. T4 will check the announcement before publication.
        coalesce(e.decision = 'eligible' AND cfg.publication_mode = 'auto' AND p.source_snapshot IS NOT NULL
          AND p.source_revision IS NULL AND t.source_sync_mode = 'automatic', false) AS eligible_for_auto_publish,
        false AS can_auto_publish,
        CASE WHEN e.decision <> 'eligible' THEN e.decision
             WHEN p.source_revision IS NOT NULL THEN 'review'
             WHEN p.source_snapshot IS NULL THEN 'missing_snapshot'
             WHEN cfg.source_id IS NULL THEN 'not_connected'
             ELSE NULL END AS review_reason,
        CASE WHEN t.management_mode = 'organizer' THEN 'managed'
             WHEN t.management_mode IS DISTINCT FROM 'platform' OR t.source_sync_mode IS DISTINCT FROM 'automatic'
               THEN 'protected'
             ELSE e.decision END AS decision,
        e.decision = 'eligible' AND p.source_snapshot IS NOT NULL AND p.source_revision IS NULL AS can_sync,
        e.decision = 'eligible' AND p.source_snapshot IS NOT NULL AS can_merge
      FROM club_import_evidence e JOIN trips t ON t.id = e.trip_id
      LEFT JOIN club_import_settings cfg ON cfg.club_id = e.club_id AND cfg.source_id = e.source_id
      LEFT JOIN LATERAL (
        SELECT source_snapshot, source_revision FROM imported_posts
        WHERE trip_id = t.id AND NOT secondary ORDER BY id LIMIT 1
      ) p ON true;
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query("DROP VIEW club_import_assessment; DROP VIEW club_import_evidence; DROP VIEW club_import_channels; DROP TABLE club_import_settings; DROP FUNCTION version_club_import_settings()");
  }
}
