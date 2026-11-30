import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Makes each native leader invitation target exactly one pending assignment.
 * The index has to be UNIQUE to enforce that: a plain index only speeds the lookup up.
 */
export class LinkTripLeaderInvitations1739800000000 implements MigrationInterface {
  name = "LinkTripLeaderInvitations1739800000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE organizer_invitations
      ADD COLUMN trip_leader_id uuid REFERENCES trip_leaders(id) ON DELETE CASCADE
    `);
    // Keep the newest pending invitation per assignment so the unique index can be created
    // on a database that already collected duplicates.
    await queryRunner.query(`
      UPDATE organizer_invitations
      SET status = 'revoked', revoked_at = now()
      WHERE id IN (
        SELECT id FROM (
          SELECT id, row_number() OVER (
            PARTITION BY trip_leader_id ORDER BY created_at DESC, id DESC
          ) AS position
          FROM organizer_invitations
          WHERE trip_leader_id IS NOT NULL AND status = 'pending'
        ) ranked
        WHERE ranked.position > 1
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX organizer_invitations_trip_leader_pending
      ON organizer_invitations (trip_leader_id)
      WHERE trip_leader_id IS NOT NULL AND status = 'pending'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX organizer_invitations_trip_leader_pending`);
    await queryRunner.query(`ALTER TABLE organizer_invitations DROP COLUMN trip_leader_id`);
  }
}