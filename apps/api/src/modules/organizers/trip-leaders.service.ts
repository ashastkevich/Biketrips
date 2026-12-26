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
import { isPastTrip } from "@biketrips/domain";
import type {
  ClubInvitationPreview,
  TripLeader,
  TripLeaderInvitationPreview,
} from "@biketrips/domain";
import { DataSource, In, type EntityManager } from "typeorm";

import { OrganizerInvitationEntity } from "../../infrastructure/database/entities/organizer-invitation.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { AuditService } from "../audit/audit.service.js";
import { NotificationsService } from "../notifications/notifications.service.js";
import { serializeTripSummary } from "../trips/trips.serializer.js";
import { ClubsService } from "./clubs.service.js";
import type { CreateTripLeaderDto, UpdateTripLeaderDto } from "./dto/trip-leader.dto.js";
import { createInvitationToken, hashInvitationToken } from "./invitation-token.js";
import { OrganizerAccessService, type OrganizerAccessActor } from "./organizer-access.service.js";

const leaderInvitationTtlMs = 7 * 24 * 60 * 60 * 1000;

@Injectable()
export class TripLeadersService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly organizerAccessService: OrganizerAccessService,
    private readonly clubsService: ClubsService,
    @Optional() @Inject(NotificationsService) private readonly notifications?: NotificationsService,
  ) {}

  async list(tripId: string, actor: OrganizerAccessActor | null): Promise<TripLeader[]> {
    const trip = await this.dataSource.getRepository(TripEntity).findOne({
      where: { id: tripId },
      relations: { organizer: true },
    });
    if (!trip) throw new NotFoundException("Поездка не найдена");
    const access = await this.organizerAccessService.getTripAccess(trip, actor);
    if (trip.status !== "published" && !access.canViewPrivate) {
      throw new NotFoundException("Поездка не найдена");
    }
    const leaders = await this.dataSource.getRepository(TripLeaderEntity).find({
      where: { tripId },
      relations: { personOrganizer: { user: true } },
      order: { createdAt: "ASC" },
    });
    return leaders
      .filter((leader) => access.canManageLeaders || (leader.status === "active" && leader.isPublic))
      .map((leader) => ({
        ...this.serializeLeader(leader),
        canManage: access.canManageLeaders ? leader.canManage : false,
      }));
  }

  async invite(tripId: string, actor: OrganizerAccessActor, dto: CreateTripLeaderDto) {
    if ([dto.userId, dto.telegramUsername].filter(Boolean).length !== 1) {
      throw new BadRequestException("Укажите userId или подтверждённый Telegram username");
    }
    const result = await this.dataSource.transaction(async (manager) => {
      const trip = await this.lockTrip(manager, tripId);
      await this.assertCanManageLeaders(trip, actor);
      if (!trip.organizerId || !trip.organizer) {
        throw new BadRequestException("Сначала укажите организатора поездки");
      }
      const user = await this.resolveUser(manager, dto);
      const person = await this.getOrCreatePerson(manager, user);
      const active = await manager.findOne(TripLeaderEntity, {
        where: { tripId, personOrganizerId: person.id, status: In(["active", "pending"]) },
      });
      if (active) throw new ConflictException("Пользователь уже назначен или приглашён ведущим поездки");

      const leader = await manager.save(TripLeaderEntity, manager.create(TripLeaderEntity, {
        tripId,
        personOrganizerId: person.id,
        status: "pending",
        isPrimary: dto.isPrimary ?? false,
        isPublic: dto.isPublic ?? true,
        canManage: dto.canManage ?? true,
        source: "native",
        invitedByUserId: actor.id,
      }));
      const { token, tokenHash } = createInvitationToken();
      const invitation = await manager.save(OrganizerInvitationEntity, manager.create(OrganizerInvitationEntity, {
        kind: "trip_leader",
        organizerId: trip.organizerId,
        tripId,
        tripLeaderId: leader.id,
        role: "trip_leader",
        previousOwnerRole: null,
        inviteeUserId: user.id,
        inviteeEmail: null,
        inviteeTelegramUsername: this.normalizeTelegram(dto.telegramUsername),
        tokenHash,
        isPrimary: leader.isPrimary,
        isPublic: leader.isPublic,
        canManage: leader.canManage,
        invitedByUserId: actor.id,
        status: "pending",
        expiresAt: new Date(Date.now() + leaderInvitationTtlMs),
      }));
      await this.audit(manager, actor.id, trip, "trip_leader.invited", leader.id, {
        canManage: leader.canManage,
        isPrimary: leader.isPrimary,
        isPublic: leader.isPublic,
      });
      return { ...this.serializeLeaderInvitation(invitation, trip), token, inviteeUserId: user.id };
    });
    await this.safelyNotify(() => this.notifications!.enqueueOrganizerEvent({
      type: "trip_leader_invited",
      recipientUserIds: [result.inviteeUserId],
      critical: false,
      organizerId: result.organizer.id,
      organizerName: result.organizer.displayName,
      tripId: result.trip.id,
      tripTitle: result.trip.title,
      role: "trip_leader",
      deduplicationKey: `invitation:${result.id}`,
    }));
    return { id: result.id, kind: result.kind, role: result.role, organizer: result.organizer, trip: result.trip, status: result.status, expiresAt: result.expiresAt, token: result.token };
  }

  async preview(token: string): Promise<ClubInvitationPreview | TripLeaderInvitationPreview> {
    const invitation = await this.dataSource.getRepository(OrganizerInvitationEntity).findOne({
      where: { tokenHash: hashInvitationToken(token) },
    });
    if (!invitation) throw new NotFoundException("Приглашение не найдено");
    if (invitation.kind !== "trip_leader") return this.clubsService.previewInvitation(token);
    const trip = await this.dataSource.getRepository(TripEntity).findOneOrFail({
      where: { id: invitation.tripId! },
      relations: { organizer: true },
    });
    return this.serializeLeaderInvitation(invitation, trip);
  }

  async accept(token: string, actor: OrganizerAccessActor) {
    const routed = await this.dataSource.getRepository(OrganizerInvitationEntity).findOne({
      where: { tokenHash: hashInvitationToken(token) },
    });
    if (!routed) throw new NotFoundException("Приглашение не найдено");
    if (routed.kind !== "trip_leader") return this.clubsService.acceptInvitation(token, actor);

    let notice: { inviterId: string; invitationId: string } | null = null;
    const result = await this.dataSource.transaction(async (manager) => {
      const invitation = await manager.findOne(OrganizerInvitationEntity, {
        where: { id: routed.id },
        lock: { mode: "pessimistic_write" },
      });
      if (!invitation) throw new NotFoundException("Приглашение не найдено");
      const trip = await this.lockTrip(manager, invitation.tripId!);
      if (invitation.status === "accepted") {
        if (invitation.acceptedByUserId !== actor.id) throw new GoneException("Приглашение уже использовано");
        return this.serializeLeaderInvitation(invitation, trip);
      }
      this.assertPending(invitation);
      if (isPastTrip(trip)) throw new GoneException("Поездка уже прошла");
      if (invitation.inviteeUserId !== actor.id) {
        throw new ForbiddenException("Приглашение адресовано другому пользователю");
      }
      const leader = await manager.findOne(TripLeaderEntity, {
        where: { id: invitation.tripLeaderId!, tripId: trip.id, status: "pending" },
        relations: { personOrganizer: true },
        lock: { mode: "pessimistic_write" },
      });
      if (!leader) throw new ConflictException("Назначение ведущего не найдено или уже изменено");
      const personMembership = await manager.findOne(OrganizerMembershipEntity, {
        where: { organizerId: leader.personOrganizerId, userId: actor.id, status: "active" },
      });
      if (!personMembership) {
        throw new ForbiddenException("Личный профиль ведущего больше не принадлежит пользователю");
      }
      if (leader.isPrimary) await this.clearOtherPrimary(manager, leader);
      leader.status = "active";
      leader.acceptedAt = new Date();
      await manager.save(TripLeaderEntity, leader);
      invitation.status = "accepted";
      invitation.acceptedAt = leader.acceptedAt;
      invitation.acceptedByUserId = actor.id;
      await manager.save(OrganizerInvitationEntity, invitation);
      await this.audit(manager, actor.id, trip, "trip_leader.accepted", leader.id, {
        canManage: leader.canManage,
      });
      notice = { inviterId: invitation.invitedByUserId, invitationId: invitation.id };
      return this.serializeLeaderInvitation(invitation, trip);
    });
    if (notice) await this.safelyNotify(() => this.notifications!.enqueueOrganizerEvent({
      type: "trip_leader_accepted",
      recipientUserIds: [notice!.inviterId],
      critical: false,
      organizerId: result.organizer.id,
      organizerName: result.organizer.displayName,
      tripId: result.trip.id,
      tripTitle: result.trip.title,
      role: "trip_leader",
      deduplicationKey: `accepted:${notice!.invitationId}`,
    }));
    return result;
  }

  async update(
    tripId: string,
    leaderId: string,
    actor: OrganizerAccessActor,
    dto: UpdateTripLeaderDto,
  ): Promise<TripLeader> {
    return this.dataSource.transaction(async (manager) => {
      const trip = await this.lockTrip(manager, tripId);
      await this.assertCanManageLeaders(trip, actor);
      const leader = await manager.findOne(TripLeaderEntity, {
        where: { id: leaderId, tripId },
        relations: { personOrganizer: { user: true } },
        lock: { mode: "pessimistic_write" },
      });
      if (!leader) throw new NotFoundException("Ведущий не найден");
      if (leader.status === "revoked") throw new GoneException("Назначение ведущего отозвано");
      if (dto.isPrimary !== undefined) leader.isPrimary = dto.isPrimary;
      if (dto.isPublic !== undefined) leader.isPublic = dto.isPublic;
      if (dto.canManage !== undefined) leader.canManage = dto.canManage;
      if (leader.isPrimary && leader.status === "active") await this.clearOtherPrimary(manager, leader);
      await manager.save(TripLeaderEntity, leader);
      await manager.getRepository(OrganizerInvitationEntity).update(
        { tripLeaderId: leader.id, status: "pending" },
        { isPrimary: leader.isPrimary, isPublic: leader.isPublic, canManage: leader.canManage },
      );
      // Changing canManage grants or removes management of the trip: it belongs in the journal.
      await this.audit(manager, actor.id, trip, "trip_leader.updated", leader.id, {
        canManage: leader.canManage,
        isPrimary: leader.isPrimary,
        isPublic: leader.isPublic,
      });
      return this.serializeLeader(leader);
    });
  }

  async revoke(tripId: string, leaderId: string, actor: OrganizerAccessActor) {
    const result = await this.dataSource.transaction(async (manager) => {
      const trip = await this.lockTrip(manager, tripId);
      await this.assertCanManageLeaders(trip, actor);
      const leader = await manager.findOne(TripLeaderEntity, {
        where: { id: leaderId, tripId },
        relations: { personOrganizer: true },
        lock: { mode: "pessimistic_write" },
      });
      if (!leader) throw new NotFoundException("Ведущий не найден");
      if (leader.status === "revoked") return { id: leader.id, status: "revoked" as const, recipientUserId: null, trip, organizerName: trip.organizer?.displayName ?? null };
      const now = new Date();
      leader.status = "revoked";
      leader.revokedAt = now;
      leader.revokedByUserId = actor.id;
      await manager.save(TripLeaderEntity, leader);
      await manager.getRepository(OrganizerInvitationEntity).update(
        { tripLeaderId: leader.id, status: "pending" },
        { status: "revoked", revokedAt: now, revokedByUserId: actor.id },
      );
      await this.audit(manager, actor.id, trip, "trip_leader.revoked", leader.id);
      return { id: leader.id, status: "revoked" as const, revokedAt: now.toISOString(), recipientUserId: leader.personOrganizer.userId, trip, organizerName: trip.organizer?.displayName ?? null };
    });
    if (result.recipientUserId) await this.safelyNotify(() => this.notifications!.enqueueOrganizerEvent({
      type: "trip_leader_revoked",
      recipientUserIds: [result.recipientUserId!],
      critical: true,
      organizerId: result.trip.organizerId,
      organizerName: result.organizerName ?? undefined,
      tripId,
      tripTitle: result.trip.title,
      role: "trip_leader",
      deduplicationKey: `leader-revoked:${result.id}`,
    }));
    return { id: result.id, status: result.status, ...("revokedAt" in result ? { revokedAt: result.revokedAt } : {}) };
  }

  async listMine(actor: OrganizerAccessActor) {
    const leaders = await this.dataSource.getRepository(TripLeaderEntity).createQueryBuilder("leader")
      .innerJoinAndSelect("leader.personOrganizer", "person")
      .innerJoin(OrganizerMembershipEntity, "membership",
        "membership.organizerId = person.id AND membership.userId = :userId AND membership.role = 'owner' AND membership.status = 'active'",
        { userId: actor.id })
      .innerJoinAndSelect("leader.trip", "trip")
      .innerJoinAndSelect("trip.city", "city")
      .leftJoinAndSelect("trip.organizer", "organizer")
      .leftJoinAndSelect("trip.importSource", "importSource")
      .leftJoinAndSelect("trip.participants", "participants")
      .leftJoinAndSelect("person.user", "user")
      .where("leader.status IN ('active', 'pending') AND (leader.canManage = true OR leader.isPublic = true)")
      .orderBy("trip.startAt", "ASC")
      .getMany();
    return leaders.filter(leader => leader.status !== "pending" || !isPastTrip(leader.trip)).map((leader) => ({
      ...this.serializeLeader(leader),
      trip: serializeTripSummary(leader.trip),
    }));
  }

  async revokeInvitation(id: string, actor: OrganizerAccessActor) {
    const invitation = await this.dataSource.getRepository(OrganizerInvitationEntity).findOne({ where: { id } });
    if (!invitation) throw new NotFoundException("Приглашение не найдено");
    if (invitation.kind !== "trip_leader") return this.clubsService.revokeInvitation(id, actor);
    return this.dataSource.transaction(async (manager) => {
      const locked = await manager.findOne(OrganizerInvitationEntity, {
        where: { id },
        lock: { mode: "pessimistic_write" },
      });
      if (!locked || locked.status !== "pending") throw new GoneException("Приглашение уже недействительно");
      const trip = await this.lockTrip(manager, locked.tripId!);
      if (isPastTrip(trip)) throw new GoneException("Поездка уже прошла");
      if (locked.invitedByUserId !== actor.id) await this.assertCanManageLeaders(trip, actor);
      const leader = await manager.findOne(TripLeaderEntity, {
        where: { id: locked.tripLeaderId!, tripId: trip.id, status: "pending" },
      });
      const now = new Date();
      if (leader) {
        leader.status = "revoked";
        leader.revokedAt = now;
        leader.revokedByUserId = actor.id;
        await manager.save(TripLeaderEntity, leader);
      }
      locked.status = "revoked";
      locked.revokedAt = now;
      locked.revokedByUserId = actor.id;
      await manager.save(OrganizerInvitationEntity, locked);
      return this.serializeLeaderInvitation(locked, trip);
    });
  }

  private async resolveUser(manager: EntityManager, dto: CreateTripLeaderDto): Promise<UserEntity> {
    if (dto.userId) {
      const user = await manager.findOne(UserEntity, { where: { id: dto.userId } });
      if (!user) throw new BadRequestException("Пользователь не найден");
      return user;
    }
    const username = this.normalizeTelegram(dto.telegramUsername);
    const account = await manager.getRepository(TelegramAccountEntity).createQueryBuilder("account")
      .innerJoinAndSelect("account.user", "user")
      .where("lower(account.username) = :username", { username })
      .getOne();
    if (!account?.user) {
      throw new BadRequestException("Сначала пользователь должен подтвердить этот Telegram в BikeTrips");
    }
    return account.user;
  }

  private async getOrCreatePerson(manager: EntityManager, user: UserEntity): Promise<OrganizerEntity> {
    let person = await manager.findOne(OrganizerEntity, {
      where: { userId: user.id, kind: "person" },
      lock: { mode: "pessimistic_write" },
    });
    if (!person) {
      person = await manager.save(OrganizerEntity, manager.create(OrganizerEntity, {
        userId: user.id,
        kind: "person",
        displayName: user.name,
        bio: null,
        contactUrl: null,
        isClaimed: true,
        claimedAt: new Date(),
        isVerified: false,
      }));
    }
    let membership = await manager.findOne(OrganizerMembershipEntity, {
      where: { organizerId: person.id, userId: user.id, status: "active" },
    });
    if (!membership) {
      membership = await manager.save(OrganizerMembershipEntity, manager.create(OrganizerMembershipEntity, {
        organizerId: person.id,
        userId: user.id,
        role: "owner",
        status: "active",
        createdByUserId: user.id,
      }));
    }
    return person;
  }

  private async assertCanManageLeaders(trip: TripEntity, actor: OrganizerAccessActor): Promise<void> {
    const access = await this.organizerAccessService.getTripAccess(trip, actor);
    if (!access.canManageLeaders) throw new ForbiddenException("Недостаточно прав для управления ведущими");
  }

  private async lockTrip(manager: EntityManager, id: string): Promise<TripEntity> {
    const trip = await manager.getRepository(TripEntity)
      .createQueryBuilder("trip")
      .leftJoinAndSelect("trip.organizer", "organizer")
      .where("trip.id = :id", { id })
      .setLock("pessimistic_write", undefined, ["trip"])
      .getOne();
    if (!trip) throw new NotFoundException("Поездка не найдена");
    return trip;
  }

  private async clearOtherPrimary(manager: EntityManager, leader: TripLeaderEntity): Promise<void> {
    await manager.createQueryBuilder()
      .update(TripLeaderEntity)
      .set({ isPrimary: false })
      .where("trip_id = :tripId AND status = 'active' AND id <> :id", {
        tripId: leader.tripId,
        id: leader.id,
      })
      .execute();
  }

  private assertPending(invitation: OrganizerInvitationEntity): void {
    if (invitation.status !== "pending") throw new GoneException("Приглашение недействительно");
    if (invitation.expiresAt <= new Date()) throw new GoneException("Срок приглашения истёк");
  }

  private serializeLeader(leader: TripLeaderEntity): TripLeader {
    return {
      id: leader.id,
      personOrganizerId: leader.personOrganizerId,
      ...(leader.personOrganizer.publicSlug ? { personOrganizerSlug: leader.personOrganizer.publicSlug } : {}),
      displayName: leader.personOrganizer.user?.name ?? leader.personOrganizer.displayName,
      avatarUrl: leader.personOrganizer.user?.avatarUrl ?? leader.personOrganizer.avatarUrl ?? null,
      isPrimary: leader.isPrimary,
      isPublic: leader.isPublic,
      canManage: leader.canManage,
      status: leader.status,
      acceptedAt: leader.acceptedAt?.toISOString() ?? null,
    };
  }

  private serializeLeaderInvitation(
    invitation: OrganizerInvitationEntity,
    trip: TripEntity,
  ): TripLeaderInvitationPreview {
    return {
      id: invitation.id,
      kind: "trip_leader",
      role: "trip_leader",
      organizer: { id: trip.organizerId!, displayName: trip.organizer!.displayName },
      trip: { id: trip.id, title: trip.title },
      status: invitation.status === "pending" && (isPastTrip(trip) || invitation.expiresAt <= new Date()) ? "expired" : invitation.status,
      expiresAt: invitation.expiresAt.toISOString(),
    };
  }

  private normalizeTelegram(username?: string): string | null {
    return username?.trim().replace(/^@/, "").toLowerCase() || null;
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
    trip: TripEntity,
    action: "trip_leader.invited" | "trip_leader.accepted" | "trip_leader.revoked" | "trip_leader.updated",
    targetId: string,
    metadata: Record<string, unknown> = {},
  ): Promise<void> {
    await AuditService.record(manager, {
      actorUserId,
      organizerId: trip.organizerId,
      tripId: trip.id,
      action,
      targetType: "trip_leader",
      targetId,
      metadata,
    });
  }
}
