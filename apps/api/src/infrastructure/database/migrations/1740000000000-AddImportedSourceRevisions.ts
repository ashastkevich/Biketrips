import type { MigrationInterface, QueryRunner } from "typeorm";

/** Stores source changes separately after a club takes over an imported trip. */
export class AddImportedSourceRevisions1740000000000 implements MigrationInterface {
  name = "AddImportedSourceRevisions1740000000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE imported_posts
      ADD COLUMN source_revision jsonb,
      ADD COLUMN source_revision_received_at timestamptz
    `);
    await queryRunner.query(`
      CREATE INDEX imported_posts_source_revision_idx
      ON imported_posts (source_revision_received_at)
      WHERE source_revision IS NOT NULL
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS imported_posts_source_revision_idx`);
    await queryRunner.query(`
      ALTER TABLE imported_posts
      DROP COLUMN source_revision,
      DROP COLUMN source_revision_received_at
    `);
  }
}
