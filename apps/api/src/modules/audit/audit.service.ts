import { Injectable } from "@nestjs/common";
import type { EntityManager } from "typeorm";

import { AuditEventEntity } from "../../infrastructure/database/entities/audit-event.entity.js";
import { getRequestId } from "./request-context.js";

export interface AuditEventInput {
  actorUserId: string | null;
  organizerId: string | null;
  tripId?: string | null;
  action: string;
  targetType: string;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

// Only operational, non-sensitive values may be persisted or returned by the club journal.
const allowedMetadataKeys = new Set([
  "accessRequest",
  "actorName",
  "canManage",
  "changedFields",
  "decision",
  "isPrimary",
  "isPublic",
  "method",
  "mergedIntoOrganizerId",
  "mergedOrganizerId",
  "organizerId",
  "organizerKind",
  "previousOwnerMembershipId",
  "previousOwnerRole",
  "provider",
  "requiresManualReview",
  "revokedFutureLeaderships",
  "revokedInvitations",
  "role",
  "sourceSyncMode",
  "previousSourceSyncMode",
  "targetKind",
]);

/** Transactional audit writer with a single metadata allowlist for every producer. */
@Injectable()
export class AuditService {
  async record(manager: EntityManager, input: AuditEventInput): Promise<AuditEventEntity> {
    return AuditService.record(manager, input);
  }

  static async record(manager: EntityManager, input: AuditEventInput): Promise<AuditEventEntity> {
    if (!input.action.trim() || input.action.length > 100 || !input.targetType.trim() || input.targetType.length > 100) {
      throw new Error("Invalid audit event identity");
    }
    return manager.save(AuditEventEntity, manager.create(AuditEventEntity, {
      actorUserId: input.actorUserId,
      organizerId: input.organizerId,
      tripId: input.tripId ?? null,
      action: input.action,
      targetType: input.targetType,
      targetId: input.targetId ?? null,
      requestId: getRequestId(),
      metadata: AuditService.sanitizeMetadata(input.metadata),
    }));
  }

  static sanitizeMetadata(metadata: Record<string, unknown> | null | undefined): Record<string, unknown> {
    const safe: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(metadata ?? {})) {
      if (!allowedMetadataKeys.has(key)) continue;
      if (typeof value === "string") safe[key] = value.slice(0, 500);
      else if (typeof value === "number" && Number.isFinite(value) || typeof value === "boolean" || value === null) safe[key] = value;
      else if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
        safe[key] = value.slice(0, 50).map((item) => item.slice(0, 100));
      }
    }
    return safe;
  }
}
