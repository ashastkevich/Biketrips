import type { MigrationInterface, QueryRunner } from "typeorm";

export class ImportOrigins1740600000000 implements MigrationInterface {
  async up(q: QueryRunner) {
    await q.query(`
      ALTER TABLE imported_posts
        ADD COLUMN forwarded_from jsonb,
        ADD COLUMN secondary boolean NOT NULL DEFAULT false,
        ADD COLUMN candidate_trip_id uuid REFERENCES trips(id) ON DELETE SET NULL,
        ADD COLUMN match_info jsonb,
        ADD CONSTRAINT post_candidate_unlinked CHECK (candidate_trip_id IS NULL OR trip_id IS NULL);
      UPDATE imported_posts p SET secondary=true
        FROM trips t WHERE t.id=p.trip_id AND t.source_url IS DISTINCT FROM p.url
        AND EXISTS (SELECT FROM imported_posts a WHERE a.trip_id=t.id AND a.url=t.source_url);
      CREATE INDEX imported_post_candidate ON imported_posts(candidate_trip_id) WHERE candidate_trip_id IS NOT NULL;
      CREATE INDEX imported_post_trip_lookup ON imported_posts(trip_id);
      UPDATE import_sources SET attribution_mode='aggregator' WHERE lower(handle)='mskvelo' AND attribution_mode='mixed';
    `);
  }
  async down(q: QueryRunner) {
    await q.query(`
      DROP INDEX imported_post_trip_lookup;
      ALTER TABLE imported_posts DROP COLUMN match_info, DROP COLUMN candidate_trip_id,
        DROP COLUMN secondary, DROP COLUMN forwarded_from;
    `);
  }
}
