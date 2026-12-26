import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import {
  canInviteClubRole,
  canRevokeClubRole,
  getOrganizerCapabilities,
  isPastTrip,
  type ClubImportOverview,
  type ClubInvitationPreview,
  type SourceSyncMode,
  type OrganizerContext,
  type OrganizerMembershipRole,
} from "@biketrips/domain";
import { DataSource, In, MoreThan, type EntityManager } from "typeorm";

import { AuditEventEntity } from "../../infrastructure/database/entities/audit-event.entity.js";
import { OrganizerInvitationEntity } from "../../infrastructure/database/entities/organizer-invitation.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { AuditService } from "../audit/audit.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { consumeSensitiveActionToken } from "../auth/sensitive-action.js";
import type { OrganizerAccessActor } from "./organizer-access.service.js";
import type {
  CreateClubDto,
  CreateClubInvitationDto,
  OwnershipTransferDto,
  UpdateClubDto,
} from "./dto/club.dto.js";
import { isTripImportEnabled } from "../trip-imports/import-schedule.js";
import { clubActivitySummary } from "./club-activity.js";
import { createInvitationToken, hashInvitationToken } from "./invitation-token.js";

const invitationTtlMs = 7 * 24 * 60 * 60 * 1000;
const operationalAuditActions = new Set([
  "club.updated",
  "membership.invited",
  "membership.accepted",
  "membership.revoked",
  "trip.created",
  "trip.updated",
  "trip.cancelled",
  "trip.taken_over",
  "import.sync_mode",
  "import.auto_updated",
  "trip_leader.invited",
  "trip_leader.accepted",
  "trip_leader.updated",
  "trip_leader.revoked",
]);

type InvitationTarget = Pick<CreateClubInvitationDto, "userId" | "email" | "telegramUsername">;

