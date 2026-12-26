import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { DataSource, type DataSourceOptions } from "typeorm";

import { appDataSource } from "../../infrastructure/database/data-source.js";
import { AuditEventEntity } from "../../infrastructure/database/entities/audit-event.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { issueSensitiveActionToken } from "../auth/sensitive-action.js";
import { OrganizerMergesService } from "./organizer-merges.service.js";
import { OrganizersService } from "./organizers.service.js";
import { CityEntity } from "../../infrastructure/database/entities/city.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";

const adminUrlValue = process.env.TEST_DATABASE_ADMIN_URL;
const describeDatabase = describe.skipIf(!adminUrlValue);
let adminClient: pg.Client;
let dataSource: DataSource;
let databaseName = "";
let service: OrganizerMergesService;

async function createUser(name: string, role: "user" | "admin" = "user") {
  return dataSource.getRepository(UserEntity).save(dataSource.getRepository(UserEntity).create({ name, role }));
}
async function createClub(userId: string, displayName: string) {
  const club = await dataSource.getRepository(OrganizerEntity).save(dataSource.getRepository(OrganizerEntity).create({
    displayName, kind: "club", userId, isClaimed: true, claimedAt: new Date(), isVerified: false,
  }));
  await dataSource.getRepository(OrganizerMembershipEntity).save(dataSource.getRepository(OrganizerMembershipEntity).create({
    organizerId: club.id, userId, role: "owner", status: "active", createdByUserId: userId,
  }));
  return club;
}

