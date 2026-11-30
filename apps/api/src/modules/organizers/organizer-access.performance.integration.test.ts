import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { DataSource, type DataSourceOptions } from "typeorm";

import { appDataSource } from "../../infrastructure/database/data-source.js";
import { CityEntity } from "../../infrastructure/database/entities/city.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { OrganizerAccessService } from "./organizer-access.service.js";

const adminUrlValue = process.env.TEST_DATABASE_ADMIN_URL;
const describeDatabase = describe.skipIf(!adminUrlValue);
let adminClient: pg.Client;
let dataSource: DataSource;
let databaseName = "";

describeDatabase("Organizer access query scaling", () => {
  beforeAll(async () => {
    const adminUrl = new URL(adminUrlValue!);
    if (!new Set(["localhost", "127.0.0.1", "::1"]).has(adminUrl.hostname)) {
      throw new Error("Access performance tests require a local database");
    }
    databaseName = `biketrips_access_perf_${randomUUID().replaceAll("-", "")}`;
    adminClient = new pg.Client({ connectionString: adminUrlValue });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    const testUrl = new URL(adminUrlValue!);
    testUrl.pathname = `/${databaseName}`;
    dataSource = new DataSource({ ...appDataSource.options, url: testUrl.toString() } as DataSourceOptions);
    await dataSource.initialize();
    await dataSource.runMigrations();
  }, 60_000);

  afterAll(async () => {
    await dataSource?.destroy();
    await adminClient?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminClient?.end();
  });

  it("uses exactly two authorization queries for 1, 10 and 50 real trips", async () => {
    const owner = await dataSource.getRepository(UserEntity).save({ name: "Performance owner", role: "user" });
    const club = await dataSource.getRepository(OrganizerEntity).save({
      userId: owner.id, kind: "club", displayName: "Performance club", isClaimed: true, claimedAt: new Date(),
    });
    await dataSource.getRepository(OrganizerMembershipEntity).save({
      organizerId: club.id, userId: owner.id, role: "owner", status: "active", createdByUserId: owner.id,
    });
    const city = await dataSource.getRepository(CityEntity).findOneByOrFail({ slug: "moscow" });
    const trips = await dataSource.getRepository(TripEntity).save(Array.from({ length: 50 }, (_, index) => ({
      organizerId: club.id,
      createdByUserId: owner.id,
      cityId: city.id,
      title: `Performance trip ${index}`,
      description: "Query scaling",
      startAt: new Date(Date.now() + (index + 1) * 86400_000),
      startLocationName: "Park",
      publicSlug: randomUUID(),
      status: "published" as const,
      moderationStatus: "approved" as const,
      managementMode: "organizer" as const,
    })));
    const service = new OrganizerAccessService(
      dataSource.getRepository(OrganizerMembershipEntity),
      dataSource.getRepository(TripLeaderEntity),
    );
    const selectQueries: string[] = [];
    dataSource.setOptions({ logger: {
      logQuery: (query: string) => { if (/^\s*SELECT/i.test(query)) selectQueries.push(query); },
    } as never });
    const counts: Record<number, number> = {};
    for (const size of [1, 10, 50]) {
      selectQueries.length = 0;
      const access = await service.getTripAccessMany(trips.slice(0, size), { id: owner.id, role: "user" });
      expect(access.size).toBe(size);
      expect([...access.values()].every((permissions) => permissions.canManageParticipants)).toBe(true);
      counts[size] = selectQueries.length;
      expect(selectQueries).toHaveLength(2);
    }
    console.log(JSON.stringify({ event: "organizer.access_query_baseline", tripsToSelectQueries: counts }));
  });
});