@Injectable()
export class ClubsService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Optional() @Inject(NotificationsService) private readonly notifications?: NotificationsService,
  ) {}

  async listContexts(actor: OrganizerAccessActor): Promise<{ data: OrganizerContext[] }> {
    const organizers = this.dataSource.getRepository(OrganizerEntity);
    const memberships = this.dataSource.getRepository(OrganizerMembershipEntity);
    const [personal, clubMemberships] = await Promise.all([
      organizers.findOne({ where: { userId: actor.id, kind: "person" } }),
      memberships.find({
        where: { userId: actor.id, status: "active" },
        relations: { organizer: true },
        order: { createdAt: "ASC" },
      }),
    ]);

    const contexts = new Map<string, OrganizerContext>();
    if (personal) contexts.set(personal.id, this.toContext(personal, "owner"));
    for (const membership of clubMemberships) {
      // Legacy channel profiles are sources, not clubs; they stay out of the cabinet list.
      if (membership.organizer.kind !== "channel") {
        contexts.set(membership.organizerId, this.toContext(membership.organizer, membership.role));
      }
    }
    return { data: [...contexts.values()] };
  }

  async createClub(actor: OrganizerAccessActor, dto: CreateClubDto): Promise<OrganizerContext> {
    return this.dataSource.transaction(async (manager) => {
      const now = new Date();
      const club = await manager.save(OrganizerEntity, manager.create(OrganizerEntity, {
        displayName: dto.displayName.trim(),
        bio: this.normalizeBio(dto.bio),
        contactUrl: dto.contactUrl?.trim() || null,
        cityId: dto.cityId ?? null,
        kind: "club",
        isClaimed: true,
        claimedAt: now,
        isVerified: false,
        userId: actor.id,
      }));
      await manager.save(OrganizerMembershipEntity, manager.create(OrganizerMembershipEntity, {
        organizerId: club.id,
        userId: actor.id,
        role: "owner",
        status: "active",
        createdByUserId: actor.id,
      }));
      await this.audit(manager, actor.id, club.id, "club.created", "organizer", club.id);
      return this.toContext(club, "owner");
    });
  }

  async updateClub(id: string, actor: OrganizerAccessActor, dto: UpdateClubDto): Promise<OrganizerContext> {
    return this.dataSource.transaction(async (manager) => {
      const club = await this.lockClub(manager, id);
      const membership = await this.requireMembership(manager, id, actor, ["owner", "admin"]);
      this.assertClubActive(club);
      const changedFields: string[] = [];
      if (dto.displayName !== undefined) {
        club.displayName = dto.displayName.trim();
        changedFields.push("displayName");
      }
      if (dto.bio !== undefined) {
        club.bio = this.normalizeBio(dto.bio);
        changedFields.push("bio");
      }
      if (dto.cityId !== undefined) {
        club.cityId = dto.cityId;
        changedFields.push("cityId");
      }
      if (dto.contactUrl !== undefined) {
        club.contactUrl = dto.contactUrl?.trim() || null;
        changedFields.push("contactUrl");
      }
      if (dto.avatarUrl !== undefined) {
        club.avatarUrl = dto.avatarUrl?.trim() || null;
        changedFields.push("avatarUrl");
      }
      await manager.save(OrganizerEntity, club);
      await this.audit(manager, actor.id, id, "club.updated", "organizer", id, { changedFields });
      return this.toContext(club, membership.role);
    });
  }

  async importOverview(id: string, actor: OrganizerAccessActor): Promise<ClubImportOverview> {
    const manager = this.dataSource.manager;
    await this.requireMembership(manager, id, actor, ["owner", "admin"]);
    // Only show the club's own links. A mention in a post from an aggregator is not a connection.
    const channels = await manager.query(`
      WITH identities AS (
        SELECT handle, external_id, is_verified AND metadata->>'needs_reverification' IS DISTINCT FROM 'true' AS verified
        FROM organizer_external_identities WHERE organizer_id = $1 AND provider = 'telegram_channel' AND handle IS NOT NULL
      ), sources AS (
        SELECT * FROM import_sources WHERE organizer_id = $1
          OR (attribution_mode = 'own_club' AND default_organizer_id = $1)
      )
      SELECT coalesce(s.handle, i.handle) AS handle, ch.publication_mode AS "publicationMode", ch.revision,
        CASE WHEN ch.decision = 'eligible' AND ch.publication_mode IN ('auto', 'manual') THEN s.id END AS "configurableSourceId",
        coalesce(i.verified AND (s.id IS NULL OR i.external_id = s.external_id), false) AS verified,
        CASE WHEN s.id IS NULL THEN 'unlinked'
             WHEN NOT s.enabled THEN 'paused'
             WHEN NOT $2::boolean THEN 'scheduler_disabled'
             WHEN s.last_error IS NOT NULL THEN 'error'
             WHEN s.last_run_at IS NULL THEN 'waiting'
             ELSE 'running' END AS state,
        s.last_run_at AS "lastRunAt"
      FROM sources s FULL JOIN identities i ON lower(i.handle) = lower(s.handle)
      LEFT JOIN club_import_channels ch ON ch.source_id = s.id AND ch.club_id = $1
      ORDER BY 1
    `, [id, isTripImportEnabled()]);
    const trips = await manager.query(
      `SELECT trip_id AS "tripId", decision, a.can_transfer AS "canTransfer", a.can_auto_publish AS "canAutoPublish",
         a.review_reason AS "reviewReason", t.source_sync_mode AS mode, can_sync AS "canSync",
         EXISTS (SELECT FROM imported_posts p WHERE p.trip_id = t.id AND NOT p.secondary
           AND p.source_revision IS NOT NULL) AS "hasRevision"
       FROM club_import_assessment a JOIN trips t ON t.id = a.trip_id WHERE a.club_id = $1 ORDER BY trip_id`,
      [id],
    );
    return { channels, trips, activity: await clubActivitySummary(manager, id) };
  }

  async setChannelImport(id: string, sourceId: string, actor: OrganizerAccessActor, enabled: boolean, revision: number) {
    return this.dataSource.transaction(async manager => {
      await this.requireMembership(manager, id, actor, ["owner", "admin"]);
      const [updated] = await manager.query(`
        WITH changed AS (
          UPDATE club_import_settings cfg SET publication_mode = $4, updated_by = $5
          FROM club_import_channels ch
          WHERE cfg.club_id = $1 AND cfg.source_id = $2 AND cfg.revision = $3
            AND ch.club_id = cfg.club_id AND ch.source_id = cfg.source_id AND ch.decision = 'eligible'
            AND cfg.publication_mode IN ('auto', 'manual') AND cfg.publication_mode <> $4
          RETURNING cfg.revision
        ) SELECT revision, true AS changed FROM changed
          UNION ALL
          SELECT revision, false FROM club_import_channels WHERE club_id = $1 AND source_id = $2
            AND revision = $3 AND decision = 'eligible' AND publication_mode = $4
      `, [id, sourceId, revision, enabled ? "auto" : "manual", actor.id]);
      if (!updated) throw new ConflictException("Настройки канала изменились. Обновите страницу.");
      if (!updated.changed) return { enabled, revision };
      await AuditService.record(manager, {
        actorUserId: actor.id, organizerId: id, action: enabled ? "import.channel_enabled" : "import.channel_disabled",
        targetType: "import_source", targetId: sourceId,
      });
      return { enabled, revision: updated.revision };
    });
  }

  async setTripSyncMode(id: string, tripId: string, actor: OrganizerAccessActor, mode: SourceSyncMode, previous: SourceSyncMode) {
    return this.dataSource.transaction(async manager => {
      await this.requireMembership(manager, id, actor, ["owner", "admin"]);
      const club = await manager.findOneByOrFail(OrganizerEntity, { id });
      this.assertClubActive(club);
      const trip = await manager.findOne(TripEntity, {
        where: { id: tripId, organizerId: id, source: "telegram_import", managementMode: "organizer" },
        lock: { mode: "pessimistic_write" },
      });
      if (!trip) throw new NotFoundException("Поездка не передана клубу");
      if (isPastTrip(trip)) throw new BadRequestException("Поездка уже прошла");
      const [assessment] = await manager.query("SELECT can_sync FROM club_import_assessment WHERE trip_id = $1", [tripId]);
      if (!assessment || trip.sourceSyncMode !== previous) throw new ConflictException("Обновите список поездок");
      if (mode === "automatic" && !assessment.can_sync) {
        throw new ConflictException("Сначала проверьте канал и изменения исходного анонса");
      }
      trip.sourceSyncMode = mode;
      await manager.save(TripEntity, trip);
      await AuditService.record(manager, {
        action: "import.sync_mode", actorUserId: actor.id, organizerId: id, tripId,
        targetType: "trip", targetId: tripId, metadata: { sourceSyncMode: mode },
      });
      return { mode };
    });
  }

  async listTrips(id: string, actor: OrganizerAccessActor): Promise<TripEntity[]> {
    const membership = await this.dataSource.getRepository(OrganizerMembershipEntity).findOne({
      where: { organizerId: id, userId: actor.id, status: "active" },
    });
    if (!membership) throw new ForbiddenException("Нет доступа к поездкам клуба");
    if (membership.role === "owner" || membership.role === "admin") {
      return this.dataSource.getRepository(TripEntity).find({
        where: { organizerId: id },
        relations: { city: true, participants: true, organizer: true, importSource: true },
        order: { startAt: "DESC" },
      });
    }

    const leaders = await this.dataSource.getRepository(TripLeaderEntity)
      .createQueryBuilder("leader")
      .select("leader.tripId", "tripId")
      .innerJoin("leader.personOrganizer", "person")
      .innerJoin(OrganizerMembershipEntity, "personMembership",
        "personMembership.organizerId = person.id AND personMembership.userId = :userId AND personMembership.role = 'owner' AND personMembership.status = 'active'",
        { userId: actor.id })
      .where("leader.status = 'active' AND leader.canManage = true")
      .getRawMany<{ tripId: string }>();
    const leaderTripIds = leaders.map((row) => row.tripId);
    const where = leaderTripIds.length
      ? [{ organizerId: id, createdByUserId: actor.id }, { organizerId: id, id: In(leaderTripIds) }]
      : [{ organizerId: id, createdByUserId: actor.id }];
    return this.dataSource.getRepository(TripEntity).find({
      where,
      relations: { city: true, participants: true, organizer: true, importSource: true },
      order: { startAt: "DESC" },
    });
  }

  async listMembers(id: string, actor: OrganizerAccessActor) {
    await this.requireMembership(this.dataSource.manager, id, actor, ["owner", "admin"]);
    const memberships = await this.dataSource.getRepository(OrganizerMembershipEntity).find({
      where: { organizerId: id },
      relations: { user: { telegramAccounts: true } },
      order: { createdAt: "ASC" },
    });
    return memberships.map((membership) => ({
      id: membership.id,
      role: membership.role,
      status: membership.status,
      createdAt: membership.createdAt.toISOString(),
      revokedAt: membership.revokedAt?.toISOString() ?? null,
      user: {
        id: membership.user.id,
        name: membership.user.name,
        email: membership.user.email,
        telegramUsername: membership.user.telegramAccounts?.find((account) => account.username)?.username ?? null,
      },
    }));
  }

  async listAudit(id: string, actor: OrganizerAccessActor, options: { limit?: number; offset?: number } = {}) {
    const membership = await this.requireMembership(this.dataSource.manager, id, actor, ["owner", "admin"]);
    const integer = (value: number | undefined, fallback: number) =>
      Number.isFinite(value) ? Math.trunc(value as number) : fallback;
    const limit = Math.min(Math.max(integer(options.limit, 50), 1), 200);
    const offset = Math.max(integer(options.offset, 0), 0);
    // The role filter belongs in the query: filtering after `take` would silently shorten
    // a page for admins whenever non-operational events sit among the newest rows.
    const events = await this.dataSource.getRepository(AuditEventEntity).find({
      where: membership.role === "owner"
        ? { organizerId: id }
        : { organizerId: id, action: In([...operationalAuditActions]) },
      order: { createdAt: "DESC" },
      take: limit,
      skip: offset,
    });
    return events
      .map((event) => ({
        id: event.id,
        action: event.action,
        targetType: event.targetType,
        targetId: event.targetId,
        actorUserId: event.actorUserId,
        requestId: event.requestId,
        metadata: AuditService.sanitizeMetadata(event.metadata),
        createdAt: event.createdAt.toISOString(),
      }));
  }

  async pendingInvitations(organizerId: string, actor: OrganizerAccessActor) {
    const member = await this.requireMembership(this.dataSource.manager, organizerId, actor, ["owner", "admin"]);
    const rows = await this.dataSource.getRepository(OrganizerInvitationEntity).find({
      where: {
        organizerId, status: "pending", expiresAt: MoreThan(new Date()),
        kind: In(["club_membership", "ownership_transfer"]),
        ...(member.role === "owner" ? {} : { role: "trip_organizer" as const }),
      },
      relations: { invitee: true, organizer: true },
      order: { createdAt: "DESC" },
    });
    return rows.map(row => ({
      ...this.serializeInvitation(row, row.organizer),
      recipient: row.invitee?.name ?? row.inviteeEmail ?? `@${row.inviteeTelegramUsername}`,
    }));
  }

  async demoteAdmin(organizerId: string, membershipId: string, actor: OrganizerAccessActor) {
    return this.dataSource.transaction(async manager => {
      this.assertClubActive(await this.lockClub(manager, organizerId));
      await this.requireMembership(manager, organizerId, actor, ["owner"]);
      const member = await manager.findOne(OrganizerMembershipEntity, {
        where: { id: membershipId, organizerId, role: "admin", status: "active" },
        lock: { mode: "pessimistic_write" },
      });
      if (!member) throw new ConflictException("Роль администратора уже изменилась");
      member.role = "trip_organizer";
      await manager.save(member);
      await this.audit(manager, actor.id, organizerId, "membership.role_changed", "membership", member.id, { role: member.role });
      return { id: member.id, role: member.role };
    });
  }

  async createInvitation(
    organizerId: string,
    actor: OrganizerAccessActor,
    dto: CreateClubInvitationDto,
  ) {
    return this.createInvitationInternal(organizerId, actor, dto, "club_membership", null);
  }

  async requestOwnershipTransfer(organizerId: string, actor: OrganizerAccessActor, dto: OwnershipTransferDto) {
    return this.createInvitationInternal(
      organizerId,
      actor,
      dto,
      "ownership_transfer",
      dto.previousOwnerRole ?? null,
    );
  }

  private async createInvitationInternal(
    organizerId: string,
    actor: OrganizerAccessActor,
    dto: InvitationTarget & { role?: "admin" | "trip_organizer"; reauthToken?: string },
    kind: "club_membership" | "ownership_transfer",
    previousOwnerRole: "admin" | "trip_organizer" | null,
  ) {
    this.validateTarget(dto);
    const result = await this.dataSource.transaction(async (manager) => {
      if (kind === "ownership_transfer") {
        await consumeSensitiveActionToken(manager, dto.reauthToken ?? "", actor.id);
      }
      const club = await this.lockClub(manager, organizerId);
      this.assertClubActive(club);
      const role = kind === "ownership_transfer" ? "owner" : dto.role!;
      const actorMembership = await this.requireMembership(
        manager,
        organizerId,
        actor,
        kind === "ownership_transfer" ? ["owner"] : ["owner", "admin"],
      );
      if (!canInviteClubRole(actorMembership.role, role)) {
        throw new ForbiddenException("Недостаточно прав для приглашения на эту роль");
      }
      const invitee = await this.resolveInvitee(manager, dto);
      if (invitee) {
        const existing = await manager.findOne(OrganizerMembershipEntity, {
          where: { organizerId, userId: invitee.id, status: "active" },
        });
        if (existing && (existing.role === "owner" || (kind === "club_membership" && !(existing.role === "trip_organizer" && role === "admin" && dto.userId)))) {
          console.info(JSON.stringify({ level: "info", event: "organizer.duplicate_invitation", organizerId, actorUserId: actor.id, kind }));
          throw new ConflictException("Пользователь уже состоит в команде клуба");
        }
      }
      const { token, tokenHash } = createInvitationToken();
      const invitation = await manager.save(OrganizerInvitationEntity, manager.create(OrganizerInvitationEntity, {
        kind,
        organizerId,
        tripId: null,
        role,
        previousOwnerRole,
        inviteeUserId: invitee?.id ?? null,
        inviteeEmail: dto.email?.trim().toLowerCase() ?? null,
        inviteeTelegramUsername: this.normalizeTelegram(dto.telegramUsername),
        tokenHash,
        invitedByUserId: actor.id,
        status: "pending",
        expiresAt: new Date(Date.now() + invitationTtlMs),
      }));
      await this.audit(
        manager,
        actor.id,
        organizerId,
        kind === "ownership_transfer" ? "ownership.transfer_requested" : "membership.invited",
        "invitation",
        invitation.id,
        { role, target: this.targetKind(dto), previousOwnerRole },
      );
      return { ...this.serializeInvitation(invitation, club), token, inviteeUserId: invitee?.id ?? null };
    });
    if (result.inviteeUserId) await this.safelyNotify(() => this.notifications!.enqueueOrganizerEvent({
      type: kind === "ownership_transfer" ? "ownership_transfer_requested" : "membership_invited",
      recipientUserIds: [result.inviteeUserId!],
      critical: kind === "ownership_transfer",
      organizerId,
      organizerName: result.organizer.displayName,
      role: result.role,
      deduplicationKey: `invitation:${result.id}`,
    }));
    return { id: result.id, kind: result.kind, role: result.role, organizer: result.organizer, status: result.status, expiresAt: result.expiresAt, token: result.token };
  }

  async previewInvitation(token: string): Promise<ClubInvitationPreview> {
    const invitation = await this.dataSource.getRepository(OrganizerInvitationEntity).findOne({
      where: { tokenHash: hashInvitationToken(token) },
      relations: { organizer: true },
    });
    if (!invitation || invitation.kind === "trip_leader") throw new NotFoundException("Приглашение не найдено");
    return this.serializeInvitation(invitation, invitation.organizer);
  }

  async acceptInvitation(token: string, actor: OrganizerAccessActor) {
    let notice: { inviterId: string; organizerId: string; organizerName: string; invitationId: string; ownership: boolean } | null = null;
    const result = await this.dataSource.transaction(async (manager) => {
      const invitation = await manager.findOne(OrganizerInvitationEntity, {
        where: { tokenHash: hashInvitationToken(token) },
        lock: { mode: "pessimistic_write" },
      });
      if (!invitation || invitation.kind === "trip_leader") throw new NotFoundException("Приглашение не найдено");
      if (invitation.status === "accepted") {
        if (invitation.acceptedByUserId !== actor.id) throw new GoneException("Приглашение уже использовано");
        const club = await this.lockClub(manager, invitation.organizerId);
        return this.serializeInvitation(invitation, club);
      }
      this.assertInvitationPending(invitation);
      const club = await this.lockClub(manager, invitation.organizerId);
      this.assertClubActive(club);
      await this.assertInvitee(manager, invitation, actor.id);
      this.assertInvitationPending(invitation);

      if (invitation.kind === "ownership_transfer") {
        await this.acceptOwnershipTransfer(manager, invitation, club, actor.id);
      } else {
        // The inviter may have been revoked since the invitation was issued.
        const inviter = await manager.findOne(OrganizerMembershipEntity, {
          where: { organizerId: club.id, userId: invitation.invitedByUserId, status: "active" },
        });
        if (!inviter || !canInviteClubRole(inviter.role, invitation.role as "admin" | "trip_organizer")) {
          throw new GoneException("Пригласивший больше не управляет клубом");
        }
        const active = await manager.findOne(OrganizerMembershipEntity, {
          where: { organizerId: club.id, userId: actor.id, status: "active" },
          lock: { mode: "pessimistic_write" },
        });
        if (active) {
          if (active.role !== "trip_organizer" || invitation.role !== "admin" || invitation.inviteeUserId !== actor.id) {
            throw new ConflictException("У вас уже есть активная роль в этом клубе");
          }
          active.role = "admin";
          await manager.save(active);
          await this.audit(manager, actor.id, club.id, "membership.role_changed", "membership", active.id, { role: active.role });
        } else await manager.save(OrganizerMembershipEntity, manager.create(OrganizerMembershipEntity, {
          organizerId: club.id,
          userId: actor.id,
          role: invitation.role as OrganizerMembershipRole,
          status: "active",
          createdByUserId: invitation.invitedByUserId,
        }));
        await this.audit(manager, actor.id, club.id, "membership.accepted", "invitation", invitation.id, {
          role: invitation.role,
        });
      }
      invitation.status = "accepted";
      invitation.acceptedAt = new Date();
      invitation.acceptedByUserId = actor.id;
      await manager.save(OrganizerInvitationEntity, invitation);
      notice = {
        inviterId: invitation.invitedByUserId,
        organizerId: club.id,
        organizerName: club.displayName,
        invitationId: invitation.id,
        ownership: invitation.kind === "ownership_transfer",
      };
      return this.serializeInvitation(invitation, club);
    });
    if (notice) await this.safelyNotify(() => this.notifications!.enqueueOrganizerEvent({
      type: notice!.ownership ? "ownership_transferred" : "membership_accepted",
      recipientUserIds: [notice!.inviterId],
      critical: notice!.ownership,
      organizerId: notice!.organizerId,
      organizerName: notice!.organizerName,
      deduplicationKey: `accepted:${notice!.invitationId}`,
    }));
    return result;
  }

  private async acceptOwnershipTransfer(
    manager: EntityManager,
    invitation: OrganizerInvitationEntity,
    club: OrganizerEntity,
    newOwnerId: string,
  ): Promise<void> {
    const previousOwner = await manager.findOne(OrganizerMembershipEntity, {
      where: { organizerId: club.id, role: "owner", status: "active" },
      lock: { mode: "pessimistic_write" },
    });
    if (!previousOwner || previousOwner.userId !== invitation.invitedByUserId) {
      throw new ConflictException("Передача владения больше не актуальна");
    }
    if (previousOwner.userId === newOwnerId) throw new ConflictException("Пользователь уже владеет клубом");

    const newOwnerMembership = await manager.findOne(OrganizerMembershipEntity, {
      where: { organizerId: club.id, userId: newOwnerId, status: "active" },
      lock: { mode: "pessimistic_write" },
    });
    const now = new Date();
    if (invitation.previousOwnerRole) previousOwner.role = invitation.previousOwnerRole;
    previousOwner.status = invitation.previousOwnerRole ? "active" : "revoked";
    previousOwner.revokedAt = invitation.previousOwnerRole ? null : now;
    previousOwner.revokedByUserId = invitation.previousOwnerRole ? null : newOwnerId;
    await manager.save(OrganizerMembershipEntity, previousOwner);
    if (newOwnerMembership) {
      newOwnerMembership.role = "owner";
      await manager.save(OrganizerMembershipEntity, newOwnerMembership);
    } else {
      await manager.save(OrganizerMembershipEntity, manager.create(OrganizerMembershipEntity, {
        organizerId: club.id,
        userId: newOwnerId,
        role: "owner",
        status: "active",
        createdByUserId: previousOwner.userId,
      }));
    }
    await manager.createQueryBuilder()
      .update(OrganizerInvitationEntity)
      .set({ status: "revoked", revokedAt: now, revokedByUserId: newOwnerId })
      .where("organizer_id = :organizerId", { organizerId: club.id })
      .andWhere("kind = 'ownership_transfer' AND status = 'pending' AND id <> :id", { id: invitation.id })
      .execute();
    club.userId = newOwnerId;
    await manager.save(OrganizerEntity, club);
    await this.audit(manager, newOwnerId, club.id, "ownership.transferred", "invitation", invitation.id, {
      previousOwnerMembershipId: previousOwner.id,
      previousOwnerRole: invitation.previousOwnerRole,
    });
  }

  async revokeInvitation(id: string, actor: OrganizerAccessActor) {
    return this.dataSource.transaction(async (manager) => {
      const invitation = await manager.findOne(OrganizerInvitationEntity, {
        where: { id },
        lock: { mode: "pessimistic_write" },
      });
      if (!invitation || invitation.kind === "trip_leader") throw new NotFoundException("Приглашение не найдено");
      if (invitation.status !== "pending") throw new GoneException("Приглашение уже недействительно");
      const membership = await manager.findOne(OrganizerMembershipEntity, {
        where: { organizerId: invitation.organizerId, userId: actor.id, status: "active" },
      });
      const isOwner = membership?.role === "owner";
      const canRevoke = isOwner || (membership?.role === "admin" && invitation.role === "trip_organizer");
      if (!canRevoke) throw new ForbiddenException("Недостаточно прав для отзыва приглашения");
      invitation.status = "revoked";
      invitation.revokedAt = new Date();
      invitation.revokedByUserId = actor.id;
      await manager.save(OrganizerInvitationEntity, invitation);
      const club = await this.lockClub(manager, invitation.organizerId);
      await this.audit(manager, actor.id, club.id, "invitation.revoked", "invitation", invitation.id, { role: invitation.role });
      return this.serializeInvitation(invitation, club);
    });
  }

  async revokeMembership(
    organizerId: string,
    membershipId: string,
    actor: OrganizerAccessActor,
    revokeFutureLeaderships: boolean,
  ) {
    const result = await this.dataSource.transaction(async (manager) => {
      const club = await this.lockClub(manager, organizerId);
      this.assertClubActive(club);
      const actorMembership = await this.requireMembership(manager, organizerId, actor, ["owner", "admin"]);
      const target = await manager.findOne(OrganizerMembershipEntity, {
        where: { id: membershipId, organizerId, status: "active" },
        lock: { mode: "pessimistic_write" },
      });
      if (!target) throw new NotFoundException("Активное членство не найдено");
      if (!canRevokeClubRole(actorMembership.role, target.role)) {
        throw new ForbiddenException("Недостаточно прав для отзыва этой роли");
      }
      const futureLeaderships = await this.findFutureLeaderships(manager, organizerId, target.userId);
      const now = new Date();
      target.status = "revoked";
      target.revokedAt = now;
      target.revokedByUserId = actor.id;
      await manager.save(OrganizerMembershipEntity, target);
      if (revokeFutureLeaderships && futureLeaderships.length) {
        await manager.createQueryBuilder()
          .update(TripLeaderEntity)
          .set({ canManage: false })
          .whereInIds(futureLeaderships.map((leader) => leader.id))
          .execute();
      }
      // Withdraw pending offers to this member as well as offers they issued.
      const offers = await manager.find(OrganizerInvitationEntity, {
        where: [
          { organizerId, status: "pending", invitedByUserId: target.userId },
          { organizerId, status: "pending", inviteeUserId: target.userId },
        ],
      });
      const pendingLeaderIds = offers.flatMap(offer => offer.tripLeaderId ? [offer.tripLeaderId] : []);
      if (pendingLeaderIds.length) {
        await manager.update(TripLeaderEntity, { id: In(pendingLeaderIds), status: "pending" },
          { status: "revoked", revokedAt: now, revokedByUserId: actor.id });
      }
      const revokedInvitations = await manager.createQueryBuilder()
        .update(OrganizerInvitationEntity)
        .set({ status: "revoked", revokedAt: now, revokedByUserId: actor.id })
        .where(
          "organizer_id = :organizerId AND (invited_by_user_id = :targetUserId OR invitee_user_id = :targetUserId) AND status = 'pending'",
          { organizerId, targetUserId: target.userId },
        )
        .execute();
      await this.audit(manager, actor.id, organizerId, "membership.revoked", "membership", target.id, {
        role: target.role,
        revokedFutureLeaderships: revokeFutureLeaderships ? futureLeaderships.length : 0,
        revokedInvitations: revokedInvitations.affected ?? 0,
      });
      return { id: target.id, status: target.status, revokedAt: now.toISOString(), targetUserId: target.userId, organizerName: club.displayName };
    });
    await this.safelyNotify(() => this.notifications!.enqueueOrganizerEvent({
      type: "membership_revoked",
      recipientUserIds: [result.targetUserId],
      critical: true,
      organizerId,
      organizerName: result.organizerName,
      deduplicationKey: `membership-revoked:${result.id}`,
    }));
    return { id: result.id, status: result.status, revokedAt: result.revokedAt };
  }

  async archive(organizerId: string, actor: OrganizerAccessActor, reauthToken: string) {
    return this.dataSource.transaction(async (manager) => {
      await consumeSensitiveActionToken(manager, reauthToken, actor.id);
      const club = await this.lockClub(manager, organizerId);
      await this.requireMembership(manager, organizerId, actor, ["owner"]);
      this.assertClubActive(club);
      club.archivedAt = new Date();
      await manager.save(OrganizerEntity, club);
      await manager.createQueryBuilder()
        .update(OrganizerInvitationEntity)
        .set({ status: "revoked", revokedAt: club.archivedAt, revokedByUserId: actor.id })
        .where("organizer_id = :organizerId AND status = 'pending'", { organizerId })
        .execute();
      await this.audit(manager, actor.id, organizerId, "club.archived", "organizer", organizerId);
      return { id: organizerId, archivedAt: club.archivedAt.toISOString() };
    });
  }

  private async resolveInvitee(manager: EntityManager, target: InvitationTarget): Promise<UserEntity | null> {
    if (target.userId) {
      const user = await manager.findOne(UserEntity, { where: { id: target.userId } });
      if (!user) throw new BadRequestException("Приглашённый пользователь не найден");
      return user;
    }
    if (target.email) {
      return manager.getRepository(UserEntity).createQueryBuilder("user")
        .where("lower(user.email) = :email AND user.emailVerifiedAt IS NOT NULL", {
          email: target.email.trim().toLowerCase(),
        })
        .getOne();
    }
    const username = this.normalizeTelegram(target.telegramUsername);
    const account = await manager.getRepository(TelegramAccountEntity).createQueryBuilder("account")
      .innerJoinAndSelect("account.user", "user")
      .where("lower(account.username) = :username", { username })
      .getOne();
    return account?.user ?? null;
  }

  private async assertInvitee(manager: EntityManager, invitation: OrganizerInvitationEntity, userId: string) {
    if (invitation.inviteeUserId) {
      if (invitation.inviteeUserId !== userId) throw new ForbiddenException("Приглашение адресовано другому пользователю");
      return;
    }
    const user = await manager.findOne(UserEntity, {
      where: { id: userId },
      relations: { telegramAccounts: true },
    });
    if (!user) throw new ForbiddenException("Пользователь не найден");
    if (invitation.inviteeEmail) {
      if (!user.emailVerifiedAt || user.email?.toLowerCase() !== invitation.inviteeEmail.toLowerCase()) {
        throw new ForbiddenException("Подтвердите адрес email, на который отправлено приглашение");
      }
      return;
    }
    const expected = invitation.inviteeTelegramUsername?.toLowerCase();
    if (!expected || !user.telegramAccounts?.some((account) => account.username?.toLowerCase() === expected)) {
      throw new ForbiddenException("Подтвердите Telegram-аккаунт, для которого создано приглашение");
    }
  }

  private async findFutureLeaderships(manager: EntityManager, organizerId: string, userId: string): Promise<TripLeaderEntity[]> {
    return manager.getRepository(TripLeaderEntity).createQueryBuilder("leader")
      .innerJoin("leader.personOrganizer", "person")
      .innerJoin(OrganizerMembershipEntity, "membership",
        "membership.organizerId = person.id AND membership.userId = :userId AND membership.role = 'owner' AND membership.status = 'active'",
        { userId })
      .innerJoin("leader.trip", "trip", "trip.startAt > :now", { now: new Date() })
      .where("trip.organizerId = :organizerId", { organizerId })
      .andWhere("leader.status = 'active' AND leader.canManage = true")
      .getMany();
  }

  private async lockClub(manager: EntityManager, id: string): Promise<OrganizerEntity> {
    const club = await manager.findOne(OrganizerEntity, { where: { id }, lock: { mode: "pessimistic_write" } });
    if (!club || club.kind !== "club") throw new NotFoundException("Клуб не найден");
    return club;
  }

  private async requireMembership(
    manager: EntityManager,
    organizerId: string,
    actor: OrganizerAccessActor,
    roles: OrganizerMembershipRole[],
  ): Promise<OrganizerMembershipEntity> {
    const membership = await manager.findOne(OrganizerMembershipEntity, {
      where: { organizerId, userId: actor.id, status: "active", role: In(roles) },
    });
    if (!membership) {
      console.info(JSON.stringify({ level: "info", event: "organizer.access_denied", organizerId, actorUserId: actor.id, requiredRoles: roles }));
      throw new ForbiddenException("Недостаточно прав в клубе");
    }
    return membership;
  }

  private assertClubActive(club: OrganizerEntity): void {
    if (club.archivedAt) throw new ConflictException("Клуб архивирован");
  }

  private assertInvitationPending(invitation: OrganizerInvitationEntity): void {
    if (invitation.status !== "pending") throw new GoneException("Приглашение недействительно");
    if (invitation.expiresAt <= new Date()) {
      invitation.status = "expired";
      throw new GoneException("Срок приглашения истёк");
    }
  }

  private serializeInvitation(invitation: OrganizerInvitationEntity, club: OrganizerEntity): ClubInvitationPreview {
    return {
      id: invitation.id,
      kind: invitation.kind as ClubInvitationPreview["kind"],
      role: invitation.role as ClubInvitationPreview["role"],
      organizer: { id: club.id, displayName: club.displayName },
      status: invitation.status === "pending" && invitation.expiresAt <= new Date() ? "expired" : invitation.status,
      expiresAt: invitation.expiresAt.toISOString(),
    };
  }

  private toContext(organizer: OrganizerEntity, role: OrganizerMembershipRole): OrganizerContext {
    return {
      organizer: {
        id: organizer.id,
        ...(organizer.publicSlug ? { slug: organizer.publicSlug } : {}),
        kind: organizer.kind === "club" ? "club" : "person",
        displayName: organizer.displayName,
        avatarUrl: organizer.avatarUrl ?? null,
        bio: organizer.bio,
        contactUrl: organizer.contactUrl,
        cityId: organizer.cityId ?? null,
        isVerified: organizer.isVerified,
        archivedAt: organizer.archivedAt?.toISOString() ?? null,
      },
      membershipRole: role,
      capabilities: getOrganizerCapabilities(role, Boolean(organizer.archivedAt)),
    };
  }

  private validateTarget(target: InvitationTarget): void {
    if ([target.userId, target.email, target.telegramUsername].filter(Boolean).length !== 1) {
      throw new BadRequestException("Укажите ровно одного получателя: userId, email или Telegram");
    }
  }

  private targetKind(target: InvitationTarget): "user" | "email" | "telegram" {
    return target.userId ? "user" : target.email ? "email" : "telegram";
  }

  private normalizeTelegram(username?: string): string | null {
    return username?.trim().replace(/^@/, "").toLowerCase() || null;
  }

  private normalizeBio(bio?: string): string | null {
    return bio?.replace(/\r\n?/g, "\n").trim() || null;
  }

  private async safelyNotify(operation: () => Promise<void>): Promise<void> {
    if (!this.notifications) return;
    try { await operation(); } catch (error) {
      console.error(JSON.stringify({ level: "error", event: "notification.enqueue_failed", message: error instanceof Error ? error.message : String(error) }));
    }
  }

  private async audit(
    manager: EntityManager,
    actorUserId: string,
    organizerId: string,
    action: string,
    targetType: string,
    targetId: string,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await AuditService.record(manager, { actorUserId, organizerId, action, targetType, targetId, metadata });
  }
}
