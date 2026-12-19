import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource, In, IsNull } from "typeorm";

import { refreshImportedLeaders } from "./imported-leader-snapshot.js";
import { AuditService } from "../audit/audit.service.js";
import { consumeSensitiveActionToken } from "../auth/sensitive-action.js";
import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { OrganizerAliasEntity } from "../../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerClaimRequestEntity } from "../../infrastructure/database/entities/organizer-claim-request.entity.js";
import { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import { OrganizerInvitationEntity } from "../../infrastructure/database/entities/organizer-invitation.entity.js";
import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import type { OrganizerAccessActor } from "./organizer-access.service.js";

@Injectable()
export class OrganizerMergesService {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async merge(sourceId: string, targetId: string, actor: OrganizerAccessActor, reauthToken: string) {
    if (actor.role !== "admin") throw new NotFoundException("Organizer merge not found");
    if (sourceId === targetId) throw new BadRequestException("Выберите два разных профиля");
    return this.dataSource.transaction(async (manager) => {
      await consumeSensitiveActionToken(manager, reauthToken, actor.id);
      // Stable order prevents deadlocks when two admins choose opposite directions.
      const [firstId, secondId] = [sourceId, targetId].sort();
      const locked = await manager.getRepository(OrganizerEntity).find({
        where: { id: In([firstId, secondId]) }, order: { id: "ASC" }, lock: { mode: "pessimistic_write" },
      });
      const source = locked.find((item) => item.id === sourceId);
      const target = locked.find((item) => item.id === targetId);
      if (!source || !target || source.kind === "channel" || target.kind === "channel") {
        throw new NotFoundException("Профиль организатора не найден");
      }
      if (source.kind !== target.kind) throw new ConflictException("Можно объединять только профили одного типа");
      if (source.mergedIntoOrganizerId || target.mergedIntoOrganizerId) {
        throw new ConflictException("Один из профилей уже объединён");
      }
      if (source.archivedAt || target.archivedAt || source.isClaimed) {
        throw new ConflictException("Объединять можно только активный дубль без владельца");
      }
      if (await manager.exists(ImportSourceEntity, { where: { fallbackOrganizerId: In([sourceId, targetId]) } })) {
        throw new ConflictException("Технический профиль канала нельзя объединять");
      }
      if (await manager.exists(TripEntity, { where: { organizerId: sourceId, managementMode: "organizer" } })) {
        throw new ConflictException("Сначала разберите поездки под управлением команды");
      }
      if (await manager.exists(OrganizerClaimRequestEntity, { where: { organizerId: sourceId, status: "pending" } })) {
        throw new ConflictException("Сначала рассмотрите заявки на исходный профиль");
      }
      if (await manager.exists(OrganizerMembershipEntity, { where: { organizerId: sourceId, status: "active" } })) {
        throw new ConflictException("Сначала отзовите активные роли исходного профиля; доступ при merge не переносится");
      }
      const credits = await manager.find(TripLeaderEntity, {
        where: { personOrganizerId: sourceId, status: In(["active", "pending"]) },
        lock: { mode: "pessimistic_write" },
      });
      if (credits.some(row => row.status !== "active" || row.canManage || !row.isPublic || row.source === "native")) {
        throw new ConflictException("Сначала разберите приглашения и назначения с правами управления");
      }
      if (credits.length && await manager.exists(TripLeaderEntity, {
        where: { personOrganizerId: targetId, tripId: In(credits.map(row => row.tripId)), status: In(["active", "pending"]) },
      })) throw new ConflictException("Оба профиля указаны в одной поездке. Проверьте её ведущих.");
      const [identities, aliases] = await Promise.all([
        manager.find(OrganizerExternalIdentityEntity, { where: [{ organizerId: sourceId }, { organizerId: targetId }] }),
        manager.find(OrganizerAliasEntity, { where: [{ organizerId: sourceId, validTo: IsNull() }, { organizerId: targetId, validTo: IsNull() }] }),
      ]);
      const targetIdentities = new Set(identities.filter((item) => item.organizerId === targetId).map((item) => `${item.provider}:${item.externalId}`));
      if (identities.some((item) => item.organizerId === sourceId && targetIdentities.has(`${item.provider}:${item.externalId}`))) {
        throw new ConflictException("Профили уже связаны с одинаковой внешней identity");
      }
      const targetAliases = new Set(aliases.filter((item) => item.organizerId === targetId).map((item) => `${item.kind}:${item.valueNormalized}`));
      if (aliases.some((item) => item.organizerId === sourceId && targetAliases.has(`${item.kind}:${item.valueNormalized}`))) {
        throw new ConflictException("У профилей есть конфликтующие активные alias");
      }

      const now = new Date();
      if (credits.length) await manager.update(TripLeaderEntity, { id: In(credits.map(row => row.id)) }, { personOrganizerId: targetId });
      for (const credit of credits) await refreshImportedLeaders(manager, credit.tripId);
      await manager.query(`UPDATE imported_posts p
        SET organizer_resolution = jsonb_set(p.organizer_resolution, '{organizerId}', to_jsonb($2::text)), updated_at = now()
        FROM trips t WHERE t.id=p.trip_id AND t.organizer_id=$1::uuid
          AND p.organizer_resolution->>'organizerId'=$1::text`, [sourceId, targetId]);
      await manager.update(TripEntity, { organizerId: sourceId }, { organizerId: targetId });
      await manager.update(TripEntity, { importedOrganizerId: sourceId }, { importedOrganizerId: targetId });
      await manager.update(ImportSourceEntity, { organizerId: sourceId }, { organizerId: targetId });
      await manager.update(ImportSourceEntity, { defaultOrganizerId: sourceId }, { defaultOrganizerId: targetId });
      await manager.update(OrganizerAliasEntity, { organizerId: sourceId }, { organizerId: targetId });
      await manager.update(OrganizerExternalIdentityEntity, { organizerId: sourceId }, { organizerId: targetId });
      // Completed decisions stay on the original profile for audit history.
      await manager.update(OrganizerInvitationEntity, { organizerId: sourceId, status: "pending" }, {
        status: "revoked", revokedAt: now, revokedByUserId: actor.id,
      });
      source.mergedIntoOrganizerId = targetId;
      source.archivedAt = now;
      source.isClaimed = false;
      source.isVerified = false;
      await manager.save(OrganizerEntity, source);
      await AuditService.record(manager, {
        actorUserId: actor.id, organizerId: sourceId, action: "organizer.merged", targetType: "organizer", targetId: sourceId,
        metadata: { mergedIntoOrganizerId: targetId, organizerKind: source.kind },
      });
      await AuditService.record(manager, {
        actorUserId: actor.id, organizerId: targetId, action: "organizer.merge_received", targetType: "organizer", targetId: targetId,
        metadata: { mergedOrganizerId: sourceId, organizerKind: source.kind },
      });
      console.info(JSON.stringify({ level: "info", event: "organizer.merged", sourceId, targetId, actorUserId: actor.id }));
      return { sourceId, targetId, mergedAt: now.toISOString() };
    });
  }
}
