import type { MigrationInterface, QueryRunner } from "typeorm";

export class AddOrganizerMergeTarget1740100000000 implements MigrationInterface {
  name = "AddOrganizerMergeTarget1740100000000";

  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "organizers" ADD "merged_into_organizer_id" uuid`);
    await queryRunner.query(`ALTER TABLE "organizers" ADD CONSTRAINT "organizers_merged_into_fk" FOREIGN KEY ("merged_into_organizer_id") REFERENCES "organizers"("id") ON DELETE RESTRICT`);
    await queryRunner.query(`CREATE INDEX "organizers_merged_into_index" ON "organizers" ("merged_into_organizer_id") WHERE "merged_into_organizer_id" IS NOT NULL`);
    await queryRunner.query(`ALTER TABLE "organizers" ADD CONSTRAINT "organizers_merge_not_self" CHECK ("merged_into_organizer_id" IS NULL OR "merged_into_organizer_id" <> "id")`);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE "organizers" DROP CONSTRAINT "organizers_merge_not_self"`);
    await queryRunner.query(`DROP INDEX "organizers_merged_into_index"`);
    await queryRunner.query(`ALTER TABLE "organizers" DROP CONSTRAINT "organizers_merged_into_fk"`);
    await queryRunner.query(`ALTER TABLE "organizers" DROP COLUMN "merged_into_organizer_id"`);
  }
}
