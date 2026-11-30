import { afterEach, describe, expect, it, vi } from "vitest";

import { TelegramClaimGateway } from "./telegram-claim.gateway.js";

const originalToken = process.env.TELEGRAM_BOT_TOKEN;

afterEach(() => {
  vi.unstubAllGlobals();
  if (originalToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
  else process.env.TELEGRAM_BOT_TOKEN = originalToken;
});

function telegramFetch(options: {
  requesterStatus?: string;
  botStatus?: string;
  chatType?: string;
  chatId?: number;
  requesterId?: number;
}) {
  const requests: Array<{ url: string; payload: Record<string, unknown> }> = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const payload = JSON.parse(String(init?.body)) as Record<string, unknown>;
    requests.push({ url: String(url), payload });
    const method = String(url).split("/").at(-1);
    const result = method === "getChat"
      ? { id: options.chatId ?? -1001234567890, type: options.chatType ?? "channel", username: "club_channel" }
      : {
          status: payload.user_id === "999" ? options.botStatus ?? "administrator" : options.requesterStatus ?? "creator",
          user: { id: payload.user_id === "999" ? 999 : options.requesterId ?? 123456 },
        };
    return new Response(JSON.stringify({ ok: true, result }), { status: 200 });
  });
  return { fetcher: fetcher as unknown as typeof fetch, requests };
}

describe("TelegramClaimGateway", () => {
  it("falls back to global fetch when Nest supplies no optional HTTP client", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "999:secret-token";
    const { fetcher, requests } = telegramFetch({});
    vi.stubGlobal("fetch", fetcher);

    await new TelegramClaimGateway(null).verifyChatAdministrator("club_channel", "123456");

    expect(requests).toHaveLength(3);
  });

  it("uses server Bot API calls and accepts channel creator with an admin bot", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "999:secret-token";
    const { fetcher, requests } = telegramFetch({});
    const result = await new TelegramClaimGateway(fetcher).verifyChatAdministrator("club_channel", "123456");

    expect(result).toEqual({
      chatId: "-1001234567890",
      handle: "club_channel",
      chatType: "channel",
      requesterUserId: "123456",
      requesterStatus: "creator",
    });
    expect(requests.map((request) => request.url.split("/").at(-1))).toEqual([
      "getChat", "getChatMember", "getChatMember",
    ]);
    expect(requests[1]?.payload).toEqual({ chat_id: "-1001234567890", user_id: "123456" });
  });

  it.each(["member", "left", "kicked"])("rejects a requester with status %s", async (status) => {
    process.env.TELEGRAM_BOT_TOKEN = "999:secret-token";
    const { fetcher } = telegramFetch({ requesterStatus: status });
    await expect(new TelegramClaimGateway(fetcher).verifyChatAdministrator("club_channel", "123456"))
      .rejects.toMatchObject({ status: 403 });
  });

  it("requires bot administrator access without asking for posting permissions", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "999:secret-token";
    const { fetcher, requests } = telegramFetch({ botStatus: "member" });
    await expect(new TelegramClaimGateway(fetcher).verifyChatAdministrator("club_channel", "123456"))
      .rejects.toMatchObject({ status: 400 });
    expect(JSON.stringify(requests)).not.toContain("can_post_messages");
  });

  it("rejects a substituted Telegram user ID", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "999:secret-token";
    const { fetcher } = telegramFetch({ requesterId: 777 });
    await expect(new TelegramClaimGateway(fetcher).verifyChatAdministrator("club_channel", "123456"))
      .rejects.toMatchObject({ status: 502 });
  });

  it("does not leak the bot token or Telegram response on API failure", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "999:very-secret-token";
    const fetcher = vi.fn(async () => new Response(JSON.stringify({
      ok: false,
      description: "private response with private data",
    }), { status: 500 }));
    const promise = new TelegramClaimGateway(fetcher as unknown as typeof fetch)
      .verifyChatAdministrator("club_channel", "123456");
    await expect(promise).rejects.toMatchObject({ status: 502 });
    const error = await promise.catch((value: unknown) => value);
    expect(JSON.stringify(error)).not.toContain("very-secret-token");
    expect(JSON.stringify(error)).not.toContain("private response");
  });

  it("supports stable numeric chat IDs for reverification", async () => {
    process.env.TELEGRAM_BOT_TOKEN = "999:secret-token";
    const { fetcher, requests } = telegramFetch({ requesterStatus: "administrator" });
    await new TelegramClaimGateway(fetcher).verifyChatAdministrator("-1001234567890", "123456");
    expect(requests[0]?.payload.chat_id).toBe("-1001234567890");
  });
});
