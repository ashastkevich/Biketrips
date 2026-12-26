import type { MigrationInterface, QueryRunner } from "typeorm";

import { assignOrganizerSlug } from "../organizer-slug.js";

export class PersonalOrganizerSlugs1741200000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    // Clubs, people and all their historical URLs share /organizers/:reference.
    await runner.query("ALTER TABLE club_slugs RENAME TO organizer_slugs");
    const people = await runner.query(`
      SELECT o.id, u.name FROM organizers o JOIN users u ON u.id = o.user_id
      WHERE o.kind = 'person'
      ORDER BY o.archived_at IS NOT NULL, o.is_claimed DESC, o.created_at, o.id
    `);
    for (const person of people) {
      await assignOrganizerSlug(runner.manager, person.id, person.name, "person");
    }
  }

  async down(runner: QueryRunner) {
    await runner.query(`
      DELETE FROM organizer_slugs s USING organizers o WHERE o.id = s.organizer_id AND o.kind = 'person';
      UPDATE organizers SET public_slug = NULL WHERE kind = 'person';
      ALTER TABLE organizer_slugs RENAME TO club_slugs;
    `);
  }
}
