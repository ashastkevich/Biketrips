import { randomUUID } from "node:crypto";

import { ForbiddenException } from "@nestjs/common";
import jwt from "jsonwebtoken";
import { LessThan, type EntityManager } from "typeorm";

import { SensitiveActionTokenEntity } from "../../infrastructure/database/entities/sensitive-action-token.entity.js";

const sensitiveActionTtlSeconds = 10 * 60;

function secret(): string {
  return process.env.JWT_SECRET ?? "local-development-secret";
}

export function issueSensitiveActionToken(userId: string): {
  reauthToken: string;
  tokenType: "Bearer";
  expiresIn: number;
} {
  return {
    reauthToken: jwt.sign(
      { sub: userId, purpose: "sensitive_action", jti: randomUUID() },
      secret(),
      { expiresIn: sensitiveActionTtlSeconds },
    ),
    tokenType: "Bearer",
    expiresIn: sensitiveActionTtlSeconds,
  };
}

export function verifySensitiveActionToken(token: string, userId: string): { jti: string; expiresAt: Date } {
  try {
    const payload = jwt.verify(token, secret());
    if (
      typeof payload === "string" ||
      payload.sub !== userId ||
      payload.purpose !== "sensitive_action" ||
      typeof payload.jti !== "string" ||
      typeof payload.exp !== "number"
    ) {
      throw new Error("Invalid sensitive action token");
    }
    return { jti: payload.jti, expiresAt: new Date(payload.exp * 1000) };
  } catch {
    throw new ForbiddenException("Требуется повторное подтверждение входа");
  }
}

/**
 * Burns the confirmation as part of the action's own transaction: a replay finds the jti
 * and is refused, while a failed action rolls the burn back so the user can retry.
 */
export async function consumeSensitiveActionToken(
  manager: EntityManager,
  token: string,
  userId: string,
): Promise<void> {
  const { jti, expiresAt } = verifySensitiveActionToken(token, userId);
  await manager.delete(SensitiveActionTokenEntity, { expiresAt: LessThan(new Date()) });
  try {
    await manager.insert(SensitiveActionTokenEntity, { jti, userId, expiresAt });
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      throw new ForbiddenException("Повторное подтверждение уже использовано");
    }
    throw error;
  }
}