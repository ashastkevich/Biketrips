import { describe, expect, it } from "vitest";
import jwt from "jsonwebtoken";

import { issueSensitiveActionToken, verifySensitiveActionToken } from "./sensitive-action.js";

process.env.JWT_SECRET = "sensitive-action-test-secret";

describe("sensitive action tokens", () => {
  it("issues a ten-minute purpose-bound token and validates its subject", () => {
    const { reauthToken, expiresIn } = issueSensitiveActionToken("user-1");
    const payload = jwt.verify(reauthToken, process.env.JWT_SECRET!);

    expect(expiresIn).toBe(600);
    expect(payload).toMatchObject({ sub: "user-1", purpose: "sensitive_action" });
    expect(payload).toHaveProperty("jti");
    expect(() => verifySensitiveActionToken(reauthToken, "user-1")).not.toThrow();
    expect(() => verifySensitiveActionToken(reauthToken, "user-2")).toThrow();
  });

  it("rejects an ordinary access token even for the same user", () => {
    const accessToken = jwt.sign({ sub: "user-1", role: "user" }, process.env.JWT_SECRET!);
    expect(() => verifySensitiveActionToken(accessToken, "user-1")).toThrow();
  });

  it("rejects a token with another purpose", () => {
    const token = jwt.sign(
      { sub: "user-1", purpose: "login", jti: "id-1" },
      process.env.JWT_SECRET!,
      { expiresIn: "10m" },
    );
    expect(() => verifySensitiveActionToken(token, "user-1")).toThrow();
  });
});
