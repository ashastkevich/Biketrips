import { randomUUID } from "node:crypto";

import { ForbiddenException } from "@nestjs/common";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { DataSource, type DataSourceOptions } from "typeorm";

import { appDataSource } from "../../infrastructure/database/data-source.js";
import { AuditEventEntity } from "../../infrastructure/database/entities/audit-event.entity.js";
import { CityEntity } from "../../infrastructure/database/entities/city.entity.js";
import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { OrganizerAliasEntity } from "../../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerClaimRequestEntity } from "../../infrastructure/database/entities/organizer-claim-request.entity.js";
import { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { issueSensitiveActionToken } from "../auth/sensitive-action.js";
import { isTripImportEnabled } from "../trip-imports/import-schedule.js";
import { ClubsService } from "./clubs.service.js";
import { OrganizerClaimsService } from "./organizer-claims.service.js";
import type { TelegramChatVerification, TelegramClaimGateway } from "./telegram-claim.gateway.js";

const adminUrlValue = process.env.TEST_DATABASE_ADMIN_URL;
const describeDatabase = describe.skipIf(!adminUrlValue);
let adminClient: pg.Client;
let dataSource: DataSource;
let gateway: { verifyChatAdministrator: (handle: string, userId: string) => Promise<TelegramChatVerification> };
let service: OrganizerClaimsService;
let databaseName = "";
let sequence = 0;

function actor(id: string, role: "user" | "admin" = "user") {
  return { id, role };
}

async function createUser(name: string, telegramId?: string, username?: string): Promise<UserEntity> {
  const user = await dataSource.getRepository(UserEntity).save(dataSource.getRepository(UserEntity).create({
    name,
    role: "user",
  }));
  if (telegramId) {
    await dataSource.getRepository(TelegramAccountEntity).save(dataSource.getRepository(TelegramAccountEntity).create({
      telegramId,
      userId: user.id,
      username: username ?? null,
    }));
  }
  return user;
}

async function createOrganizer(kind: "person" | "club", username: string | null = null): Promise<OrganizerEntity> {
  const placeholder = await createUser(`Placeholder ${++sequence}`);
  return dataSource.getRepository(OrganizerEntity).save(dataSource.getRepository(OrganizerEntity).create({
    displayName: `Organizer ${sequence}`,
    kind,
    userId: placeholder.id,
    telegramUsername: username,
    isClaimed: false,
    isVerified: false,
  }));
}

async function addSource(organizerId: string, handle: string): Promise<ImportSourceEntity> {
  const city = await dataSource.getRepository(CityEntity).save(dataSource.getRepository(CityEntity).create({
    name: `City ${++sequence}`,
    slug: `city-${sequence}-${randomUUID()}`,
  }));
  return dataSource.getRepository(ImportSourceEntity).save(dataSource.getRepository(ImportSourceEntity).create({
    organizerId,
    handle,
    title: `Source ${sequence}`,
    cityId: city.id,
    kind: "telegram_channel",
    enabled: true,
  }));
}

function successfulChat(handle: string, userId: string): TelegramChatVerification {
  return {
    chatId: `-100${[...handle].reduce((sum, character) => sum + character.charCodeAt(0), 0)}`,
    handle,
    chatType: "channel",
    requesterUserId: userId,
    requesterStatus: "creator",
  };
}

describeDatabase("OrganizerClaimsService PostgreSQL integration", () => {
  beforeAll(async () => {
    const adminUrl = new URL(adminUrlValue!);
    if (!new Set(["localhost", "127.0.0.1", "::1"]).has(adminUrl.hostname)) {
      throw new Error("Claim integration tests require a local database");
    }
    databaseName = `biketrips_claims_${randomUUID().replaceAll("-", "")}`;
    adminClient = new pg.Client({ connectionString: adminUrlValue });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    const testUrl = new URL(adminUrlValue!);
    testUrl.pathname = `/${databaseName}`;
    dataSource = new DataSource({ ...appDataSource.options, url: testUrl.toString() } as DataSourceOptions);
    await dataSource.initialize();
    await dataSource.runMigrations();
    gateway = { verifyChatAdministrator: async (handle, userId) => successfulChat(handle, userId) };
    service = new OrganizerClaimsService(dataSource, gateway as TelegramClaimGateway);
  }, 60_000);

  beforeEach(() => {
    gateway.verifyChatAdministrator = async (handle, userId) => successfulChat(handle, userId);
  });

  afterAll(async () => {
    await dataSource?.destroy();
    await adminClient?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminClient?.end();
  });

  it("atomically claims an unambiguous person by stable Telegram ID", async () => {
    const user = await createUser("Person claimant", "100001", "person_one");
    const person = await createOrganizer("person", "person_one");
    const result = await service.verifyTelegram(person.id, actor(user.id));

    expect(result.outcome).toBe("approved");
    expect(result.request.status).toBe("approved");
    expect(await dataSource.getRepository(OrganizerMembershipEntity).findOneByOrFail({
      organizerId: person.id,
      userId: user.id,
    })).toMatchObject({ role: "owner", status: "active" });
    expect(await dataSource.getRepository(OrganizerExternalIdentityEntity).findOneByOrFail({
      organizerId: person.id,
      provider: "telegram_user",
    })).toMatchObject({ externalId: "100001", isVerified: true });
    expect(await dataSource.getRepository(AuditEventEntity).count({ where: { organizerId: person.id } })).toBeGreaterThanOrEqual(3);
  });

  it("leaves ambiguous and unmatched person claims pending without access", async () => {
    const unmatchedUser = await createUser("Unmatched", "100002", "someone_new");
    const unmatched = await createOrganizer("person", "another_name");
    const result = await service.verifyTelegram(unmatched.id, actor(unmatchedUser.id));
    expect(result.outcome).toBe("pending");
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({ where: { organizerId: unmatched.id } })).toBe(0);

    const ambiguousUser = await createUser("Ambiguous", "100003", "shared_name");
    const selected = await createOrganizer("person", "shared_name");
    const other = await createOrganizer("person");
    await dataSource.getRepository(OrganizerExternalIdentityEntity).save(dataSource.getRepository(OrganizerExternalIdentityEntity).create({
      organizerId: other.id,
      provider: "telegram_user",
      externalId: "100003",
      isVerified: false,
    }));
    expect((await service.verifyTelegram(selected.id, actor(ambiguousUser.id))).outcome).toBe("pending");
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({ where: { organizerId: selected.id } })).toBe(0);
  });

  it("binds a public code to one club and email-only claimant, expires it and prevents replay", async () => {
    const club = await createOrganizer("club");
    const alice = actor((await createUser("Alice")).id);
    const bob = actor((await createUser("Bob")).id);
    const source = await addSource(club.id, "codeclub");
    await dataSource.manager.update(ImportSourceEntity, source.id, {
      attributionMode: "own_club", defaultOrganizerId: club.id, externalId: "-10012345",
    });
    let publicCode = "";
    const claims = new OrganizerClaimsService(dataSource, {
      checkPublicCode: async (handle: string, chatId: string, code: string) => {
        if (handle !== "codeclub" || chatId !== "-10012345" || code !== publicCode) throw new ForbiddenException();
        return "description";
      },
    } as unknown as TelegramClaimGateway);
    const first = (await claims.issueClubCode(club.id, alice)).challenge!;
    expect(first.code).toMatch(/^BT-[A-F0-9]{12}$/);
    expect((await claims.issueClubCode(club.id, alice)).challenge!.code).toBe(first.code);
    await dataSource.query("UPDATE club_claim_codes SET expires_at = now() WHERE club_id = $1", [club.id]);
    await expect(claims.verifyClubCode(club.id, alice)).rejects.toMatchObject({ status: 409 });
    publicCode = (await claims.issueClubCode(club.id, alice)).challenge!.code;
    expect(publicCode).not.toBe(first.code);
    await claims.issueClubCode(club.id, bob);
    await expect(claims.verifyClubCode(club.id, bob)).rejects.toMatchObject({ status: 403 });
    expect(await dataSource.manager.countBy(OrganizerClaimRequestEntity, { organizerId: club.id })).toBe(0);
    const result = await claims.verifyClubCode(club.id, alice);
    expect(result.request).toMatchObject({ status: "approved", method: "verification_code" });
    await expect(claims.verifyClubCode(club.id, alice)).rejects.toMatchObject({ status: 409 });
    expect((await claims.issueClubCode(club.id, bob)).challenge).toBeNull();
    expect(await dataSource.manager.findBy(OrganizerMembershipEntity, { organizerId: club.id }))
      .toMatchObject([{ role: "owner", userId: alice.id }]);
  });

  it("verifies a club creator, stable chat identity and audit without secrets", async () => {
    const user = await createUser("Club claimant", "100010", "club_owner");
    const club = await createOrganizer("club");
    const linked = await addSource(club.id, "clubten");
    await dataSource.manager.update(ImportSourceEntity, linked.id, {
      attributionMode: "own_club", defaultOrganizerId: club.id,
    });
    const result = await service.verifyTelegram(club.id, actor(user.id), "clubten");

    expect(result.outcome).toBe("approved");
    const expectedChatId = successfulChat("clubten", user.telegramAccounts?.[0]?.telegramId ?? "100010").chatId;
    expect(result.request.externalId).toBe(expectedChatId);
    expect(await dataSource.getRepository(OrganizerEntity).findOneByOrFail({ id: club.id }))
      .toMatchObject({ userId: user.id, isClaimed: true, isVerified: true });
    const identity = await dataSource.getRepository(OrganizerExternalIdentityEntity).findOneByOrFail({
      organizerId: club.id,
      provider: "telegram_channel",
    });
    expect(identity).toMatchObject({ externalId: expectedChatId, handle: "clubten", isVerified: true });
    expect(await dataSource.query("SELECT publication_mode FROM club_import_settings WHERE club_id = $1", [club.id]))
      .toEqual([{ publication_mode: "auto" }]);
    const clubs = new ClubsService(dataSource);
    const overview = await clubs.importOverview(club.id, actor(user.id));
    expect(overview.channels).toEqual([{
      handle: "clubten", verified: true, configurableSourceId: linked.id, publicationMode: "auto", revision: 1, lastRunAt: null, state: isTripImportEnabled() ? "waiting" : "scheduler_disabled",
    }]);
    expect((await dataSource.manager.findOneByOrFail(ImportSourceEntity, { id: linked.id })).enabled).toBe(true);
    await dataSource.manager.update(ImportSourceEntity, linked.id, { enabled: false });
    expect((await clubs.importOverview(club.id, actor(user.id))).channels[0]?.state).toBe("paused");
    await expect(clubs.importOverview(club.id, actor(randomUUID()))).rejects.toMatchObject({ status: 403 });
    const adminView = await service.listForAdmin("approved");
    expect(JSON.stringify(adminView.find((request) => request.id === result.request.id))).not.toContain("TELEGRAM_BOT_TOKEN");
  });

  it("never creates an owner when Telegram rejects administrator rights", async () => {
    const user = await createUser("Not admin", "100011");
    const club = await createOrganizer("club");
    await addSource(club.id, "clubeven");
    gateway.verifyChatAdministrator = async () => { throw new ForbiddenException("Not administrator"); };
    await expect(service.verifyTelegram(club.id, actor(user.id), "clubeven")).rejects.toMatchObject({ status: 403 });
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({ where: { organizerId: club.id } })).toBe(0);
    expect(await dataSource.getRepository(OrganizerClaimRequestEntity).findOneByOrFail({
      organizerId: club.id,
      requesterUserId: user.id,
    })).toMatchObject({ status: "pending" });
    expect(await dataSource.getRepository(OrganizerExternalIdentityEntity).count({ where: { organizerId: club.id } })).toBe(0);
  });

  it("rejects username reassignment to a different stable chat", async () => {
    const user = await createUser("Wrong chat", "100012");
    const club = await createOrganizer("club");
    const source = await addSource(club.id, "clubtwelve");
    source.externalId = "-100999999";
    await dataSource.getRepository(ImportSourceEntity).save(source);
    await expect(service.verifyTelegram(club.id, actor(user.id), "clubtwelve")).rejects.toMatchObject({ status: 409 });
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({ where: { organizerId: club.id } })).toBe(0);
  });

  it("creates only an access request for an already claimed club", async () => {
    const owner = await createUser("Existing owner", "100020");
    const claimant = await createUser("Access claimant", "100021");
    const club = await createOrganizer("club");
    await addSource(club.id, "clubaccess");
    await service.verifyTelegram(club.id, actor(owner.id), "clubaccess");
    const result = await service.verifyTelegram(club.id, actor(claimant.id), "clubaccess");
    expect(result.outcome).toBe("access_requested");
    expect(result.request.status).toBe("pending");
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({
      where: { organizerId: club.id, role: "owner", status: "active" },
    })).toBe(1);
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({
      where: { organizerId: club.id, userId: claimant.id },
    })).toBe(0);
    expect(await service.listAccessRequests(club.id, actor(owner.id))).toHaveLength(1);
    expect((await service.listForAdmin("pending")).map(item => item.id)).not.toContain(result.request.id);
    await expect(service.decideAccess(club.id, result.request.id, actor(claimant.id), true)).rejects.toMatchObject({ status: 403 });
    await service.decideAccess(club.id, result.request.id, actor(owner.id), true);
    expect(await dataSource.getRepository(OrganizerMembershipEntity).findOneByOrFail({
      organizerId: club.id, userId: claimant.id,
    })).toMatchObject({ role: "trip_organizer" });
  });

  it("allows only one owner during parallel club claims", async () => {
    const first = await createUser("Race first", "100030");
    const second = await createUser("Race second", "100031");
    const club = await createOrganizer("club");
    await addSource(club.id, "clubrace");
    const results = await Promise.allSettled([
      service.verifyTelegram(club.id, actor(first.id), "clubrace"),
      service.verifyTelegram(club.id, actor(second.id), "clubrace"),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected).toMatchObject({ reason: { status: 409 } });
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({
      where: { organizerId: club.id, role: "owner", status: "active" },
    })).toBe(1);
    expect(await dataSource.getRepository(OrganizerClaimRequestEntity).count({
      where: { organizerId: club.id, status: "approved" },
    })).toBe(1);
  });

  it("keeps a channel placeholder out of club ownership requests", async () => {
    const user = await createUser("Source applicant");
    const source = await addSource((await createOrganizer("club")).id, "placeholderclub");
    const placeholder = await createOrganizer("club");
    await dataSource.getRepository(ImportSourceEntity).update(source.id, { fallbackOrganizerId: placeholder.id });
    await expect(service.create(placeholder.id, actor(user.id), "Клуб")).rejects.toMatchObject({ status: 409 });
    expect(await dataSource.getRepository(OrganizerClaimRequestEntity).countBy({ organizerId: placeholder.id })).toBe(0);
  });

  it("supports cancellation, manual rejection and reauthenticated manual approval", async () => {
    const admin = await createUser("Platform admin");
    admin.role = "admin";
    await dataSource.getRepository(UserEntity).save(admin);
    const cancelledUser = await createUser("Cancel user");
    const cancelledClub = await createOrganizer("club");
    const cancelled = await service.create(cancelledClub.id, actor(cancelledUser.id), "Проверьте документы");
    await expect(service.cancel(cancelled.id, actor(admin.id))).rejects.toMatchObject({ status: 404 });
    expect((await service.cancel(cancelled.id, actor(cancelledUser.id))).status).toBe("cancelled");
    await expect(service.cancel(cancelled.id, actor(cancelledUser.id))).rejects.toMatchObject({ status: 409 });

    const rejectedUser = await createUser("Rejected user");
    const rejectedClub = await createOrganizer("club");
    const rejected = await service.create(rejectedClub.id, actor(rejectedUser.id));
    expect((await service.reject(rejected.id, actor(admin.id, "admin"), "Недостаточно доказательств")).status).toBe("rejected");
    await expect(service.approveManual(
      rejected.id,
      actor(admin.id, "admin"),
      "Позднее решение",
      issueSensitiveActionToken(admin.id).reauthToken,
    )).rejects.toMatchObject({ status: 409 });

    const approvedUser = await createUser("Approved user");
    const approvedClub = await createOrganizer("club");
    await addSource(approvedClub.id, "manualchannel");
    const approved = await service.create(approvedClub.id, actor(approvedUser.id));
    expect((await service.listMine(actor(approvedUser.id)))[0]?.id).toBe(approved.id);
    const result = await service.approveManual(
      approved.id,
      actor(admin.id, "admin"),
      "Права подтверждены модератором",
      issueSensitiveActionToken(admin.id).reauthToken,
    );
    expect(await dataSource.query("SELECT * FROM club_import_settings WHERE club_id = $1", [approvedClub.id])).toEqual([]);
    expect(result).toMatchObject({ status: "approved", decisionComment: "Права подтверждены модератором" });
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({
      where: { organizerId: approvedClub.id, userId: approvedUser.id, role: "owner", status: "active" },
    })).toBe(1);
  });

  it("updates a changed handle with alias history and preserves history when rights are lost", async () => {
    const user = await createUser("Reverify owner", "100040");
    const club = await createOrganizer("club");
    await addSource(club.id, "oldhandle");
    await service.verifyTelegram(club.id, actor(user.id), "oldhandle");
    gateway.verifyChatAdministrator = async (handle, userId) => successfulChat(handle, userId);
    // The gateway returns the current handle even though lookup uses the stable chat ID.
    gateway.verifyChatAdministrator = async (_handle, userId) => successfulChat("newhandle", userId);
    await service.reverifyTelegram(club.id, actor(user.id));
    const identity = await dataSource.getRepository(OrganizerExternalIdentityEntity).findOneByOrFail({
      organizerId: club.id,
      provider: "telegram_channel",
    });
    expect(identity.handle).toBe("newhandle");
    const aliases = await dataSource.getRepository(OrganizerAliasEntity).find({ where: { organizerId: club.id } });
    expect(aliases.find((alias) => alias.valueNormalized === "oldhandle")?.validTo).not.toBeNull();
    expect(aliases.find((alias) => alias.valueNormalized === "newhandle")?.validTo).toBeNull();

    gateway.verifyChatAdministrator = async () => { throw new ForbiddenException("Rights lost"); };
    await expect(service.reverifyTelegram(club.id, actor(user.id))).rejects.toMatchObject({ status: 409 });
    expect(await dataSource.getRepository(OrganizerExternalIdentityEntity).findOneByOrFail({ id: identity.id }))
      .toMatchObject({ isVerified: false, metadata: { needs_reverification: true } });
    expect(await dataSource.getRepository(OrganizerClaimRequestEntity).count({ where: { organizerId: club.id } })).toBeGreaterThan(0);
    expect(await dataSource.getRepository(OrganizerMembershipEntity).count({ where: { organizerId: club.id, status: "active" } })).toBe(1);

    gateway.verifyChatAdministrator = async (_handle, userId) => successfulChat("newhandle", userId);
    await service.reverifyTelegram(club.id, actor(user.id));
    expect(await dataSource.getRepository(OrganizerExternalIdentityEntity).findOneByOrFail({ id: identity.id }))
      .toMatchObject({ isVerified: true, metadata: { needs_reverification: false } });
    expect(await dataSource.getRepository(OrganizerEntity).findOneByOrFail({ id: club.id })).toMatchObject({ isVerified: true });
  });
});
