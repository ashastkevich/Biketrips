import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import pg from "pg";
import { DataSource, type DataSourceOptions } from "typeorm";

import { appDataSource } from "../../infrastructure/database/data-source.js";
import { OrganizerInvitationEntity } from "../../infrastructure/database/entities/organizer-invitation.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { issueSensitiveActionToken } from "../auth/sensitive-action.js";
import { ClubsService } from "./clubs.service.js";

const adminUrlValue = process.env.TEST_DATABASE_ADMIN_URL;
const describeDatabase = describe.skipIf(!adminUrlValue);
let adminClient: pg.Client;
let dataSource: DataSource;
let service: ClubsService;
let databaseName = "";

function actor(id: string) {
  return { id, role: "user" as const };
}

async function createUser(name: string, email?: string): Promise<UserEntity> {
  return dataSource.getRepository(UserEntity).save(dataSource.getRepository(UserEntity).create({
    name,
    email: email ?? null,
    emailVerifiedAt: email ? new Date() : null,
    role: "user",
  }));
}

describeDatabase("ClubsService PostgreSQL integration", () => {
  beforeAll(async () => {
    const adminUrl = new URL(adminUrlValue!);
    if (!new Set(["localhost", "127.0.0.1", "::1"]).has(adminUrl.hostname)) {
      throw new Error("Club integration tests require a local database");
    }
    databaseName = `biketrips_clubs_${randomUUID().replaceAll("-", "")}`;
    adminClient = new pg.Client({ connectionString: adminUrlValue });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    const testUrl = new URL(adminUrlValue!);
    testUrl.pathname = `/${databaseName}`;
    dataSource = new DataSource({
      ...appDataSource.options,
      url: testUrl.toString(),
    } as DataSourceOptions);
    await dataSource.initialize();
    await dataSource.runMigrations();
    service = new ClubsService(dataSource);
  }, 60_000);

  afterAll(async () => {
    await dataSource?.destroy();
    await adminClient?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminClient?.end();
  });

  it("creates one owner and safely accepts only the matching verified invitee", async () => {
    const owner = await createUser("Owner");
    const invited = await createUser("Invited", "Invited@Example.com");
    const outsider = await createUser("Outsider", "other@example.com");
    const context = await service.createClub(actor(owner.id), { displayName: "Test club" });
    expect(context.membershipRole).toBe("owner");
    expect(context.organizer.isVerified).toBe(false);

    const invitation = await service.createInvitation(context.organizer.id, actor(owner.id), {
      role: "admin",
      email: "invited@example.com",
    });
    expect(invitation.token).toHaveLength(43);
    expect(invitation).not.toHaveProperty("inviteeEmail");
    expect(await service.previewInvitation(invitation.token)).not.toHaveProperty("inviteeEmail");
    await expect(service.acceptInvitation(invitation.token, actor(outsider.id))).rejects.toMatchObject({ status: 403 });
    await expect(service.acceptInvitation(invitation.token, actor(invited.id))).resolves.toMatchObject({
      role: "admin",
      status: "accepted",
    });
    await expect(service.acceptInvitation(invitation.token, actor(invited.id))).resolves.toMatchObject({
      status: "accepted",
    });
    await expect(service.acceptInvitation(invitation.token, actor(outsider.id))).rejects.toMatchObject({ status: 410 });
    const stored = await dataSource.getRepository(OrganizerInvitationEntity).findOneByOrFail({ id: invitation.id });
    expect(stored.tokenHash).not.toBe(invitation.token);
    expect(stored.tokenHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("keeps concurrent acceptance idempotent without duplicate memberships", async () => {
    const owner = await createUser("Race owner");
    const invited = await createUser("Race invited");
    const club = await service.createClub(actor(owner.id), { displayName: "Race club" });
    const invitation = await service.createInvitation(club.organizer.id, actor(owner.id), {
      role: "trip_organizer",
      userId: invited.id,
    });

    const results = await Promise.allSettled([
      service.acceptInvitation(invitation.token, actor(invited.id)),
      service.acceptInvitation(invitation.token, actor(invited.id)),
    ]);
    expect(results.every((result) => result.status === "fulfilled")).toBe(true);
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({
      where: { organizerId: club.organizer.id, userId: invited.id, status: "active" },
    })).toBe(1);
  });

  it("atomically transfers ownership and rejects a parallel transfer", async () => {
    const owner = await createUser("First owner");
    const firstCandidate = await createUser("First candidate");
    const secondCandidate = await createUser("Second candidate");
    const club = await service.createClub(actor(owner.id), { displayName: "Ownership club" });
    const first = await service.requestOwnershipTransfer(club.organizer.id, actor(owner.id), {
      userId: firstCandidate.id,
      previousOwnerRole: "admin",
      reauthToken: issueSensitiveActionToken(owner.id).reauthToken,
    });
    const second = await service.requestOwnershipTransfer(club.organizer.id, actor(owner.id), {
      userId: secondCandidate.id,
      reauthToken: issueSensitiveActionToken(owner.id).reauthToken,
    });

    const results = await Promise.allSettled([
      service.acceptInvitation(first.token, actor(firstCandidate.id)),
      service.acceptInvitation(second.token, actor(secondCandidate.id)),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    const owners = await dataSource.getRepository(OrganizerMembershipEntity).find({
      where: { organizerId: club.organizer.id, role: "owner", status: "active" },
    });
    expect(owners).toHaveLength(1);
    expect([firstCandidate.id, secondCandidate.id]).toContain(owners[0]!.userId);
    const oldOwner = await dataSource.getRepository(OrganizerMembershipEntity).findOneByOrFail({
      organizerId: club.organizer.id,
      userId: owner.id,
    });
    if (owners[0]!.userId === firstCandidate.id) {
      expect(oldOwner).toMatchObject({ role: "admin", status: "active" });
    } else {
      expect(oldOwner).toMatchObject({ role: "owner", status: "revoked" });
    }
  });

  it("enforces invitation and revocation role boundaries", async () => {
    const owner = await createUser("Team owner");
    const admin = await createUser("Team admin");
    const organizer = await createUser("Trip organizer");
    const club = await service.createClub(actor(owner.id), { displayName: "Team club" });
    const adminInvite = await service.createInvitation(club.organizer.id, actor(owner.id), {
      role: "admin",
      userId: admin.id,
    });
    await service.acceptInvitation(adminInvite.token, actor(admin.id));
    await expect(service.createInvitation(club.organizer.id, actor(admin.id), {
      role: "admin",
      userId: organizer.id,
    })).rejects.toMatchObject({ status: 403 });
    const organizerInvite = await service.createInvitation(club.organizer.id, actor(admin.id), {
      role: "trip_organizer",
      userId: organizer.id,
    });
    await service.acceptInvitation(organizerInvite.token, actor(organizer.id));
    const members = await service.listMembers(club.organizer.id, actor(owner.id));
    const adminMembership = members.find((member) => member.user.id === admin.id)!;
    const ownerMembership = members.find((member) => member.user.id === owner.id)!;
    await expect(service.revokeMembership(club.organizer.id, adminMembership.id, actor(admin.id), false))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.revokeMembership(club.organizer.id, ownerMembership.id, actor(owner.id), false))
      .rejects.toMatchObject({ status: 403 });
    await expect(service.revokeMembership(club.organizer.id, adminMembership.id, actor(owner.id), false))
      .resolves.toMatchObject({ status: "revoked" });
    await expect(service.listMembers(club.organizer.id, actor(admin.id)))
      .rejects.toMatchObject({ status: 403 });
  });

  it("requires acceptance for promotion and permits only the owner to demote or cancel it", async () => {
    const owner = actor((await createUser("Owner")).id);
    const rider = actor((await createUser("Rider")).id);
    const id = (await service.createClub(owner, { displayName: "Team" })).organizer.id;
    const join = await service.createInvitation(id, owner, { role: "trip_organizer", userId: rider.id });
    await service.acceptInvitation(join.token, rider);
    const member = (await service.listMembers(id, owner)).find(item => item.user.id === rider.id)!;
    const offer = { role: "admin" as const, userId: rider.id };
    const cancelled = await service.createInvitation(id, owner, offer);
    expect(await service.pendingInvitations(id, owner)).toMatchObject([{ recipient: "Rider", role: "admin" }]);
    await service.revokeInvitation(cancelled.id, owner);
    await expect(service.acceptInvitation(cancelled.token, rider)).rejects.toMatchObject({ status: 410 });
    const upgrade = await service.createInvitation(id, owner, offer);
    await expect(service.listMembers(id, rider)).rejects.toMatchObject({ status: 403 });
    await service.acceptInvitation(upgrade.token, rider);
    expect(await service.pendingInvitations(id, rider)).toEqual([]);
    await expect(service.demoteAdmin(id, member.id, rider)).rejects.toMatchObject({ status: 403 });
    await service.demoteAdmin(id, member.id, owner);
    expect(await service.listMembers(id, owner)).toContainEqual(expect.objectContaining({ id: member.id, role: "trip_organizer" }));
  });

  it("stops invitations issued by a revoked member", async () => {
    const owner = await createUser("Revoke owner");
    const admin = await createUser("Revoke admin");
    const candidate = await createUser("Revoke candidate");
    const club = await service.createClub(actor(owner.id), { displayName: "Revoke club" });
    const adminInvite = await service.createInvitation(club.organizer.id, actor(owner.id), {
      role: "admin",
      userId: admin.id,
    });
    await service.acceptInvitation(adminInvite.token, actor(admin.id));
    const pending = await service.createInvitation(club.organizer.id, actor(admin.id), {
      role: "trip_organizer",
      userId: candidate.id,
    });
    const members = await service.listMembers(club.organizer.id, actor(owner.id));
    const adminMembership = members.find((member) => member.user.id === admin.id)!;
    await service.revokeMembership(club.organizer.id, adminMembership.id, actor(owner.id), false);

    await expect(service.acceptInvitation(pending.token, actor(candidate.id)))
      .rejects.toMatchObject({ status: 410 });

    // Even an invitation that stayed pending must not outlive the inviter's own access.
    await dataSource.getRepository(OrganizerInvitationEntity).update({ id: pending.id }, { status: "pending" });
    await expect(service.acceptInvitation(pending.token, actor(candidate.id)))
      .rejects.toMatchObject({ status: 410 });
    expect(await dataSource.getRepository(OrganizerMembershipEntity).findOne({
      where: { organizerId: club.organizer.id, userId: candidate.id, status: "active" },
    })).toBeNull();
  });

  it("burns a step-up confirmation once and keeps it usable after a failed action", async () => {
    const owner = await createUser("Reauth owner");
    const outsider = await createUser("Reauth outsider");
    const first = await service.createClub(actor(owner.id), { displayName: "Reauth first" });
    const second = await service.createClub(actor(owner.id), { displayName: "Reauth second" });
    const token = issueSensitiveActionToken(owner.id).reauthToken;

    // The action fails on permissions, so the confirmation must survive the rollback.
    await expect(service.archive(first.organizer.id, actor(outsider.id), token))
      .rejects.toMatchObject({ status: 403 });
    await service.archive(first.organizer.id, actor(owner.id), token);

    // One confirmation authorizes one action, not ten minutes of them.
    await expect(service.archive(second.organizer.id, actor(owner.id), token))
      .rejects.toMatchObject({ status: 403 });
    const archived = await service.archive(
      second.organizer.id, actor(owner.id), issueSensitiveActionToken(owner.id).reauthToken,
    );
    expect(archived.archivedAt).toBeTruthy();
  });

  it("pages the audit journal and keeps the admin view complete across pages", async () => {
    const owner = await createUser("Paging owner");
    const admin = await createUser("Paging admin");
    const club = await service.createClub(actor(owner.id), { displayName: "Paging club" });
    const adminInvite = await service.createInvitation(club.organizer.id, actor(owner.id), { role: "admin", userId: admin.id });
    await service.acceptInvitation(adminInvite.token, actor(admin.id));
    for (let index = 0; index < 5; index += 1) {
      await service.updateClub(club.organizer.id, actor(owner.id), { bio: `Версия ${index}` });
    }

    const firstPage = await service.listAudit(club.organizer.id, actor(owner.id), { limit: 2 });
    const secondPage = await service.listAudit(club.organizer.id, actor(owner.id), { limit: 2, offset: 2 });
    expect(firstPage).toHaveLength(2);
    expect(secondPage).toHaveLength(2);
    expect(firstPage.map((event) => event.id).filter((id) => secondPage.some((event) => event.id === id))).toEqual([]);

    // club.created is not operational: an admin must still get a full page of allowed events.
    const adminPage = await service.listAudit(club.organizer.id, actor(admin.id), { limit: 3 });
    expect(adminPage).toHaveLength(3);
    expect(adminPage.every((event) => event.action !== "club.created")).toBe(true);
    expect(await service.listAudit(club.organizer.id, actor(owner.id), { limit: 0 })).toHaveLength(1);
  });

  it("scopes the audit journal and removes sensitive legacy metadata", async () => {
    const owner = await createUser("Audit owner");
    const admin = await createUser("Audit admin");
    const organizer = await createUser("Audit organizer");
    const outsider = await createUser("Audit outsider");
    const club = await service.createClub(actor(owner.id), { displayName: "Audit club" });
    const adminInvite = await service.createInvitation(club.organizer.id, actor(owner.id), { role: "admin", userId: admin.id });
    await service.acceptInvitation(adminInvite.token, actor(admin.id));
    const organizerInvite = await service.createInvitation(club.organizer.id, actor(owner.id), { role: "trip_organizer", userId: organizer.id });
    await service.acceptInvitation(organizerInvite.token, actor(organizer.id));
    const ownerEvents = await service.listAudit(club.organizer.id, actor(owner.id));
    expect(ownerEvents.some((event) => event.action === "club.created")).toBe(true);
    expect(ownerEvents.every((event) => !("token" in event.metadata) && !("evidence" in event.metadata))).toBe(true);
    const adminEvents = await service.listAudit(club.organizer.id, actor(admin.id));
    expect(adminEvents.some((event) => event.action === "club.created")).toBe(false);
    expect(adminEvents.some((event) => event.action === "membership.invited")).toBe(true);
    await expect(service.listAudit(club.organizer.id, actor(organizer.id))).rejects.toMatchObject({ status: 403 });
    await expect(service.listAudit(club.organizer.id, actor(outsider.id))).rejects.toMatchObject({ status: 403 });
  });

  it("commits an accepted invitation when notification enqueueing fails", async () => {
    const owner = await createUser("Notification owner");
    const invited = await createUser("Notification invited");
    const notifications = { enqueueOrganizerEvent: vi.fn().mockRejectedValue(new Error("Queue unavailable")) };
    const serviceWithFailures = new ClubsService(dataSource, notifications as never);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const club = await serviceWithFailures.createClub(actor(owner.id), { displayName: "Notification club" });
      const invitation = await serviceWithFailures.createInvitation(club.organizer.id, actor(owner.id), {
        role: "trip_organizer", userId: invited.id,
      });
      await expect(serviceWithFailures.acceptInvitation(invitation.token, actor(invited.id)))
        .resolves.toMatchObject({ status: "accepted" });
      expect(await dataSource.getRepository(OrganizerMembershipEntity).findOneBy({
        organizerId: club.organizer.id, userId: invited.id, role: "trip_organizer", status: "active",
      })).not.toBeNull();
    } finally {
      consoleError.mockRestore();
    }
  });

  it("archives without deleting trips and blocks archived club trip management", async () => {
    const owner = await createUser("Archive owner");
    const club = await service.createClub(actor(owner.id), { displayName: "Archive club" });
    const result = await service.archive(
      club.organizer.id,
      actor(owner.id),
      issueSensitiveActionToken(owner.id).reauthToken,
    );
    expect(result.archivedAt).not.toBeNull();
    expect(await dataSource.getRepository(TripEntity).count({ where: { organizerId: club.organizer.id } })).toBe(0);
    await expect(service.updateClub(club.organizer.id, actor(owner.id), { displayName: "Changed" }))
      .rejects.toMatchObject({ status: 409 });
  });
});
