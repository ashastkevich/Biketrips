import { afterEach, describe, expect, it, vi } from "vitest";

import { POST } from "./route";

afterEach(() => {
  vi.unstubAllGlobals();
});

function request(cookie = "biketrips_session=session-token") {
  return new Request("http://localhost/api/auth/reauthenticate", {
    method: "POST",
    headers: cookie ? { cookie } : {},
    body: JSON.stringify({ email: "owner@example.com", code: "123456" }),
  });
}

describe("POST /api/auth/reauthenticate", () => {
  it("requires a session", async () => {
    const response = await POST(request(""));
    expect(response.status).toBe(401);
  });

  it("stores the confirmation in an HttpOnly cookie instead of the response body", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ reauthToken: "reauth-token", expiresIn: 600 }),
      { status: 200 },
    )));

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true, expiresIn: 600 });
    const cookie = response.headers.get("set-cookie");
    expect(cookie).toContain("biketrips_reauth=reauth-token");
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Max-Age=600");
  });

  it("does not set a cookie when the API refuses the code", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ message: "Неверный код" }),
      { status: 400 },
    )));

    const response = await POST(request());

    expect(response.status).toBe(400);
    expect(response.headers.get("set-cookie")).toBeNull();
  });
});