import { describe, expect, it, vi } from "vitest";
import type { EntityManager } from "typeorm";

import { AuditService } from "./audit.service.js";
import { runWithRequestContext } from "./request-context.js";
import { RequestContextMiddleware } from "./request-context.middleware.js";

function managerDouble() {
  const manager = {
    create: vi.fn((_entity, input) => input),
    save: vi.fn(async (_entity, input) => input),
  };
  return manager as unknown as EntityManager;
}

describe("AuditService", () => {
  it("persists only allowlisted scalar metadata and the current request ID", async () => {
    const manager = managerDouble();
    await runWithRequestContext("request-123", () => AuditService.record(manager, {
      actorUserId: "user-1",
      organizerId: "club-1",
      action: "membership.invited",
      targetType: "invitation",
      targetId: "invitation-1",
      metadata: {
        role: "admin",
        changedFields: ["displayName", "bio"],
        token: "raw-secret",
        evidence: { telegramUserId: "123" },
        contact: "person@example.com",
      },
    }));

    expect(manager.save).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      requestId: "request-123",
      metadata: { role: "admin", changedFields: ["displayName", "bio"] },
    }));
  });

  it("sanitizes legacy metadata again when a journal is read", () => {
    expect(AuditService.sanitizeMetadata({ role: "owner", botToken: "secret", nested: { role: "admin" } }))
      .toEqual({ role: "owner" });
  });

  it("accepts a safe request ID and replaces an unsafe one", () => {
    const response = { setHeader: vi.fn() };
    const next = vi.fn();
    new RequestContextMiddleware().use({ headers: { "x-request-id": "client-request-1" } } as never, response as never, next);
    expect(response.setHeader).toHaveBeenCalledWith("x-request-id", "client-request-1");
    expect(next).toHaveBeenCalledOnce();
    new RequestContextMiddleware().use({ headers: { "x-request-id": "secret\nvalue" } } as never, response as never, next);
    expect(response.setHeader).toHaveBeenLastCalledWith("x-request-id", expect.stringMatching(/^[a-f0-9-]{36}$/));
  });
});
