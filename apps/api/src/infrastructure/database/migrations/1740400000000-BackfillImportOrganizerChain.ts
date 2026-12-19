import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * PRD 13.5: every imported trip has an organizer. Existing rows left without one are filled
 * by the same chain the importer now uses — a named leader, then the source's verified rule,
 * then the channel's own unclaimed club candidate. Attribution statuses are untouched: the
 * doubt stays visible in imported_posts.attribution_status, not in an empty organizer.
 *
 * Trips whose posts span no source or several sources cannot be resolved here; they stay
 * empty and the preflight lists them as blockers for a manual decision.
 *
 * Every statement is guarded by `organizer_id IS NULL`, so a repeated run never overwrites a
 * manual attribution or a takeover performed after the first run.
 */
export class BackfillImportOrganizerChain1740400000000 implements MigrationInterface {
  name = "BackfillImportOrganizerChain1740400000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    // Step 4 of the chain: a leader the post named. Primary wins, otherwise the first added.
    await queryRunner.query(`
      UPDATE trips trip
      SET organizer_id = leader.person_organizer_id, imported_organizer_id = leader.person_organizer_id
      FROM (
        SELECT DISTINCT ON (trip_id) trip_id, person_organizer_id
        FROM trip_leaders
        WHERE status = 'active' AND source = 'telegram_import'
        ORDER BY trip_id, is_primary DESC, created_at ASC
      ) leader
      WHERE trip.id = leader.trip_id
        AND trip.source <> 'native'
        AND trip.organizer_id IS NULL
    `);

    // Step 3: the source's verified own-club rule.
    await queryRunner.query(`
      UPDATE trips trip
      SET organizer_id = source.default_organizer_id, imported_organizer_id = source.default_organizer_id
      FROM import_sources source
      WHERE trip.import_source_id = source.id
        AND trip.source <> 'native'
        AND trip.organizer_id IS NULL
        AND source.attribution_mode = 'own_club'
        AND source.default_organizer_id IS NOT NULL
    `);

    // Step 5: one unclaimed club per source that still needs it, named after the channel.
    await queryRunner.query(`
      DO $$
      DECLARE
        src record;
        placeholder_user_id uuid;
        candidate_id uuid;
      BEGIN
        FOR src IN
          SELECT source.id, source.city_id, source.title
          FROM import_sources source
          INNER JOIN organizers channel ON channel.id = source.organizer_id
          WHERE source.fallback_organizer_id IS NULL
            AND EXISTS (
              SELECT 1 FROM trips trip
              WHERE trip.import_source_id = source.id
                AND trip.source <> 'native'
                AND trip.organizer_id IS NULL
            )
        LOOP
          INSERT INTO users (name, role) VALUES (src.title, 'user')
          RETURNING id INTO placeholder_user_id;
          INSERT INTO organizers (display_name, kind, city_id, user_id, is_claimed, is_verified)
          VALUES (src.title, 'club', src.city_id, placeholder_user_id, false, false)
          RETURNING id INTO candidate_id;
          UPDATE import_sources SET fallback_organizer_id = candidate_id WHERE id = src.id;
        END LOOP;
      END $$;
    `);

    await queryRunner.query(`
      UPDATE trips trip
      SET organizer_id = source.fallback_organizer_id, imported_organizer_id = source.fallback_organizer_id
      FROM import_sources source
      WHERE trip.import_source_id = source.id
        AND trip.source <> 'native'
        AND trip.organizer_id IS NULL
        AND source.fallback_organizer_id IS NOT NULL
    `);
  }

  /**
   * Only the channel candidates this migration created are undone, and only on trips that
   * still point at them. Leader- and rule-based attributions are real data and stay.
   */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE trips trip
      SET organizer_id = NULL, imported_organizer_id = NULL
      FROM import_sources source
      WHERE trip.import_source_id = source.id
        AND source.fallback_organizer_id IS NOT NULL
        AND trip.organizer_id = source.fallback_organizer_id
    `);
    await queryRunner.query(`
      UPDATE trips trip
      SET imported_organizer_id = NULL
      FROM import_sources source
      WHERE trip.import_source_id = source.id
        AND source.fallback_organizer_id IS NOT NULL
        AND trip.imported_organizer_id = source.fallback_organizer_id
    `);
    await queryRunner.query(`
      DELETE FROM organizers organizer
      USING import_sources source
      WHERE organizer.id = source.fallback_organizer_id
        AND NOT EXISTS (
          SELECT 1 FROM trips trip
          WHERE trip.organizer_id = organizer.id OR trip.imported_organizer_id = organizer.id
        )
        AND NOT EXISTS (
          SELECT 1 FROM organizer_memberships membership WHERE membership.organizer_id = organizer.id
        )
    `);
    await queryRunner.query(`UPDATE import_sources SET fallback_organizer_id = NULL WHERE fallback_organizer_id IS NOT NULL`);
  }
}