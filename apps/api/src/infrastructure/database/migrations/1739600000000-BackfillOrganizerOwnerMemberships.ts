import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Preserve existing organizer permissions before authorization starts using memberships.
 * Imported channels and unclaimed placeholders deliberately do not receive an owner.
 *
 * Every row this migration creates is recorded in `organizer_access_backfill`, so `down()`
 * removes exactly those rows. Matching on "owner == organizer.user_id" instead would also
 * delete memberships the application created after the switch, and would clear a
 * `claimed_at` that a real claim had set.
 */
export class BackfillOrganizerOwnerMemberships1739600000000 implements MigrationInterface {
  name = "BackfillOrganizerOwnerMemberships1739600000000";

  private readonly tag = "1739600000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS organizer_access_backfill (
        migration text NOT NULL,
        entity_type text NOT NULL,
        entity_id uuid NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (migration, entity_type, entity_id)
      )
    `);

    await queryRunner.query(`
      WITH inserted AS (
        INSERT INTO organizer_memberships (
          organizer_id, user_id, role, status, created_by_user_id
        )
        SELECT organizer.id, organizer.user_id, 'owner', 'active', organizer.user_id
        FROM organizers organizer
        INNER JOIN users "user" ON "user".id = organizer.user_id
        WHERE organizer.kind IN ('person', 'club')
          AND organizer.is_claimed = true
        ON CONFLICT DO NOTHING
        RETURNING id
      )
      INSERT INTO organizer_access_backfill (migration, entity_type, entity_id)
      SELECT '${this.tag}', 'organizer_membership', id FROM inserted
      ON CONFLICT DO NOTHING
    `);

    await queryRunner.query(`
      WITH stamped AS (
        UPDATE organizers organizer
        SET claimed_at = organizer.created_at
        WHERE organizer.kind IN ('person', 'club')
          AND organizer.claimed_at IS NULL
          AND EXISTS (
            SELECT 1
            FROM organizer_memberships membership
            WHERE membership.organizer_id = organizer.id
              AND membership.role = 'owner'
              AND membership.status = 'active'
          )
        RETURNING organizer.id
      )
      INSERT INTO organizer_access_backfill (migration, entity_type, entity_id)
      SELECT '${this.tag}', 'organizer_claimed_at', id FROM stamped
      ON CONFLICT DO NOTHING
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DELETE FROM organizer_memberships
      WHERE id IN (
        SELECT entity_id FROM organizer_access_backfill
        WHERE migration = '${this.tag}' AND entity_type = 'organizer_membership'
      )
    `);
    await queryRunner.query(`
      UPDATE organizers
      SET claimed_at = NULL
      WHERE id IN (
        SELECT entity_id FROM organizer_access_backfill
        WHERE migration = '${this.tag}' AND entity_type = 'organizer_claimed_at'
      )
    `);
    await queryRunner.query(`DROP TABLE IF EXISTS organizer_access_backfill`);
  }
}