import type { MigrationInterface, QueryRunner } from "typeorm";

export class ClubActivity1740800000000 implements MigrationInterface {
  async up(runner: QueryRunner) {
    // A later moderation decision changes moderated_at. Never infer publication dates for old trips.
    await runner.query(`
      ALTER TABLE trips ADD COLUMN first_published_at timestamptz;
      CREATE FUNCTION stamp_first_trip_publication() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.status = 'published' AND NEW.first_published_at IS NULL
          AND (TG_OP = 'INSERT' OR OLD.status <> 'published') THEN
          NEW.first_published_at := now();
        END IF;
        RETURN NEW;
      END $$;
      CREATE TRIGGER first_trip_publication BEFORE INSERT OR UPDATE OF status ON trips
        FOR EACH ROW EXECUTE FUNCTION stamp_first_trip_publication();

      CREATE TABLE club_activity (
        event_id uuid PRIMARY KEY,
        club_id uuid NOT NULL REFERENCES organizers(id) ON DELETE CASCADE,
        trip_id uuid REFERENCES trips(id) ON DELETE CASCADE,
        kind text NOT NULL CHECK (kind IN ('view', 'registration', 'source', 'offer')),
        recorded_at timestamptz NOT NULL DEFAULT now(),
        CHECK ((trip_id IS NULL) = (kind = 'offer'))
      );
      CREATE INDEX club_activity_period ON club_activity(club_id, recorded_at);
      CREATE INDEX club_activity_trip ON club_activity(trip_id);
      CREATE INDEX club_publications ON trips(organizer_id, first_published_at)
        WHERE first_published_at IS NOT NULL;
    `);
  }

  async down(runner: QueryRunner) {
    await runner.query(`
      DROP TABLE club_activity;
      DROP TRIGGER first_trip_publication ON trips;
      DROP FUNCTION stamp_first_trip_publication();
      ALTER TABLE trips DROP COLUMN first_published_at;
    `);
  }
}
