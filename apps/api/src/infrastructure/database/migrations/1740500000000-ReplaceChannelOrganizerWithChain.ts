import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The attribution switch left some imported trips owned by the legacy channel profile: a
 * channel is a source, not an organizer (PRD 13.5). Those trips go through the same chain as
 * the empty ones — a named leader, then the source's verified rule, then the channel's own
 * unclaimed club candidate. Trips already owned by a club or a person are never touched.
 *
 * The candidate is also renamed to the channel's title, which reads better for riders than
 * the @handle the legacy profile carries. Only unclaimed candidates are renamed.
 */
export class ReplaceChannelOrganizerWithChain1740500000000 implements MigrationInterface {
  name = "ReplaceChannelOrganizerWithChain1740500000000";

  /** True while the trip is still owned by a legacy channel profile. */
  private readonly ownedByChannel = `
    EXISTS (
      SELECT 1 FROM organizers channel
      WHERE channel.id = trip.organizer_id AND channel.kind = 'channel'
    )`;

  async up(queryRunner: QueryRunner): Promise<void> {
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
        AND ${this.ownedByChannel}
    `);

    await queryRunner.query(`
      UPDATE trips trip
      SET organizer_id = source.default_organizer_id, imported_organizer_id = source.default_organizer_id
      FROM import_sources source
      WHERE trip.import_source_id = source.id
        AND trip.source <> 'native'
        AND ${this.ownedByChannel}
        AND source.attribution_mode = 'own_club'
        AND source.default_organizer_id IS NOT NULL
    `);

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
          WHERE source.fallback_organizer_id IS NULL
            AND EXISTS (
              SELECT 1 FROM trips trip
              WHERE trip.import_source_id = source.id
                AND trip.source <> 'native'
                AND EXISTS (
                  SELECT 1 FROM organizers channel
                  WHERE channel.id = trip.organizer_id AND channel.kind = 'channel'
                )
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
        AND ${this.ownedByChannel}
        AND source.fallback_organizer_id IS NOT NULL
    `);

    await queryRunner.query(`
      UPDATE organizers candidate
      SET display_name = source.title
      FROM import_sources source
      WHERE candidate.id = source.fallback_organizer_id
        AND candidate.is_claimed = false
        AND length(trim(source.title)) > 0
        AND candidate.display_name IS DISTINCT FROM source.title
    `);
  }

  /**
   * Non-destructive: profiles and attributions stay, only the rename is undone. Putting trips
   * back on a channel profile would restore the very state this migration removes.
   */
  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE organizers candidate
      SET display_name = channel.display_name
      FROM import_sources source, organizers channel
      WHERE candidate.id = source.fallback_organizer_id
        AND channel.id = source.organizer_id
        AND candidate.is_claimed = false
        AND candidate.display_name IS DISTINCT FROM channel.display_name
    `);
  }
}