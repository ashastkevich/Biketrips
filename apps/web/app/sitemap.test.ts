import { describe, expect, it, vi } from "vitest";

vi.mock("./lib/api", () => ({
  getPublicTrips: vi.fn(async () => ({
    data: [
      { id: "trip-3", slug: "old-ride", organizerId: "missing-slug", cityId: "city-moscow" },
      { id: "trip-1", slug: "evening-ride", organizerId: "organizer-1", organizerSlug: "velo-klub", cityId: "city-moscow" },
      { id: "trip-2", slug: "morning-ride", organizerId: "organizer-1", organizerSlug: "velo-klub", cityId: "city-moscow" },
    ],
    source: "api",
  })),
  getCities: vi.fn(async () => ({
    data: [
      { id: "city-moscow", slug: "moscow", name: "Москва" },
      { id: "city-spb", slug: "saint-petersburg", name: "Санкт-Петербург" },
    ],
    source: "api",
  })),
}));

import { getPublicTrips } from "./lib/api";
import robots from "./robots";
import sitemap from "./sitemap";

describe("sitemap", () => {
  it("lists non-empty city catalogs, public trips, their organizers and legal documents", async () => {
    const urls = (await sitemap()).map((entry) => entry.url);

    expect(urls[0]).toBe("https://biketrips.ru/");
    expect(urls).toContain("https://biketrips.ru/velopoezdki/moskva");
    expect(urls).not.toContain("https://biketrips.ru/velopoezdki/saint-petersburg");
    expect(urls).toContain("https://biketrips.ru/trips/evening-ride");
    expect(urls.filter((url) => url.includes("/organizers/"))).toEqual(["https://biketrips.ru/organizers/velo-klub"]);
    expect(urls).toContain("https://biketrips.ru/legal/privacy");
  });

  it("does not turn an API outage into an empty sitemap", async () => {
    vi.mocked(getPublicTrips).mockRejectedValueOnce(new Error("API unavailable"));

    await expect(sitemap()).rejects.toThrow("API unavailable");
  });
});

describe("robots", () => {
  it("points to the sitemap and hides private sections", () => {
    const result = robots();
    const rules = Array.isArray(result.rules) ? result.rules[0] : result.rules;

    expect(result.sitemap).toBe("https://biketrips.ru/sitemap.xml");
    expect(rules?.disallow).toEqual(expect.arrayContaining(["/api/", "/profile", "/trips/*/edit"]));
    expect(rules?.allow).toEqual(expect.arrayContaining(["/", "/api/trips/*/cover-image"]));
  });
});
