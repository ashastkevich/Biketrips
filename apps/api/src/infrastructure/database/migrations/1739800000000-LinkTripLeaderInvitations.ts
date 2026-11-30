import type { MigrationInterface, QueryRunner } from "typeorm";

/** Makes each native leader invitation target exactly one pending assignment. */
export class LinkTripLeaderInvitations1739800000000 implements MigrationInterface {
  name = "LinkTripLeaderInvitations1739800000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE organizer_invitations
      ADD COLUMN trip_leader_id uuid REFERENCES trip_leaders(id) ON DELETE CASCADE
    `);
    await queryRunner.query(`
      CREATE INDEX organizer_invitations_trip_leader_pending
      ON organizer_invitations (trip_leader_id)
      WHERE trip_leader_id IS NOT NULL AND status = 'pending'
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX organizer_invitations_trip_leader_pending`);
    await queryRunner.query(`ALTER TABLE organizer_invitations DROP COLUMN trip_leader_id`);
  }
}
