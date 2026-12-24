import type { MigrationInterface, QueryRunner } from "typeorm";

export class ImportSnapshots1740850000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query("ALTER TABLE imported_posts ADD COLUMN source_snapshot jsonb");
  }

  async down(runner: QueryRunner) {
    await runner.query("ALTER TABLE imported_posts DROP COLUMN source_snapshot");
  }
}
