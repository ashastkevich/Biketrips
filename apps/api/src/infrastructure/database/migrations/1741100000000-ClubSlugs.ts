import type { MigrationInterface, QueryRunner } from "typeorm";

import { assignOrganizerSlug } from "../organizer-slug.js";

export class ClubSlugs1741100000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    await runner.query(`
      ALTER TABLE organizers ADD COLUMN public_slug text;
      CREATE TABLE club_slugs (
        slug text PRIMARY KEY,
        organizer_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE
      );
      CREATE INDEX club_slugs_organizer_idx ON club_slugs (organizer_id);
    `);
    const clubs = await runner.query(`
      SELECT id, display_name FROM organizers WHERE kind = 'club'
      ORDER BY archived_at IS NOT NULL, is_claimed DESC, created_at, id
    `);
    for (const club of clubs) {
      await assignOrganizerSlug(runner.manager, club.id, club.display_name, "club", "club_slugs");
    }
  }

  async down(runner: QueryRunner) {
    await runner.query("DROP TABLE club_slugs; ALTER TABLE organizers DROP COLUMN public_slug");
  }
}
