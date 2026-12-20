import { describe, expect, it } from "vitest";
import type { ImportedTripFields } from "../trips/trips.service.js";
import { matchRide, messageKey, type ExistingRide } from "./duplicate-match.js";

const start = new Date("2099-01-01T10:00:00Z");
const ride: ExistingRide = {
  id: "ride",
  url: "https://t.me/mskvelo/12",
  origin: null,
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
