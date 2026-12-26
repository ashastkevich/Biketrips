import { randomUUID } from "node:crypto";
import pg from "pg";
import { DataSource, type DataSourceOptions } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { appDataSource } from "../../infrastructure/database/data-source.js";
import { readAnalytics } from "./analytics.js";

const url = process.env.TEST_DATABASE_ADMIN_URL;
describe.skipIf(!url)("admin analytics on PostgreSQL", () => {
  const name = "biketrips_analytics_" + randomUUID().replaceAll("-", "");
  let admin: pg.Client;
  let db: DataSource;

  beforeAll(async () => {
    const target = new URL(url!);
    if (!["localhost", "127.0.0.1", "[::1]"].includes(target.hostname)) throw new Error("Local database required");
    admin = new pg.Client({ connectionString: url });
    await admin.connect();
    await admin.query(`CREATE DATABASE "${name}"`);
    target.pathname = "/" + name;
    db = new DataSource({ ...appDataSource.options, url: target.href } as DataSourceOptions);
    await db.initialize();
    await db.runMigrations();
  }, 30000);

  afterAll(async () => {
    if (db?.isInitialized) await db.destroy();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
      await admin.end();
    }
  });

  it("fills empty days and does not count import placeholders as users", async () => {
    const report = await readAnalytics(db, 90);
    expect(report.totalUsers).toBe(0);
    expect(report.daily).toHaveLength(90);
    expect(report.daily.every(day => day.published === 0)).toBe(true);
    expect(report.occupancy).toBeNull();
    expect(report.rankings.trips).toEqual([]);
    expect(report.rankings.channels[0]).toMatchObject({ published: 0, views: 0, clicks: 0 });
  });

  it("separates actions, counts unique people, and respects Moscow midnight", async () => {
    await db.query(`
      INSERT INTO users (name, email, email_verified_at)
        VALUES ('A','a@example.test',now()), ('B','b@example.test',now());
      INSERT INTO telegram_accounts (telegram_id,user_id)
        SELECT 123456, id FROM users WHERE email='a@example.test';
      INSERT INTO organizers (user_id,display_name,kind)
        SELECT id,'Test Club','club' FROM users WHERE email='a@example.test';
      INSERT INTO trips (organizer_id,city_id,title,description,start_at,start_location_name,public_slug,
                         status,source,created_by_user_id,max_participants,import_source_id)
        SELECT o.id, c.id, x.slug, 'Ride', now()+interval '1 day', 'Park', x.slug,
          'published', x.source, o.user_id, 4,
          CASE WHEN x.source='telegram_import' THEN (SELECT id FROM import_sources LIMIT 1) END
        FROM organizers o CROSS JOIN (SELECT id FROM cities LIMIT 1) c
        CROSS JOIN (VALUES ('local','native'),('import','telegram_import')) x(slug,source)
        WHERE o.display_name='Test Club';
      INSERT INTO trip_participants (trip_id,user_id,name,status)
        SELECT t.id,u.id,u.name,CASE WHEN u.name='A' THEN 'confirmed' ELSE 'cancelled' END
        FROM users u CROSS JOIN trips t WHERE t.public_slug='local' AND u.email LIKE '%@example.test';
      INSERT INTO club_activity (event_id,club_id,trip_id,kind,recorded_at)
        SELECT uuid_generate_v4(), organizer_id, id, x.kind,
          (date_trunc('day',now() AT TIME ZONE 'Europe/Moscow') AT TIME ZONE 'Europe/Moscow')
          - interval '6 days' - x.age
        FROM trips CROSS JOIN (VALUES ('view',interval '0 seconds'),('view',interval '0 seconds'),
          ('registration',interval '0 seconds'),('view',interval '1 second')) x(kind,age)
        WHERE public_slug='import';
    `);
    const report = await readAnalytics(db, 7);
    expect(report.totalUsers).toBe(2);
    expect(report.current).toEqual({ users: 2, active: 2, published: 2, imported: 1,
      applications: 2, cancellations: 1, views: 2, clicks: 1 });
    expect(report.daily[0]?.views).toBe(2);
    expect(report.previous.views).toBe(1);
    expect(report.occupancy).toBe(25);
    expect(report.limitedTrips).toBe(1);
    expect(report.rankings.clubs[0]).toMatchObject({ name: "Test Club", published: 2, views: 2, clicks: 1 });
    expect(report.rankings.channels[0]).toMatchObject({ published: 1, views: 2, clicks: 1 });
    expect(report.rankings.cities[0]).toMatchObject({ participants: 1, applications: 2 });
    expect(JSON.stringify(report)).not.toContain("@example.test");
  });
});
