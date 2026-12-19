import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The organizer chain (PRD 13.5) ends at the source channel itself. Its club candidate is
 * created once per source and reused, so the link lives on the source rather than being
 * guessed from a name on every import.
 */
export class AddImportSourceFallbackOrganizer1740300000000 implements MigrationInterface {
  name = "AddImportSourceFallbackOrganizer1740300000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "import_sources" ADD "fallback_organizer_id" uuid`);
    await queryRunner.query(`ALTER TABLE "import_sources" ADD CONSTRAINT "import_sources_fallback_organizer_fk" FOREIGN KEY ("fallback_organizer_id") REFERENCES "organizers"("id") ON DELETE SET NULL`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "import_sources" DROP CONSTRAINT "import_sources_fallback_organizer_fk"`);
    await queryRunner.query(`ALTER TABLE "import_sources" DROP COLUMN "fallback_organizer_id"`);
  }
}