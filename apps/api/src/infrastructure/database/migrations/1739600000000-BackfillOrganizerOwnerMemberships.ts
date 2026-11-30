import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Preserve existing organizer permissions before authorization starts using memberships.
 * Imported channels and unclaimed placeholders deliberately do not receive an owner.
 */
export class BackfillOrganizerOwnerMemberships1739600000000 implements MigrationInterface {
  name = "BackfillOrganizerOwnerMemberships1739600000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      INSERT INTO organizer_memberships (
        organizer_id, user_id, role, status, created_by_user_id
      )
      SELECT organizer.id, organizer.user_id, 'owner', 'active', organizer.user_id
      FROM organizers organizer
      INNER JOIN users "user" ON "user".id = organizer.user_id
      WHERE organizer.kind IN ('person', 'club')
        AND organizer.is_claimed = true
      ON CONFLICT DO NOTHING
    `);

    await queryRunner.query(`
      UPDATE organizers organizer
      SET claimed_at = COALESCE(organizer.claimed_at, organizer.created_at)
      WHERE organizer.kind IN ('person', 'club')
        AND EXISTS (
          SELECT 1
          FROM organizer_memberships membership
          WHERE membership.organizer_id = organizer.id
            AND membership.role = 'owner'
            AND membership.status = 'active'
        )
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      WITH deleted AS (
        DELETE FROM organizer_memberships membership
        USING organizers organizer
        WHERE membership.organizer_id = organizer.id
          AND membership.user_id = organizer.user_id
          AND membership.created_by_user_id = organizer.user_id
          AND membership.role = 'owner'
          AND membership.status = 'active'
          AND organizer.kind IN ('person', 'club')
        RETURNING membership.organizer_id
      )
      UPDATE organizers organizer
      SET claimed_at = NULL
      WHERE organizer.id IN (SELECT organizer_id FROM deleted)
    `);
  }
}
