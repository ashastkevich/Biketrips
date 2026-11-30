import type { MigrationInterface, QueryRunner } from "typeorm";

/** Expand-only fields for atomic ownership transfer and explicit Telegram reauthentication. */
export class AddClubOperations1739700000000 implements MigrationInterface {
  name = "AddClubOperations1739700000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE organizer_invitations
      ADD COLUMN previous_owner_role text
        CHECK (previous_owner_role IN ('admin', 'trip_organizer'))
    `);
    await queryRunner.query(`
      ALTER TABLE telegram_login_nonces
      ADD COLUMN purpose text NOT NULL DEFAULT 'login'
        CHECK (purpose IN ('login', 'sensitive_action'))
    `);
    await queryRunner.query(`
      CREATE INDEX telegram_login_nonces_purpose_status
      ON telegram_login_nonces (purpose, status)
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX telegram_login_nonces_purpose_status`);
    await queryRunner.query(`ALTER TABLE telegram_login_nonces DROP COLUMN purpose`);
    await queryRunner.query(`ALTER TABLE organizer_invitations DROP COLUMN previous_owner_role`);
  }
}
