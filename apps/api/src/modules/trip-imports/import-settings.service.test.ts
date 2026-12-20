import { describe, it, expect, vi } from "vitest";
import { channelHandle, ImportSettingsService } from "./import-settings.service.js";

describe("Telegram source settings", () => {
  it.each([
    "@rwbmoscow",
    "rwbmoscow",
    "https://t.me/rwbmoscow/",
    "t.me/rwbmoscow",
    "https://t.me/s/rwbmoscow",
  ])("normalizes %s", (value) => {
    expect(channelHandle(value)).toBe("rwbmoscow");
  });
  it.each(["https://example.org/channel", "t.me/channel/12", "t.me/+private", "@a b", "../invalid"])(
    "rejects %s",
    (value) => {
      expect(() => channelHandle(value)).toThrow();
    }
  );
  it("checks a channel without model calls and previews without writes", async () => {
    const gateway = {
      fetchPosts: vi
        .fn()
        .mockResolvedValue([{ channel: "RideClub", url: "https://t.me/RideClub/1", text: "<b>Ride</b>" }]),
      extract: vi.fn().mockResolvedValue({ extraction: { kind: "other", kindReason: "Объявление" } }),
    };
    const service = new ImportSettingsService({} as never, gateway as never);
    expect(await service.preview("@rideclub", false)).toMatchObject([
      { result: "Канал доступен", excerpt: "Ride" },
    ]);
    expect(gateway.extract).not.toHaveBeenCalled();
    expect(await service.preview("@rideclub", true)).toMatchObject([{ result: "Объявление" }]);
    gateway.fetchPosts.mockResolvedValue([]);
    await expect(service.preview("unknown", false)).rejects.toMatchObject({ status: 400 });
  });
});
