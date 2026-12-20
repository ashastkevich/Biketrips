import type { MigrationInterface, QueryRunner } from "typeorm";

export class ImportSchedule1740700000000 implements MigrationInterface {
  async up(query: QueryRunner) {
    await query.query("ALTER TABLE import_sources ADD COLUMN interval_minutes integer CHECK(interval_minutes BETWEEN 1 AND 10080)");
    await query.query("CREATE UNIQUE INDEX import_source_handle_ci ON import_sources(lower(handle))");
  }

  async down(query: QueryRunner) {
    await query.query("DROP INDEX import_source_handle_ci");
    await query.query("ALTER TABLE import_sources DROP COLUMN interval_minutes");
  }
}
