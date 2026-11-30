import type { MigrationInterface, QueryRunner } from "typeorm";

/** Records consumed step-up confirmations so one confirmation cannot authorize two actions. */
export class AddSensitiveActionTokens1740200000000 implements MigrationInterface {
  name = "AddSensitiveActionTokens1740200000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE sensitive_action_tokens (
        jti uuid PRIMARY KEY,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at timestamptz NOT NULL,
        consumed_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    await queryRunner.query(
      `CREATE INDEX sensitive_action_tokens_expiry ON sensitive_action_tokens (expires_at)`
    );
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE sensitive_action_tokens`);
  }
}