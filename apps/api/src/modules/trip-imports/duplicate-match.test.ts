import { describe, expect, it } from "vitest";
import type { ImportedTripFields } from "../trips/trips.service.js";
import { matchRide, messageKey, type ExistingRide } from "./duplicate-match.js";

const start = new Date("2099-01-01T10:00:00Z");
const ride: ExistingRide = {
  id: "ride",
  url: "https://t.me/mskvelo/12",
  origin: null,
  postedAt: new Date("2098-12-20T14:00:00Z"),
  text: "Ride to park",
  location: "Station",
  start,
  distance: 45,
  title: "Ride",
  club: "club",
  leaders: ["anna"],
  mode: "aggregator",
  locked: false,
  status: "published",
  route: null,
};
const fields = {
  title: "Ride",
  startAt: start,
  startLocationName: "Station",
  distanceKm: 45,
} as ImportedTripFields;
const post = {
  text: "<b>Ride</b> to park",
  postedAt: new Date("2098-12-20T13:00:00Z"),
  url: "https://t.me/rwbmoscow/45",
  organizerResolution: { organizerId: "club", leaderPersonOrganizerIds: ["anna"] },
  attributionStatus: "resolved",
  extraction: { trip: { attribution: { sourceUsage: "own_announcement" } } },
  forwardedFrom: null,
} satisfies Parameters<typeof matchRide>[0];

describe("cross-channel identity", () => {
  it("requires a message, never just a channel", () => {
    expect(messageKey("https://t.me/rwbmoscow")).toBeUndefined();
    expect(messageKey("https://t.me/s/RwbMoscow/45?single")).toBe("rwbmoscow/45");
  });
  it("promotes a matching own announcement, preserving human decisions", () => {
    expect(matchRide(post, fields, ride, "own_club")).toMatchObject({ automatic: true, promote: true });
    expect(matchRide(post, fields, { ...ride, locked: true }, "own_club")?.automatic).toBe(false);
  });
  it("promotes a corroborated earlier mixed-channel original over an aggregator", () => {
    expect(matchRide(post, fields, ride, "mixed")).toMatchObject({ automatic: true, promote: true });
    for (const change of [{ locked: true }, { club: "other" }, { leaders: ["bob"] },
      { origin: "https://t.me/other/34" }, { text: "Ride to park with a longer description" }]) {
      expect(matchRide(post, fields, { ...ride, ...change }, "mixed")?.automatic).toBe(false);
    }
  });

  it("requires evidence beyond publication order, time and distance for mixed channels", () => {
    expect(matchRide(post, fields, { ...ride, club: null, leaders: [] }, "mixed"))
      .toMatchObject({ promote: false, automatic: false });
    expect(matchRide({ ...post, attributionStatus: "unknown" }, fields, ride, "mixed"))
      .toMatchObject({ promote: false, automatic: false });
    for (const change of [
      { postedAt: ride.postedAt }, { postedAt: new Date(+ride.postedAt + 1) },
      { forwardedFrom: { name: "Aggregator", url: ride.url } },
      { extraction: { trip: { attribution: { sourceUsage: "repost" } } } },
    ]) {
      expect(matchRide({ ...post, ...change }, fields, ride, "mixed")?.promote).toBe(false);
    }
    expect(matchRide(post, fields, { ...ride, mode: "own_club" }, "mixed")?.promote).toBe(false);
    expect(matchRide(post, fields, { ...ride, mode: "mixed" }, "aggregator")?.promote).toBe(false);
  });

  it("sends contradictory clubs, leaders and distances to review", () => {
    for (const change of [{ club: "other" }, { leaders: ["bob"] }, { distance: 100 }]) {
      expect(matchRide(post, fields, { ...ride, ...change }, "own_club")?.automatic).toBe(false);
    }
  });
  it("does not collapse a different departure or infer authorship from a forward", () => {
    expect(
      matchRide(post, fields, { ...ride, start: new Date(+start + 3600000) }, "own_club")?.automatic
    ).toBe(false);
    expect(
      matchRide({ ...post, forwardedFrom: { name: "Other", url: null } }, fields, ride, "own_club")?.promote
    ).toBe(false);
  });
});

describe("edited announcements from another channel", () => {
  const text = "Зовите друзей на прогулку вдоль реки через старый парк до городской площади";
  const original = {
    ...post,
    text: "Сбор 11:45. Старт в 12:00. " + text + " По дороге будет остановка.",
    organizerResolution: null,
    attributionStatus: null,
  };
  const draft = {
    ...fields,
    startAt: new Date("2026-10-25T08:45:00Z"),
    title: "Воскресный выезд",
    distanceKm: null,
  };
  const copy = {
    ...ride,
    text,
    title: "Осенняя Москва",
    start: draft.startAt,
    club: null,
    leaders: [],
    distance: null,
  };
  it("finds shortened text with a completely different title without auto-linking", () => {
    expect(matchRide(original, draft, copy, "own_club")).toMatchObject({
      automatic: false,
      reasons: expect.arrayContaining(["Совпадают фрагменты анонса"]),
    });
  });
  it("uses a shortened title even without overlapping descriptions", () => {
    const matched = matchRide(
      { ...original, text: "Новый текст" },
      { ...draft, title: "Лёгкая велокатка по центру" },
      { ...copy, title: "Легкая велокатка по центру города" },
      "own_club"
    );
    expect(matched?.reasons).toContain("Похожие названия");
    expect(matched?.automatic).toBe(false);
  });
  it.each(["Сбор в 11:45. Старт в 12:00.", "11.45 — встреча. <b>Старт 12.00</b>"])(
    "distinguishes meeting from departure in %s",
    (prefix) => {
      const departure = new Date("2026-10-25T09:00:00Z");
      for (const reverse of [false, true]) {
        const match = matchRide(
          { ...original, text: prefix + " " + text },
          { ...draft, startAt: reverse ? departure : draft.startAt },
          { ...copy, start: reverse ? draft.startAt : departure },
          "own_club"
        );
        expect(match?.reasons).toContain("Время сбора и старта");
        expect(match?.automatic).toBe(false);
      }
    }
  );
  it.each(["Сбор 11:45", "Старт 11:45. Старт 12:00", "11:45, 12:00", "Сбор 11:45, старт 12:20"])(
    "ignores proximity alone for %s",
    (prefix) => {
      expect(
        matchRide(
          { ...original, text: prefix + " " + text },
          draft,
          { ...copy, start: new Date("2026-10-25T09:00:00Z") },
          "own_club"
        )
      ).toBeNull();
    }
  );
  it("ignores matching map links and separate dates", () => {
    const link = "https://example.org/a/b/c/d/e/f/g/h/i/j/k/l/m/n";
    expect(
      matchRide(
        { ...original, text: "Туда " + link },
        draft,
        { ...copy, text: "Обратно " + link },
        "own_club"
      )
    ).toBeNull();
    expect(
      matchRide(original, draft, { ...copy, start: new Date("2026-10-26T08:45:00Z") }, "own_club")
    ).toBeNull();
  });
});
