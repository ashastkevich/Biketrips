import type { MigrationInterface, QueryRunner } from "typeorm";

export class ClubClaimCodes1741000000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      CREATE TABLE club_claim_codes (
        club_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
        user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        handle text NOT NULL,
        chat_id text NOT NULL,
        code text UNIQUE NOT NULL,
        expires_at timestamptz NOT NULL,
        last_check_at timestamptz,
        PRIMARY KEY (club_id, user_id)
      );
      CREATE INDEX club_claim_expiry ON club_claim_codes(expires_at);
    `);
  }
  async down(runner: QueryRunner) {
    await runner.query("DROP TABLE club_claim_codes");
  }
}
