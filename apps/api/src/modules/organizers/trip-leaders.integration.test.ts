import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pg from "pg";
import { DataSource, type DataSourceOptions } from "typeorm";

import { appDataSource } from "../../infrastructure/database/data-source.js";
import { AuditEventEntity } from "../../infrastructure/database/entities/audit-event.entity.js";
import { CityEntity } from "../../infrastructure/database/entities/city.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { RouteFileEntity } from "../../infrastructure/database/entities/route-file.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { TripUpdateEntity } from "../../infrastructure/database/entities/trip-update.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import type { NotificationsService } from "../notifications/notifications.service.js";
import { TripsService } from "../trips/trips.service.js";
import { ClubsService } from "./clubs.service.js";
import { OrganizerAccessService } from "./organizer-access.service.js";
import { TripLeadersService } from "./trip-leaders.service.js";

const adminUrlValue = process.env.TEST_DATABASE_ADMIN_URL;
const describeDatabase = describe.skipIf(!adminUrlValue);
let adminClient: pg.Client;
let dataSource: DataSource;
let clubs: ClubsService;
let access: OrganizerAccessService;
let leaders: TripLeadersService;
let trips: TripsService;
let databaseName = "";

function actor(id: string) {
  return { id, role: "user" as const };
}

async function user(name: string): Promise<UserEntity> {
  return dataSource.getRepository(UserEntity).save({ name, role: "user" });
}

async function trip(organizerId: string, createdByUserId: string): Promise<TripEntity> {
  const city = await dataSource.getRepository(CityEntity).findOneByOrFail({ slug: "moscow" });
  return dataSource.getRepository(TripEntity).save({
    organizerId,
    createdByUserId,
    cityId: city.id,
    title: "Leader test ride",
    description: "Test",
    startAt: new Date(Date.now() + 86400_000),
    startLocationName: "Park",
    publicSlug: randomUUID(),
    status: "published",
    moderationStatus: "approved",
    managementMode: "organizer",
  });
}

