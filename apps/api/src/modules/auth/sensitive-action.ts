import { randomUUID } from "node:crypto";

import { ForbiddenException } from "@nestjs/common";
import jwt from "jsonwebtoken";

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

export function assertSensitiveActionToken(token: string, userId: string): void {
  try {
    const payload = jwt.verify(token, secret());
    if (
      typeof payload === "string" ||
      payload.sub !== userId ||
      payload.purpose !== "sensitive_action" ||
      typeof payload.jti !== "string"
    ) {
      throw new Error("Invalid sensitive action token");
    }
  } catch {
    throw new ForbiddenException("Требуется повторное подтверждение входа");
  }
}
