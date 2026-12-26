import { randomBytes } from "node:crypto";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import type {
  AdminOrganizerClaimRequest,
  ClaimStatus,
  OrganizerClaimRequest,
  OrganizerClaimVerification,
} from "@biketrips/domain";
import { DataSource, IsNull, JsonContains, Not, type EntityManager } from "typeorm";

import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { OrganizerAliasEntity } from "../../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerClaimRequestEntity } from "../../infrastructure/database/entities/organizer-claim-request.entity.js";
import { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import { AuditService } from "../audit/audit.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { consumeSensitiveActionToken } from "../auth/sensitive-action.js";
import { connectClubImports, transferClubImports } from "./club-import-transfer.js";
import { normalizeTelegramUsername } from "./imported-organizers.service.js";
import type { OrganizerAccessActor } from "./organizer-access.service.js";
import { TelegramClaimGateway, type TelegramChatVerification } from "./telegram-claim.gateway.js";

@Injectable()
export class OrganizerClaimsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly telegram: TelegramClaimGateway,
    @Optional() @Inject(NotificationsService) private readonly notifications?: NotificationsService,
  ) {}

  async create(id: string, actor: OrganizerAccessActor, comment?: string): Promise<OrganizerClaimRequest> {
    const request = await this.findOrCreatePending(id, actor, false, "manual", null, null, {
      ...(comment?.trim() ? { requestComment: comment.trim() } : {}),
    });
    await this.notifyAdmins(request);
    return this.serialize(request);
  }

  async requestAccess(id: string, actor: OrganizerAccessActor, comment?: string): Promise<OrganizerClaimRequest> {
    const organizer = await this.getClaimableOrganizer(id);
    if (organizer.kind !== "club") throw new BadRequestException("Запрос доступа предназначен для клуба");
    if (!(await this.hasOwner(id))) throw new ConflictException("Клуб ещё не подтверждён; используйте заявку на владение");
    const request = await this.findOrCreatePending(id, actor, true, "manual", null, null, {
      accessRequest: true,
      ...(comment?.trim() ? { requestComment: comment.trim() } : {}),
    });
    await this.notifyAdmins(request);
    return this.serialize(request);
  }

  async listAccessRequests(id: string, actor: OrganizerAccessActor) {
    return this.dataSource.transaction(async manager => {
      if ((await this.activeOwner(manager, id))?.userId !== actor.id) throw new ForbiddenException();
      const requests = await manager.find(OrganizerClaimRequestEntity, {
        where: { organizerId: id, status: "pending" },
        relations: { requester: true },
        order: { createdAt: "ASC" },
      });
      return requests.filter(row => row.evidence.accessRequest === true).map(row => ({
        id: row.id,
        name: row.requester.name,
        comment: typeof row.evidence.requestComment === "string" ? row.evidence.requestComment : "",
      }));
    });
  }

  async decideAccess(id: string, requestId: string, actor: OrganizerAccessActor, approve: boolean) {
    const result = await this.dataSource.transaction(async manager => {
      const club = await this.lockOrganizer(manager, id);
      if (club.kind !== "club" || club.archivedAt || (await this.activeOwner(manager, id))?.userId !== actor.id) {
        throw new ForbiddenException("Доступ выдаёт владелец активного клуба");
      }
      const request = await this.lockRequest(manager, requestId, { organizer: true });
      if (request.organizerId !== id || request.evidence.accessRequest !== true) throw new NotFoundException();
      if (request.status !== "pending") throw new ConflictException("Запрос уже обработан");
      if (approve) {
        const exists = await manager.exists(OrganizerMembershipEntity, {
          where: { organizerId: id, userId: request.requesterUserId, status: "active" },
        });
        if (exists) throw new ConflictException("Пользователь уже в команде");
        await manager.save(OrganizerMembershipEntity, {
          organizerId: id, userId: request.requesterUserId, status: "active",
          role: "trip_organizer", createdByUserId: actor.id,
        });
      }
      request.status = approve ? "approved" : "rejected";
      request.reviewedAt = new Date();
      request.reviewedByUserId = actor.id;
      request.decisionComment = approve ? "Вы получили роль организатора поездок" : "Владелец отклонил запрос";
      await manager.save(request);
      await this.audit(manager, actor.id, id, approve ? "access.approved" : "access.rejected", request.id, { role: "trip_organizer" });
      return this.serialize(request);
    });
    await this.notifyRequester(result, approve ? "claim_approved" : "claim_rejected");
    return result;
  }

  async listMine(actor: OrganizerAccessActor): Promise<OrganizerClaimRequest[]> {
    const requests = await this.dataSource.getRepository(OrganizerClaimRequestEntity).find({
      where: { requesterUserId: actor.id },
      relations: { organizer: true },
      order: { createdAt: "DESC" },
    });
    return requests.map((request) => this.serialize(request));
  }

  async cancel(id: string, actor: OrganizerAccessActor): Promise<OrganizerClaimRequest> {
    return this.dataSource.transaction(async (manager) => {
      const request = await this.lockRequest(manager, id, { organizer: true });
      if (request.requesterUserId !== actor.id) throw new NotFoundException("Заявка не найдена");
      if (request.status !== "pending") throw new ConflictException("Решение по заявке уже принято");
      request.status = "cancelled";
      await manager.save(OrganizerClaimRequestEntity, request);
      await this.audit(manager, actor.id, request.organizerId, "claim.cancelled", request.id, {});
      return this.serialize(request);
    });
  }

  private async claimChannel(manager: EntityManager, id: string) {
    // A user-supplied URL, a mention in an announcement or a recycled username cannot prove ownership.
    const rows: { handle: string; chatId: string; chatType: TelegramChatVerification["chatType"] }[] = await manager.query(`
      SELECT DISTINCT lower(handle) AS handle, external_id AS "chatId", chat_type AS "chatType" FROM (
        SELECT handle, external_id, COALESCE(metadata->>'chatType', 'channel') AS chat_type
        FROM organizer_external_identities
          WHERE organizer_id = $1 AND provider = 'telegram_channel'
        UNION ALL
        SELECT handle, external_id, 'channel' FROM import_sources
          WHERE default_organizer_id = $1 AND attribution_mode = 'own_club'
      ) channels WHERE handle IS NOT NULL AND external_id ~ '^-[0-9]+$'
      ORDER BY handle
    `, [id]);
    const channel = rows[0];
    if (rows.length !== 1 || !channel || !["channel", "supergroup"].includes(channel.chatType) || normalizeTelegramUsername(channel.handle) !== channel.handle) return null;
    const source = await manager.findOne(ImportSourceEntity, {
      where: { handle: channel.handle },
      ...(manager.queryRunner?.isTransactionActive ? { lock: { mode: "pessimistic_write" as const } } : {}),
    });
    if (source && ((source.externalId && source.externalId !== channel.chatId) ||
        (source.defaultOrganizerId && source.defaultOrganizerId !== id))) return null;
    return { ...channel, sourceId: source?.attributionMode === "own_club" && source.defaultOrganizerId === id ? source.id : null };
  }

  async issueClubCode(id: string, actor: OrganizerAccessActor) {
    const club = await this.getClaimableOrganizer(id);
    if (club.kind !== "club" || club.isClaimed || await this.hasOwner(id)) return { challenge: null };
    await this.assertActiveProfile(this.dataSource.manager, club);
    const channel = await this.claimChannel(this.dataSource.manager, id);
    if (!channel) return { challenge: null };
    await this.dataSource.query("DELETE FROM club_claim_codes WHERE expires_at <= now()");
    const [challenge]: { handle: string; code: string; expiresAt: Date }[] = await this.dataSource.query(`
      INSERT INTO club_claim_codes AS c (club_id, user_id, handle, chat_id, code, expires_at)
      VALUES ($1, $2, $3, $4, $5, now() + interval '30 minutes')
      ON CONFLICT (club_id, user_id) DO UPDATE SET
        handle = excluded.handle, chat_id = excluded.chat_id,
        code = CASE WHEN (c.handle,c.chat_id) = (excluded.handle,excluded.chat_id) THEN c.code ELSE excluded.code END,
        expires_at = CASE WHEN (c.handle,c.chat_id) = (excluded.handle,excluded.chat_id) THEN c.expires_at ELSE excluded.expires_at END
      RETURNING handle, code, expires_at AS "expiresAt"
    `, [id, actor.id, channel.handle, channel.chatId, "BT-" + randomBytes(6).toString("hex").toUpperCase()]);
    if (!challenge) throw new ConflictException("Не удалось выдать код. Обновите страницу.");
    return { challenge: { ...challenge, chatType: channel.chatType } };
  }

  async verifyClubCode(id: string, actor: OrganizerAccessActor) {
    const [proof] = await this.dataSource.query(`
      WITH checked AS (
        UPDATE club_claim_codes SET last_check_at = now()
        WHERE club_id = $1 AND user_id = $2 AND expires_at > now()
          AND (last_check_at IS NULL OR last_check_at < now() - interval '3 seconds')
        RETURNING *
      ) SELECT * FROM checked
    `, [id, actor.id]);
    if (!proof) throw new ConflictException("Подождите несколько секунд и проверьте актуальный код на странице.");
    const expected = await this.claimChannel(this.dataSource.manager, id);
    if (!expected || expected.handle !== proof.handle || expected.chatId !== proof.chat_id) {
      throw new ConflictException("Данные Telegram изменились. Обновите страницу.");
    }
    const placement = await this.telegram.checkPublicCode(proof.handle, proof.chat_id, proof.code, expected.chatType);
    const result = await this.dataSource.transaction(async manager => {
      const club = await this.lockOrganizer(manager, id);
      if (club.kind !== "club" || club.isClaimed || await this.activeOwner(manager, id)) {
        throw new ConflictException("У клуба уже есть владелец");
      }
      const channel = await this.claimChannel(manager, id);
      if (!channel || channel.chatType !== expected.chatType || channel.handle !== proof.handle || channel.chatId !== proof.chat_id) {
        throw new ConflictException("Данные Telegram изменились. Обновите страницу");
      }
      const [valid] = await manager.query(`
        SELECT 1 FROM club_claim_codes WHERE club_id=$1 AND user_id=$2 AND code=$3 AND expires_at > clock_timestamp()
        FOR UPDATE`, [id, actor.id, proof.code]);
      if (!valid) throw new ConflictException("Срок действия кода истёк. Обновите страницу.");
      const prior = await manager.findOne(OrganizerClaimRequestEntity, {
        where: { organizerId: id, requesterUserId: actor.id, status: "pending" },
        lock: { mode: "pessimistic_write" },
      });
      if (prior?.method === "manual" || prior?.evidence.accessRequest) throw new ConflictException("Заявка уже рассматривается");
      const request = prior ?? manager.create(OrganizerClaimRequestEntity, {
        organizerId: id, requesterUserId: actor.id, status: "pending",
      });
      request.method = "verification_code";
      request.provider = "telegram_channel";
      request.externalId = channel.chatId;
      request.evidence = { handle: channel.handle, chatType: channel.chatType, placement };
      await manager.save(OrganizerClaimRequestEntity, request);
      request.organizer = club;
      await this.audit(manager, actor.id, id, "claim.requested", request.id, { method: request.method });
      await this.approveAutomatic(manager, request, club, actor.id);
      await this.verifyClubIdentity(manager, club, channel, channel.sourceId, actor.id);
      await connectClubImports(manager, id, actor.id);
      await manager.query("DELETE FROM club_claim_codes WHERE club_id = $1", [id]);
      return this.serialize(request);
    }).catch(error => { throw this.translateConstraintConflict(error); });
    await this.syncClaimedClub(id);
    await this.notifyRequester(result, "claim_approved");
    return { outcome: "approved", request: result };
  }

  async verifyTelegram(
    id: string,
    actor: OrganizerAccessActor,
    expectedHandle?: string,
  ): Promise<OrganizerClaimVerification> {
    const organizer = await this.getClaimableOrganizer(id);
    const account = await this.dataSource.getRepository(TelegramAccountEntity).findOne({
      where: { userId: actor.id },
    });
    if (!account) throw new BadRequestException("Сначала подтвердите личный Telegram-аккаунт в профиле");
    const provider = organizer.kind === "person" ? "telegram_user" : "telegram_channel";
    const claimedAtStart = await this.hasOwner(id);
    const pending = await this.findOrCreatePending(
      id,
      actor,
      organizer.kind === "club",
      "telegram_chat_member",
      provider,
      null,
      {},
    );

    if (organizer.kind === "person") {
      if (await this.hasOwner(id)) throw new ConflictException("Личный профиль уже подтверждён");
      return this.verifyPerson(pending, account, actor);
    }
    if (organizer.kind !== "club") throw new BadRequestException("Этот тип профиля нельзя подтвердить через Telegram");
    const handle = normalizeTelegramUsername(expectedHandle);
    if (!handle) throw new BadRequestException("Укажите корректный username Telegram-канала");
    const [source, handleIdentity] = await Promise.all([
      this.dataSource.getRepository(ImportSourceEntity).findOne({ where: { organizerId: id, handle } }),
      this.dataSource.getRepository(OrganizerExternalIdentityEntity).findOne({
        where: { organizerId: id, provider: "telegram_channel", handle },
      }),
    ]);
    if (!source && !handleIdentity) {
      throw new BadRequestException("Этот канал не связан с выбранным клубом");
    }
    const verification = await this.telegram.verifyChatAdministrator(handle, account.telegramId);
    if (verification.handle !== handle) {
      throw new ForbiddenException("Telegram вернул другой канал; владение не подтверждено");
    }
    if (verification.chatType === "supergroup" && handleIdentity?.metadata.allowSupergroup !== true) {
      throw new BadRequestException("Для этого источника супергруппа не поддерживается");
    }
    if (source?.externalId && source.externalId !== verification.chatId || handleIdentity && handleIdentity.externalId !== verification.chatId) {
      throw new ConflictException("Username относится к другому Telegram-каналу; требуется ручная проверка");
    }

    const result = await this.dataSource.transaction(async (manager): Promise<OrganizerClaimVerification> => {
      const request = await this.lockRequest(manager, pending.id, { organizer: true });
      const lockedOrganizer = await this.lockOrganizer(manager, id);
      const owner = await this.activeOwner(manager, id);
      request.externalId = verification.chatId;
      request.provider = "telegram_channel";
      request.method = "telegram_chat_member";
      request.evidence = this.chatEvidence(verification, Boolean(owner));
      await manager.save(OrganizerClaimRequestEntity, request);
      if (owner) {
        if (!claimedAtStart) throw new ConflictException("Параллельная заявка уже подтвердила владельца клуба");
        await this.audit(manager, actor.id, id, "claim.requested", request.id, { accessRequest: true });
        return { request: this.serialize(request), outcome: "access_requested" };
      }
      await this.approveAutomatic(manager, request, lockedOrganizer, actor.id);
      await this.verifyClubIdentity(manager, lockedOrganizer, verification, source?.id ?? null, actor.id);
      await connectClubImports(manager, id, actor.id);
      return { request: this.serialize(request), outcome: "approved" };
    }).catch((error: unknown) => {
      throw this.translateConstraintConflict(error);
    });
    if (result.outcome === "approved") {
      await this.syncClaimedClub(id);
      await this.notifyRequester(result.request, "claim_approved");
    } else {
      await this.notifyAdmins(await this.dataSource.getRepository(OrganizerClaimRequestEntity).findOneOrFail({
        where: { id: result.request.id }, relations: { organizer: true },
      }));
    }
    return result;
  }

  private async verifyPerson(
    pending: OrganizerClaimRequestEntity,
    account: TelegramAccountEntity,
    actor: OrganizerAccessActor,
  ): Promise<OrganizerClaimVerification> {
    const identities = await this.dataSource.getRepository(OrganizerExternalIdentityEntity).find({
      where: { provider: "telegram_user", externalId: account.telegramId },
    });
    const candidateIds = new Set(identities.map((identity) => identity.organizerId));
    if (account.username) {
      const legacyMatches = await this.dataSource.getRepository(OrganizerEntity).find({
        where: { kind: "person", telegramUsername: account.username.toLowerCase(), isClaimed: false, archivedAt: IsNull() },
      });
      for (const match of legacyMatches) {
        const bound = await this.dataSource.getRepository(OrganizerExternalIdentityEntity).findOne({
          where: { organizerId: match.id, provider: "telegram_user" },
        });
        if (!bound || bound.externalId === account.telegramId) candidateIds.add(match.id);
      }
    }
    if (!candidateIds.has(pending.organizerId) || candidateIds.size !== 1) {
      const result = await this.dataSource.transaction(async (manager): Promise<OrganizerClaimVerification> => {
        const request = await this.lockRequest(manager, pending.id, { organizer: true });
        request.provider = "telegram_user";
        request.externalId = account.telegramId;
        request.evidence = {
          reason: candidateIds.size > 1 ? "ambiguous_telegram_identity" : "no_unambiguous_stable_identity_match",
          telegramUserId: account.telegramId,
        };
        await manager.save(OrganizerClaimRequestEntity, request);
        await this.audit(manager, actor.id, request.organizerId, "claim.requested", request.id, {
          requiresManualReview: true,
        });
        return { request: this.serialize(request), outcome: "pending" };
      });
      await this.notifyAdmins(await this.dataSource.getRepository(OrganizerClaimRequestEntity).findOneOrFail({ where: { id: result.request.id }, relations: { organizer: true } }));
      return result;
    }

    const result = await this.dataSource.transaction(async (manager): Promise<OrganizerClaimVerification> => {
      const request = await this.lockRequest(manager, pending.id, { organizer: true });
      const organizer = await this.lockOrganizer(manager, request.organizerId);
      if (organizer.kind !== "person") throw new ConflictException("Тип профиля изменился");
      await this.approveAutomatic(manager, request, organizer, actor.id);
      await this.verifyPersonIdentity(manager, organizer, account);
      return { request: this.serialize(request), outcome: "approved" };
    }).catch((error: unknown) => {
      throw this.translateConstraintConflict(error);
    });
    await this.notifyRequester(result.request, "claim_approved");
    return result;
  }

  async listForAdmin(status?: ClaimStatus): Promise<AdminOrganizerClaimRequest[]> {
    const requests = await this.dataSource.getRepository(OrganizerClaimRequestEntity).find({
      where: { ...(status ? { status } : {}), evidence: Not(JsonContains({ accessRequest: true })) },
      relations: { organizer: true, requester: true },
      order: { createdAt: "ASC" },
      take: 200,
    });
    return requests.map((request) => this.serializeAdmin(request));
  }

  async approveManual(
    id: string,
    actor: OrganizerAccessActor,
    comment: string,
    reauthToken: string,
  ): Promise<OrganizerClaimRequest> {
    if (!comment.trim()) throw new BadRequestException("Укажите основание решения");
    const result = await this.dataSource.transaction(async (manager) => {
      await consumeSensitiveActionToken(manager, reauthToken, actor.id);
      const request = await this.lockRequest(manager, id, { organizer: true });
      if (request.evidence.accessRequest === true) throw new ConflictException("Запрос рассматривает владелец клуба");
      if (request.status !== "pending") throw new ConflictException("Состояние заявки уже изменилось");
      const organizer = await this.lockOrganizer(manager, request.organizerId);
      await this.approveAutomatic(manager, request, organizer, request.requesterUserId);
      if (organizer.kind === "club") await connectClubImports(manager, organizer.id, request.requesterUserId);
      request.method = "manual";
      request.reviewedByUserId = actor.id;
      request.decisionComment = comment.trim();
      await manager.save(OrganizerClaimRequestEntity, request);
      await this.audit(manager, actor.id, organizer.id, "claim.manual_reviewed", request.id, { decision: "approved" });
      return this.serialize(request);
    }).catch((error: unknown) => {
      throw this.translateConstraintConflict(error);
    });
    if (result.organizer.kind === "club") await this.syncClaimedClub(result.organizer.id);
    await this.notifyRequester(result, "claim_approved");
    return result;
  }

  private async syncClaimedClub(clubId: string) {
    // The verified link is durable. A transient failure here is retried by the next import cycle.
    try {
      await this.dataSource.transaction(manager => transferClubImports(manager, { clubId }));
    } catch {
      console.warn("[BikeTrips] Club trip transfer deferred", clubId);
    }
  }

  async reject(id: string, actor: OrganizerAccessActor, comment: string): Promise<OrganizerClaimRequest> {
    if (!comment.trim()) throw new BadRequestException("Укажите причину отклонения");
    const result = await this.dataSource.transaction(async (manager) => {
      const request = await this.lockRequest(manager, id, { organizer: true });
      if (request.evidence.accessRequest === true) throw new ConflictException("Запрос рассматривает владелец клуба");
      if (request.status !== "pending") throw new ConflictException("Состояние заявки уже изменилось");
      request.status = "rejected";
      request.reviewedAt = new Date();
      request.reviewedByUserId = actor.id;
      request.decisionComment = comment.trim();
      await manager.save(OrganizerClaimRequestEntity, request);
      await this.audit(manager, actor.id, request.organizerId, "claim.rejected", request.id, {});
      return this.serialize(request);
    });
    await this.notifyRequester(result, "claim_rejected");
    return result;
  }

  async reverifyTelegram(id: string, actor: OrganizerAccessActor): Promise<OrganizerClaimRequest> {
    const [organizer, account, membership] = await Promise.all([
      this.getClaimableOrganizer(id),
      this.dataSource.getRepository(TelegramAccountEntity).findOne({ where: { userId: actor.id } }),
      this.dataSource.getRepository(OrganizerMembershipEntity).findOne({
        where: { organizerId: id, userId: actor.id, role: "owner", status: "active" },
      }),
    ]);
    if (organizer.kind !== "club" || !membership) throw new ForbiddenException("Повторять проверку может владелец клуба");
    const identity = await this.dataSource.getRepository(OrganizerExternalIdentityEntity).findOne({
      where: { organizerId: id, provider: "telegram_channel" },
    });
    if (!identity || !account) throw new BadRequestException("Связанный Telegram-канал не найден");
    try {
      const verification = await this.telegram.verifyChatAdministrator(identity.externalId, account.telegramId);
      return await this.dataSource.transaction(async (manager) => {
        const lockedIdentity = await manager.findOne(OrganizerExternalIdentityEntity, {
          where: { id: identity.id },
          lock: { mode: "pessimistic_write" },
        });
        if (!lockedIdentity || lockedIdentity.organizerId !== id) throw new ConflictException("Канал клуба изменился");
        lockedIdentity.isVerified = true;
        lockedIdentity.verifiedAt = new Date();
        lockedIdentity.metadata = { ...lockedIdentity.metadata, needs_reverification: false };
        await manager.save(OrganizerExternalIdentityEntity, lockedIdentity);
        await this.refreshClubHandle(manager, lockedIdentity, verification.handle);
        await manager.update(OrganizerEntity, { id }, { isVerified: true, verifiedAt: lockedIdentity.verifiedAt });
        await connectClubImports(manager, id, actor.id);
        await this.audit(manager, actor.id, id, "external_identity.verified", lockedIdentity.id, {
          provider: "telegram_channel",
        });
        return this.serialize(await this.latestApprovedRequest(manager, id));
      });
    } catch (error) {
      if (!(error instanceof ForbiddenException)) throw error;
      await this.dataSource.transaction(async (manager) => {
        identity.isVerified = false;
        identity.metadata = { ...identity.metadata, needs_reverification: true };
        await manager.save(OrganizerExternalIdentityEntity, identity);
        await manager.update(OrganizerEntity, { id }, { isVerified: false });
        await this.audit(manager, actor.id, id, "external_identity.needs_reverification", identity.id, {});
      });
      throw new ConflictException("Связь с Telegram-каналом не подтверждена; история клуба и поездки сохранены");
    }
  }

  private async findOrCreatePending(
    organizerId: string,
    actor: OrganizerAccessActor,
    allowClaimed: boolean,
    method: OrganizerClaimRequestEntity["method"],
    provider: string | null,
    externalId: string | null,
    evidence: Record<string, unknown>,
  ): Promise<OrganizerClaimRequestEntity> {
    return this.dataSource.transaction(async (manager) => {
      const organizer = await this.lockOrganizer(manager, organizerId);
      await this.assertActiveProfile(manager, organizer);
      if (evidence.accessRequest && await manager.exists(OrganizerMembershipEntity, {
        where: { organizerId, userId: actor.id, status: "active" },
      })) throw new ConflictException("Вы уже в команде клуба");
      if (!allowClaimed && await this.activeOwner(manager, organizerId)) {
        throw new ConflictException("Профиль уже подтверждён; отправьте запрос на доступ");
      }
      const existing = await manager.findOne(OrganizerClaimRequestEntity, {
        where: { organizerId, requesterUserId: actor.id, status: "pending" },
        relations: { organizer: true },
        lock: { mode: "pessimistic_write" },
      });
      if (existing) return existing;
      const request = await manager.save(OrganizerClaimRequestEntity, manager.create(OrganizerClaimRequestEntity, {
        organizerId,
        requesterUserId: actor.id,
        method,
        status: "pending",
        provider,
        externalId,
        evidence,
      }));
      await this.audit(manager, actor.id, organizerId, "claim.requested", request.id, { method });
      request.organizer = organizer;
      return request;
    });
  }

  private async assertActiveProfile(manager: EntityManager, organizer: OrganizerEntity) {
    if (organizer.archivedAt || organizer.mergedIntoOrganizerId) throw new ConflictException("Профиль больше не активен");
    if (organizer.kind === "club" && await manager.exists(ImportSourceEntity, { where: { fallbackOrganizerId: organizer.id } })) {
      throw new ConflictException("Для подтверждения клуба сначала уточните организатора поездки");
    }
  }

  private async approveAutomatic(
    manager: EntityManager,
    request: OrganizerClaimRequestEntity,
    organizer: OrganizerEntity,
    userId: string,
  ): Promise<void> {
    if (request.status !== "pending") throw new ConflictException("Состояние заявки уже изменилось");
    await this.assertActiveProfile(manager, organizer);
    if (await this.activeOwner(manager, organizer.id)) throw new ConflictException("У профиля уже есть владелец");
    if (organizer.kind === "person") {
      const ownProfile = await manager.getRepository(OrganizerMembershipEntity).createQueryBuilder("membership")
        .innerJoin(OrganizerEntity, "other", "other.id = membership.organizerId")
        .where("membership.userId = :userId AND membership.role = 'owner' AND membership.status = 'active'", { userId })
        .andWhere("other.kind = 'person' AND other.id <> :organizerId", { organizerId: organizer.id })
        .getOne();
      if (ownProfile) throw new ConflictException("У пользователя уже есть личный профиль; требуется объединение дублей");
    }
    const now = new Date();
    await manager.save(OrganizerMembershipEntity, manager.create(OrganizerMembershipEntity, {
      organizerId: organizer.id,
      userId,
      role: "owner",
      status: "active",
      createdByUserId: userId,
    }));
    organizer.isClaimed = true;
    organizer.claimedAt = organizer.claimedAt ?? now;
    organizer.userId = userId;
    await manager.save(OrganizerEntity, organizer);
    request.status = "approved";
    request.reviewedAt = now;
    request.reviewedByUserId = null;
    await manager.save(OrganizerClaimRequestEntity, request);
    await this.audit(manager, userId, organizer.id, "claim.approved", request.id, { method: request.method });
  }

  private async verifyPersonIdentity(
    manager: EntityManager,
    organizer: OrganizerEntity,
    account: TelegramAccountEntity,
  ): Promise<void> {
    let identity = await manager.findOne(OrganizerExternalIdentityEntity, {
      where: { provider: "telegram_user", externalId: account.telegramId },
      lock: { mode: "pessimistic_write" },
    });
    if (identity && identity.organizerId !== organizer.id) throw new ConflictException("Telegram уже связан с другим профилем");
    if (!identity) identity = manager.create(OrganizerExternalIdentityEntity, {
      organizerId: organizer.id,
      provider: "telegram_user",
      externalId: account.telegramId,
    });
    identity.handle = account.username?.toLowerCase() ?? null;
    identity.isVerified = true;
    identity.verifiedAt = new Date();
    identity.metadata = { source: "telegram_deep_link", needs_reverification: false };
    await manager.save(OrganizerExternalIdentityEntity, identity);
    await this.audit(manager, account.userId, organizer.id, "external_identity.verified", identity.id, {
      provider: "telegram_user",
    });
  }

  private async verifyClubIdentity(
    manager: EntityManager,
    organizer: OrganizerEntity,
    verification: Pick<TelegramChatVerification, "chatId" | "chatType" | "handle"> & { requesterUserId?: string },
    sourceId: string | null,
    actorUserId: string,
  ): Promise<void> {
    let identity = await manager.findOne(OrganizerExternalIdentityEntity, {
      where: { provider: "telegram_channel", externalId: verification.chatId },
      lock: { mode: "pessimistic_write" },
    });
    if (identity && identity.organizerId !== organizer.id) throw new ConflictException("Канал уже связан с другим клубом");
    if (!identity) identity = manager.create(OrganizerExternalIdentityEntity, {
      organizerId: organizer.id,
      provider: "telegram_channel",
      externalId: verification.chatId,
    });
    identity.isVerified = true;
    identity.verifiedAt = new Date();
    identity.normalizedUrl = `https://t.me/${verification.handle}`;
    identity.metadata = {
      chatType: verification.chatType,
      requesterTelegramUserId: verification.requesterUserId,
      needs_reverification: false,
      ...(sourceId ? { sourceId } : {}),
    };
    await manager.save(OrganizerExternalIdentityEntity, identity);
    await this.refreshClubHandle(manager, identity, verification.handle, sourceId);
    organizer.isVerified = true;
    organizer.verifiedAt = identity.verifiedAt;
    await manager.save(OrganizerEntity, organizer);
    await this.audit(manager, actorUserId, organizer.id, "external_identity.verified", identity.id, {
      provider: "telegram_channel",
      chatId: verification.chatId,
    });
  }

  private async refreshClubHandle(
    manager: EntityManager,
    identity: OrganizerExternalIdentityEntity,
    nextHandle: string,
    sourceId: string | null = null,
  ): Promise<void> {
    const previousHandle = identity.handle?.toLowerCase() ?? null;
    const now = new Date();
    if (previousHandle && previousHandle !== nextHandle) {
      await manager.createQueryBuilder()
        .update(OrganizerAliasEntity)
        .set({ validTo: now })
        .where("organizer_id = :id AND kind = 'telegram_username' AND value_normalized = :handle AND valid_to IS NULL", {
          id: identity.organizerId,
          handle: previousHandle,
        })
        .execute();
    }
    identity.handle = nextHandle;
    await manager.save(OrganizerExternalIdentityEntity, identity);
    const aliasExists = await manager.findOne(OrganizerAliasEntity, {
      where: { organizerId: identity.organizerId, kind: "telegram_username", valueNormalized: nextHandle, validTo: IsNull() },
    });
    if (!aliasExists) {
      await manager.save(OrganizerAliasEntity, manager.create(OrganizerAliasEntity, {
        organizerId: identity.organizerId,
        kind: "telegram_username",
        valueNormalized: nextHandle,
        sourceId,
        validFrom: now,
        validTo: null,
      }));
    }
    const source = await manager.findOne(ImportSourceEntity, {
      where: sourceId ? { id: sourceId } : { organizerId: identity.organizerId, externalId: identity.externalId },
    });
    if (source && (!previousHandle || source.handle.toLowerCase() === previousHandle)) {
      source.handle = nextHandle;
      source.externalId = identity.externalId;
      await manager.save(ImportSourceEntity, source);
    }
  }

  private async getClaimableOrganizer(id: string): Promise<OrganizerEntity> {
    const organizer = await this.dataSource.getRepository(OrganizerEntity).findOne({ where: { id } });
    if (!organizer || organizer.kind === "channel") throw new NotFoundException("Профиль организатора не найден");
    return organizer;
  }

  private async lockOrganizer(manager: EntityManager, id: string): Promise<OrganizerEntity> {
    const organizer = await manager.findOne(OrganizerEntity, { where: { id }, lock: { mode: "pessimistic_write" } });
    if (!organizer || organizer.kind === "channel") throw new NotFoundException("Профиль организатора не найден");
    return organizer;
  }

  private async lockRequest(
    manager: EntityManager,
    id: string,
    relations: { organizer: true },
  ): Promise<OrganizerClaimRequestEntity> {
    void relations;
    const request = await manager.getRepository(OrganizerClaimRequestEntity).createQueryBuilder("request")
      .innerJoinAndSelect("request.organizer", "organizer")
      .setLock("pessimistic_write")
      .where("request.id = :id", { id })
      .getOne();
    if (!request) throw new NotFoundException("Заявка не найдена");
    return request;
  }

  private activeOwner(manager: EntityManager, organizerId: string): Promise<OrganizerMembershipEntity | null> {
    return manager.findOne(OrganizerMembershipEntity, {
      where: { organizerId, role: "owner", status: "active" },
      lock: { mode: "pessimistic_write" },
    });
  }

  private hasOwner(organizerId: string): Promise<boolean> {
    return this.dataSource.getRepository(OrganizerMembershipEntity).exists({
      where: { organizerId, role: "owner", status: "active" },
    });
  }

  private async latestApprovedRequest(manager: EntityManager, organizerId: string): Promise<OrganizerClaimRequestEntity> {
    const request = await manager.findOne(OrganizerClaimRequestEntity, {
      where: { organizerId, status: "approved", evidence: Not(JsonContains({ accessRequest: true })) },
      relations: { organizer: true },
      order: { reviewedAt: "DESC" },
    });
    if (!request) throw new NotFoundException("История подтверждения не найдена");
    return request;
  }

  private chatEvidence(verification: TelegramChatVerification, accessRequest: boolean) {
    return {
      telegramUserId: verification.requesterUserId,
      chatId: verification.chatId,
      handle: verification.handle,
      chatType: verification.chatType,
      ...(accessRequest ? { accessRequest: true } : {}),
    };
  }

  private serialize(request: OrganizerClaimRequestEntity): OrganizerClaimRequest {
    return {
      id: request.id,
      organizer: {
        id: request.organizer.id,
        slug: request.organizer.publicSlug ?? undefined,
        displayName: request.organizer.displayName,
        kind: request.organizer.kind === "person" ? "person" : "club",
      },
      method: request.method,
      status: request.status,
      provider: request.provider,
      externalId: request.externalId,
      createdAt: request.createdAt.toISOString(),
      updatedAt: request.updatedAt.toISOString(),
      reviewedAt: request.reviewedAt?.toISOString() ?? null,
      decisionComment: request.decisionComment,
    };
  }

  private serializeAdmin(request: OrganizerClaimRequestEntity): AdminOrganizerClaimRequest {
    return {
      ...this.serialize(request),
      requester: { id: request.requester.id, name: request.requester.name },
      evidence: request.evidence,
    };
  }

  private async notifyAdmins(request: OrganizerClaimRequestEntity): Promise<void> {
    if (!this.notifications) return;
    try {
      if (request.evidence.accessRequest === true) {
        const owner = await this.dataSource.getRepository(OrganizerMembershipEntity).findOneBy({
          organizerId: request.organizerId, role: "owner", status: "active",
        });
        if (owner) await this.notifications.enqueueOrganizerEvent({
          type: "claim_submitted", recipientUserIds: [owner.userId], critical: false,
          organizerId: request.organizerId, organizerName: request.organizer.displayName,
          role: "trip_organizer", deduplicationKey: `access:${request.id}`,
        });
        return;
      }
      await this.notifications.enqueueOrganizerEventForAdmins({
        type: "claim_submitted",
        critical: false,
        organizerId: request.organizerId,
        organizerName: request.organizer.displayName,
        deduplicationKey: `claim:${request.id}`,
      });
    } catch (error) {
      console.error(JSON.stringify({ level: "error", event: "notification.enqueue_failed", message: error instanceof Error ? error.message : String(error) }));
    }
  }

  private async notifyRequester(result: OrganizerClaimRequest, type: "claim_approved" | "claim_rejected" | "reverification_required"): Promise<void> {
    if (!this.notifications) return;
    try {
      const request = await this.dataSource.getRepository(OrganizerClaimRequestEntity).findOneByOrFail({ id: result.id });
      await this.notifications.enqueueOrganizerEvent({
        type,
        recipientUserIds: [request.requesterUserId],
        ...(request.evidence.accessRequest === true ? { role: "trip_organizer" } : {}),
        critical: true,
        organizerId: result.organizer.id,
        organizerName: result.organizer.displayName,
        deduplicationKey: `${type}:${result.id}`,
      });
    } catch (error) {
      console.error(JSON.stringify({ level: "error", event: "notification.enqueue_failed", message: error instanceof Error ? error.message : String(error) }));
    }
  }

  private async audit(
    manager: EntityManager,
    actorUserId: string,
    organizerId: string,
    action: string,
    targetId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    // actorUserId is the BikeTrips user everywhere except Telegram evidence, never a Telegram numeric ID.
    await AuditService.record(manager, { actorUserId, organizerId, action, targetType: "claim_request", targetId, metadata });
  }

  private translateConstraintConflict(error: unknown): unknown {
    if (typeof error === "object" && error !== null && "code" in error && error.code === "23505") {
      return new ConflictException("Профиль или Telegram identity уже подтверждены параллельной заявкой");
    }
    return error;
  }
}