describeDatabase("TripLeadersService PostgreSQL integration", () => {
  beforeAll(async () => {
    const adminUrl = new URL(adminUrlValue!);
    if (!new Set(["localhost", "127.0.0.1", "::1"]).has(adminUrl.hostname)) {
      throw new Error("Leader integration tests require a local database");
    }
    databaseName = `biketrips_leaders_${randomUUID().replaceAll("-", "")}`;
    adminClient = new pg.Client({ connectionString: adminUrlValue });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    const testUrl = new URL(adminUrlValue!);
    testUrl.pathname = `/${databaseName}`;
    dataSource = new DataSource({ ...appDataSource.options, url: testUrl.toString() } as DataSourceOptions);
    await dataSource.initialize();
    await dataSource.runMigrations();
    clubs = new ClubsService(dataSource);
    access = new OrganizerAccessService(
      dataSource.getRepository(OrganizerMembershipEntity),
      dataSource.getRepository(TripLeaderEntity),
    );
    leaders = new TripLeadersService(dataSource, access, clubs);
    trips = new TripsService(
      dataSource.getRepository(TripEntity),
      dataSource.getRepository(TripUpdateEntity),
      dataSource.getRepository(OrganizerEntity),
      dataSource.getRepository(UserEntity),
      dataSource.getRepository(CityEntity),
      dataSource.getRepository(RouteFileEntity),
      {
        enqueueTripCancelled: async () => undefined,
        enqueueTripKeyChanges: async () => undefined,
        enqueueModerationSubmitted: async () => undefined,
      } as unknown as NotificationsService,
      access,
      dataSource,
    );
  }, 60_000);

  afterAll(async () => {
    await dataSource?.destroy();
    await adminClient?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminClient?.end();
  });

  it("invites a registered user without club membership and exposes only accepted public leaders", async () => {
    const owner = await user("Owner");
    const invited = await user("Leader");
    const outsider = await user("Outsider");
    const club = await clubs.createClub(actor(owner.id), { displayName: "Leader club" });
    const ride = await trip(club.organizer.id, owner.id);
    const invitation = await leaders.invite(ride.id, actor(owner.id), {
      userId: invited.id,
      canManage: true,
      isPublic: true,
    });

    expect(await leaders.preview(invitation.token)).toMatchObject({
      kind: "trip_leader",
      trip: { id: ride.id },
    });
    expect(await leaders.list(ride.id, null)).toEqual([]);
    expect(await leaders.listMine(actor(invited.id))).toHaveLength(1);
    expect((await leaders.listMine(actor(invited.id)))[0]).toMatchObject({ status: "pending" });
    expect((await access.getTripAccess(ride, actor(invited.id))).canManageParticipants).toBe(false);
    await expect(leaders.accept(invitation.token, actor(outsider.id))).rejects.toMatchObject({ status: 403 });
    await leaders.accept(invitation.token, actor(invited.id));

    const publicLeaders = await leaders.list(ride.id, null);
    expect(publicLeaders).toHaveLength(1);
    expect(publicLeaders[0]).toMatchObject({ displayName: "Leader", status: "active", canManage: false });
    expect(publicLeaders[0]).not.toHaveProperty("userId");
    expect((await access.getTripAccess(ride, actor(invited.id))).canManageParticipants).toBe(true);
    expect((await access.getTripAccess(ride, actor(invited.id))).canManageLeaders).toBe(false);
    expect(await leaders.listMine(actor(invited.id))).toHaveLength(1);
    const invitedContexts = await clubs.listContexts(actor(invited.id));
    expect(invitedContexts.data).toHaveLength(1);
    expect(invitedContexts.data[0]).toMatchObject({
      organizer: { kind: "person" },
      membershipRole: "owner",
    });
    expect(invitedContexts.data[0]!.organizer.id).not.toBe(club.organizer.id);
    expect(await dataSource.getRepository(AuditEventEntity).countBy({ action: "trip_leader.accepted" })).toBe(1);
  });

  it("limits withdrawal to management of the selected club and preserves public credits", async () => {
    const owner = actor((await user("Two clubs")).id);
    const member = actor((await user("Shared leader")).id);
    const a = await clubs.createClub(owner, { displayName: "First" });
    const b = await clubs.createClub(owner, { displayName: "Second" });
    const invite = await clubs.createInvitation(a.organizer.id, owner, { role: "trip_organizer", userId: member.id });
    await clubs.acceptInvitation(invite.token, member);
    const first = await trip(a.organizer.id, owner.id);
    const second = await trip(b.organizer.id, owner.id);
    for (const ride of [first, second]) {
      const offer = await leaders.invite(ride.id, owner, { userId: member.id });
      await leaders.accept(offer.token, member);
    }
    const membership = await dataSource.getRepository(OrganizerMembershipEntity)
      .findOneByOrFail({ organizerId: a.organizer.id, userId: member.id });
    await clubs.revokeMembership(a.organizer.id, membership.id, owner, true);
    expect((await access.getTripAccess(first, member)).canEditTrip).toBe(false);
    expect((await access.getTripAccess(second, member)).canEditTrip).toBe(true);
    expect(await leaders.list(first.id, null)).toHaveLength(1);
  });

  it("keeps concurrent leader acceptance idempotent and prevents standalone leaders from inviting", async () => {
    const owner = await user("Race owner");
    const invited = await user("Race leader");
    const other = await user("Other leader");
    const club = await clubs.createClub(actor(owner.id), { displayName: "Race leader club" });
    const ride = await trip(club.organizer.id, owner.id);
    const invitation = await leaders.invite(ride.id, actor(owner.id), { userId: invited.id });
    const results = await Promise.allSettled([
      leaders.accept(invitation.token, actor(invited.id)),
      leaders.accept(invitation.token, actor(invited.id)),
    ]);
    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    expect(await dataSource.getRepository(TripLeaderEntity).countBy({ tripId: ride.id, status: "active" })).toBe(1);
    await expect(leaders.invite(ride.id, actor(invited.id), { userId: other.id }))
      .rejects.toMatchObject({ status: 403 });
  });

  it("updates management scope, supports one primary and revokes access immediately", async () => {
    const owner = await user("Update owner");
    const first = await user("First primary");
    const second = await user("Second primary");
    const club = await clubs.createClub(actor(owner.id), { displayName: "Update club" });
    const ride = await trip(club.organizer.id, owner.id);
    const firstInvite = await leaders.invite(ride.id, actor(owner.id), {
      userId: first.id,
      isPrimary: true,
    });
    const secondInvite = await leaders.invite(ride.id, actor(owner.id), {
      userId: second.id,
      isPrimary: true,
    });
    await leaders.accept(firstInvite.token, actor(first.id));
    await leaders.accept(secondInvite.token, actor(second.id));
    const managing = await leaders.list(ride.id, actor(owner.id));
    expect(managing.filter((leader) => leader.isPrimary)).toHaveLength(1);
    expect(managing.find((leader) => leader.displayName === "Second primary")?.isPrimary).toBe(true);

    const secondLeader = managing.find((leader) => leader.displayName === "Second primary")!;
    await leaders.update(ride.id, secondLeader.id, actor(owner.id), { canManage: false });
    expect((await access.getTripAccess(ride, actor(second.id))).canManageParticipants).toBe(false);
    expect((await leaders.list(ride.id, null)).find((leader) => leader.id === secondLeader.id)?.canManage).toBe(false);
    await leaders.update(ride.id, secondLeader.id, actor(owner.id), { canManage: true });
    expect((await access.getTripAccess(ride, actor(second.id))).canManageParticipants).toBe(true);
    await leaders.revoke(ride.id, secondLeader.id, actor(owner.id));
    expect((await access.getTripAccess(ride, actor(second.id))).canManageParticipants).toBe(false);
    expect(await leaders.listMine(actor(second.id))).toEqual([]);

    // Granting and removing management of a trip must be visible in the journal.
    const updateEvents = await dataSource.getRepository(AuditEventEntity).find({
      where: { tripId: ride.id, action: "trip_leader.updated", targetId: secondLeader.id },
      order: { createdAt: "ASC" },
    });
    expect(updateEvents).toHaveLength(2);
    expect(updateEvents.map((event) => event.metadata.canManage)).toEqual([false, true]);
    expect(updateEvents.every((event) => event.actorUserId === owner.id)).toBe(true);
  });

  it.each(["finished", "published"] as const)("locks %s rides even with an outstanding invitation", async status => {
    const owner = actor((await user("Archive owner")).id);
    const invited = actor((await user("Pending leader")).id);
    const admin = { id: (await user("Platform admin")).id, role: "admin" as const };
    const club = await clubs.createClub(owner, { displayName: "Archive club" });
    const ride = await trip(club.organizer.id, owner.id);
    const offer = await leaders.invite(ride.id, owner, { userId: invited.id });
    const assignments = dataSource.getRepository(TripLeaderEntity);
    const pending = await assignments.findOneByOrFail({ tripId: ride.id });
    // Exercise both early completion and the interval before the automatic finish job.
    await dataSource.getRepository(TripEntity).update(ride.id, {
      status, startAt: status === "finished" ? ride.startAt : new Date(Date.now() - 60_000),
    });
    for (const viewer of [owner, admin]) {
      const result = await trips.getVisibleBySlugOrId(ride.id, viewer);
      expect(result.access).toMatchObject({
        canViewPrivate: true, canEditTrip: false, canManageParticipants: false, canManageLeaders: false,
      });
      await expect(leaders.invite(ride.id, viewer, { userId: admin.id })).rejects.toMatchObject({ status: 403 });
      await expect(leaders.update(ride.id, pending.id, viewer, { isPrimary: true })).rejects.toMatchObject({ status: 403 });
      await expect(leaders.revoke(ride.id, pending.id, viewer)).rejects.toMatchObject({ status: 403 });
      await expect(trips.update(ride.id, { title: "Changed" }, viewer)).rejects.toMatchObject({ status: 403 });
    }
    await expect(leaders.preview(offer.token)).resolves.toMatchObject({ status: "expired" });
    await expect(leaders.accept(offer.token, invited)).rejects.toMatchObject({ status: 410 });
    await expect(leaders.revokeInvitation(offer.id, owner)).rejects.toMatchObject({ status: 410 });
    expect(await leaders.listMine(invited)).toEqual([]);
    expect(await assignments.findBy({ tripId: ride.id })).toMatchObject([{ id: pending.id, status: "pending" }]);
  });

  it("revokes a pending invitation and its exact assignment", async () => {
    const owner = await user("Revoke owner");
    const invited = await user("Pending leader");
    const club = await clubs.createClub(actor(owner.id), { displayName: "Revoke leader club" });
    const ride = await trip(club.organizer.id, owner.id);
    const invitation = await leaders.invite(ride.id, actor(owner.id), { userId: invited.id });
    await leaders.revokeInvitation(invitation.id, actor(owner.id));
    await expect(leaders.accept(invitation.token, actor(invited.id))).rejects.toMatchObject({ status: 410 });
    expect(await leaders.list(ride.id, actor(owner.id))).toMatchObject([{ status: "revoked" }]);
  });

  it("rejects cross-trip leader IDs and cross-club management without changing assignments", async () => {
    const firstOwner = await user("First tenant owner");
    const secondOwner = await user("Second tenant owner");
    const leader = await user("Cross-tenant leader");
    const firstClub = await clubs.createClub(actor(firstOwner.id), { displayName: "First tenant" });
    const secondClub = await clubs.createClub(actor(secondOwner.id), { displayName: "Second tenant" });
    const firstRide = await trip(firstClub.organizer.id, firstOwner.id);
    const secondRide = await trip(secondClub.organizer.id, secondOwner.id);
    const invitation = await leaders.invite(firstRide.id, actor(firstOwner.id), {
      userId: leader.id, canManage: true,
    });
    await leaders.accept(invitation.token, actor(leader.id));
    const assignment = (await leaders.list(firstRide.id, actor(firstOwner.id)))[0]!;

    await expect(leaders.update(secondRide.id, assignment.id, actor(secondOwner.id), { canManage: false }))
      .rejects.toMatchObject({ status: 404 });
    await expect(leaders.update(firstRide.id, assignment.id, actor(secondOwner.id), { canManage: false }))
      .rejects.toMatchObject({ status: 403 });
    await expect(leaders.revoke(secondRide.id, assignment.id, actor(secondOwner.id)))
      .rejects.toMatchObject({ status: 404 });
    expect((await access.getTripAccess(firstRide, actor(leader.id))).canManageParticipants).toBe(true);
    expect((await access.getTripAccess(secondRide, actor(leader.id))).canManageParticipants).toBe(false);
  });

  it("keeps club and actor context in trip mutations and transactional audit", async () => {
    const owner = await user("Trip actor");
    const club = await clubs.createClub(actor(owner.id), { displayName: "Audit club" });
    const city = await dataSource.getRepository(CityEntity).findOneByOrFail({ slug: "moscow" });
    const created = await trips.create({
      title: "Audited club ride",
      description: "Test",
      startAt: new Date(Date.now() + 86400_000).toISOString(),
      startLocationName: "Park",
      distanceKm: 30,
      difficulty: "easy",
      asphaltPercent: 100,
      unpavedPercent: 0,
      organizerId: club.organizer.id,
      cityId: city.id,
    }, { ...actor(owner.id), name: owner.name, phoneVerified: false });

    expect(created.organizerId).toBe(club.organizer.id);
    expect(created.createdByUserId).toBe(owner.id);
    await trips.update(created.id, { description: "Updated" }, { ...actor(owner.id), name: owner.name });
    const cancelled = await trips.transition(created.id, "cancelled", { ...actor(owner.id), name: owner.name });

    const events = await dataSource.getRepository(AuditEventEntity).find({
      where: { tripId: created.id },
      order: { createdAt: "ASC" },
    });
    expect(events.map((event) => event.action)).toEqual([
      "trip.created",
      "trip.updated",
      "trip.cancelled",
    ]);
    expect(events.every((event) =>
      event.actorUserId === owner.id && event.organizerId === club.organizer.id,
    )).toBe(true);
    const updates = await dataSource.getRepository(TripUpdateEntity).findBy({ tripId: created.id });
    expect(updates[0]?.body).toBe("Trip actor отменил поездку от имени Audit club.");
    expect(cancelled.status).toBe("cancelled");
  });
});
