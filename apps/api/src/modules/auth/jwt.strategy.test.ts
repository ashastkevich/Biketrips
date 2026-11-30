import { describe, expect, it, vi } from "vitest";

import type { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import { JwtStrategy } from "./jwt.strategy.js";
import type { TokenPayload } from "./auth.service.js";

const userId = "00000000-0000-4000-8000-0000000000aa";

function strategyWith(stored: Pick<UserEntity, "id" | "role"> | null) {
  const findOne = vi.fn().mockResolvedValue(stored);
  const repository = { findOne } as unknown as ConstructorParameters<typeof JwtStrategy>[0];
  return { strategy: new JwtStrategy(repository), findOne };
}

function payload(role: "user" | "admin"): TokenPayload {
  return { sub: userId, name: "Rider", role } as TokenPayload;
}

describe("JwtStrategy platform role", () => {
  it("drops administrator rights when the database role was taken away", async () => {
    const { strategy } = strategyWith({ id: userId, role: "user" });
    await expect(strategy.validate(payload("admin"))).resolves.toMatchObject({ role: "user" });
  });

  it("grants administrator rights without waiting for a new token", async () => {
    const { strategy } = strategyWith({ id: userId, role: "admin" });
    await expect(strategy.validate(payload("user"))).resolves.toMatchObject({ role: "admin" });
  });

  it("refuses staff rights for a token whose user does not exist", async () => {
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const { strategy } = strategyWith(null);
      await expect(strategy.validate(payload("admin"))).resolves.toMatchObject({ role: "user" });
    } finally {
      process.env.NODE_ENV = original;
    }
  });

  it("keeps local development personas working before their row exists", async () => {
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      const { strategy } = strategyWith(null);
      await expect(strategy.validate(payload("admin"))).resolves.toMatchObject({ role: "admin" });
    } finally {
      process.env.NODE_ENV = original;
    }
  });

  it("does not query the database for a subject that is not a uuid", async () => {
    const { strategy, findOne } = strategyWith(null);
    const result = await strategy.validate({ sub: "user-1", role: "admin" } as TokenPayload);
    expect(findOne).not.toHaveBeenCalled();
    expect(result.id).toBe("user-1");
  });
});