describeDatabase("OrganizerMergesService PostgreSQL integration", () => {
  beforeAll(async () => {
    const adminUrl = new URL(adminUrlValue!);
    if (!new Set(["localhost", "127.0.0.1", "::1"]).has(adminUrl.hostname)) throw new Error("Local database required");
    databaseName = `biketrips_merges_${randomUUID().replaceAll("-", "")}`;
    adminClient = new pg.Client({ connectionString: adminUrlValue });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    const testUrl = new URL(adminUrlValue!);
    testUrl.pathname = `/${databaseName}`;
    dataSource = new DataSource({ ...appDataSource.options, url: testUrl.toString() } as DataSourceOptions);
    await dataSource.initialize();
    await dataSource.runMigrations();
    service = new OrganizerMergesService(dataSource);
  }, 60_000);

  afterAll(async () => {
    await dataSource?.destroy();
    await adminClient?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminClient?.end();
  });

  it("reserves unique club URLs and keeps old links after renames", async () => {
    const owner = await createUser("Owner");
    const profiles = new OrganizersService(dataSource.getRepository(OrganizerEntity), dataSource.getRepository(TripEntity));
    const first = await createClub(owner.id, "Вело Ёж");
    const second = await createClub(owner.id, "Velo Yozh");
    expect(first.publicSlug).toBe("velo-yozh");
    expect(second.publicSlug).toBe("velo-yozh-2");
    first.displayName = "Колёса";
    await dataSource.getRepository(OrganizerEntity).save(first);
    await expect(profiles.get(first.id)).rejects.toThrow("Organizer not found");
    for (const reference of ["velo-yozh", "kolyosa"]) {
      await expect(profiles.get(reference)).resolves.toMatchObject({ id: first.id, publicSlug: "kolyosa" });
    }
    await expect(profiles.get("velo-yozh-2")).resolves.toMatchObject({ id: second.id });
    await expect(profiles.get("unknown-club")).rejects.toThrow("Organizer not found");
    expect((await createClub(owner.id, "Me")).publicSlug).toBe("club-me");
  });

  it("uses the current profile name across claims, renames and club name collisions", async () => {
    const owner = await createUser("Иван Петров");
    await createClub(owner.id, "Иван Петров");
    const repository = dataSource.getRepository(OrganizerEntity);
    const profiles = new OrganizersService(repository, dataSource.getRepository(TripEntity));
    const person = await repository.save(repository.create({
      userId: owner.id, kind: "person", displayName: "Original import", isClaimed: false,
    }));
    expect(person.publicSlug).toBe("ivan-petrov-2");
    owner.name = "Иван Ёж";
    await dataSource.getRepository(UserEntity).save(owner);
    await expect(profiles.get("ivan-petrov-2")).resolves.toMatchObject({ id: person.id, publicSlug: "ivan-yozh" });
    person.userId = (await createUser("Пётр Соколов")).id;
    await repository.save(person);
    await expect(profiles.get(person.id)).rejects.toThrow("Organizer not found");
    for (const reference of ["ivan-yozh", "pyotr-sokolov"]) {
      await expect(profiles.get(reference)).resolves.toMatchObject({ id: person.id, publicSlug: "pyotr-sokolov" });
    }
    await expect(profiles.get("ivan-petrov")).resolves.toMatchObject({ kind: "club" });
  });

  it("merges an unclaimed duplicate, preserves its public resolution and audits both sides", async () => {
    const admin = await createUser("Admin", "admin");
    const user = await createUser("Owner");
    const target = await createClub(user.id, "Canonical club");
    const source = await dataSource.getRepository(OrganizerEntity).save(dataSource.getRepository(OrganizerEntity).create({
      displayName: "Duplicate", kind: "club", userId: user.id, isClaimed: false, isVerified: false,
    }));
    const result = await service.merge(source.id, target.id, { id: admin.id, role: "admin" }, issueSensitiveActionToken(admin.id).reauthToken);
    expect(result).toMatchObject({ sourceId: source.id, targetId: target.id });
    const merged = await dataSource.getRepository(OrganizerEntity).findOneByOrFail({ id: source.id });
    expect(merged).toMatchObject({ mergedIntoOrganizerId: target.id, isClaimed: false });
    expect(merged.archivedAt).not.toBeNull();
    const publicProfiles = new OrganizersService(dataSource.getRepository(OrganizerEntity), dataSource.getRepository(TripEntity));
    await expect(publicProfiles.get("duplicate")).resolves.toMatchObject({ id: target.id, publicSlug: "canonical-club" });
    await expect(publicProfiles.get(source.id)).rejects.toThrow("Organizer not found");
    expect(await dataSource.getRepository(AuditEventEntity).count({ where: [
      { organizerId: source.id, action: "organizer.merged" }, { organizerId: target.id, action: "organizer.merge_received" },
    ] })).toBe(2);
  });

  it("moves public credits without granting management and refuses a shared ride", async () => {
    const admin = await createUser("History admin", "admin");
    const person = async (displayName: string) => dataSource.getRepository(OrganizerEntity).save({
      displayName, userId: (await createUser(displayName)).id, kind: "person", isClaimed: false,
    });
    const [source, target] = await Promise.all([person("Imported"), person("Canonical")]);
    const city = await dataSource.getRepository(CityEntity).findOneByOrFail({ slug: "moscow" });
    const trip = await dataSource.getRepository(TripEntity).save({
      title: "History", description: "Test", publicSlug: "history", cityId: city.id, startAt: new Date(),
      startLocationName: "Start", organizerId: source.id, importedOrganizerId: source.id,
      managementMode: "platform", source: "telegram_import", sourceSyncMode: "automatic",
    });
    const leaders = dataSource.getRepository(TripLeaderEntity);
    const credit = await leaders.save({ tripId: trip.id, personOrganizerId: source.id, isPrimary: true,
      source: "telegram_import", status: "active", canManage: false, isPublic: true });
    const duplicate = await leaders.save({ tripId: trip.id, personOrganizerId: target.id,
      source: "manual", status: "active", canManage: false, isPublic: true });
    const merge = () => service.merge(source.id, target.id, { id: admin.id, role: "admin" }, issueSensitiveActionToken(admin.id).reauthToken);
    await expect(merge()).rejects.toMatchObject({ status: 409 });
    await leaders.delete(duplicate.id);
    await merge();
    expect(await leaders.findOneByOrFail({ id: credit.id })).toMatchObject({
      personOrganizerId: target.id, canManage: false, isPrimary: true, isPublic: true,
    });
    expect(await dataSource.getRepository(TripEntity).findOneByOrFail({ id: trip.id })).toMatchObject({
      organizerId: target.id, importedOrganizerId: target.id, managementMode: "platform",
    });
  });

  it("never silently transfers active memberships", async () => {
    const admin = await createUser("Admin two", "admin");
    const user = await createUser("Owner two");
    const target = await createClub(user.id, "Target");
    const source = await createClub(user.id, "Source");
    await expect(service.merge(source.id, target.id, { id: admin.id, role: "admin" }, issueSensitiveActionToken(admin.id).reauthToken))
      .rejects.toMatchObject({ status: 409 });
    expect((await dataSource.getRepository(OrganizerEntity).findOneByOrFail({ id: source.id })).mergedIntoOrganizerId).toBeNull();
  });

  it("requires platform admin and reauthentication", async () => {
    const user = await createUser("Ordinary user");
    const target = await createClub(user.id, "Target two");
    const source = await createClub(user.id, "Source two");
    await expect(service.merge(source.id, target.id, { id: user.id, role: "user" }, "bad")).rejects.toMatchObject({ status: 404 });
  });
});
