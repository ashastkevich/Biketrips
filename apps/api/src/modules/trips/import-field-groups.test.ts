import { describe, expect, it } from "vitest";
import { compareImportGroups } from "./import-field-groups.js";

const original = {
  startAt: new Date("2099-05-01T10:00:00+03:00"),
  title: "Субботняя поездка",
  description: "Берём воду",
  startLocationName: "Парк",
  startLat: "55.750000",
  startLng: "37.600000",
  asphaltPercent: 70,
  unpavedPercent: 30,
};
const moved = { ...original, startAt: new Date("2099-05-01T11:00:00+03:00") };

describe("managed import field comparison", () => {
  it("only proposes a Telegram time change and preserves manual enrichment", () => {
    const local = { ...original, asphaltPercent: 80, unpavedPercent: 20, description: "Моя версия" };
    expect(compareImportGroups(local, moved, original)).toEqual([
      { group: "startAt", field: "startAt", conflict: false, clearsValue: false, value: moved.startAt },
    ]);
  });

  it("marks a conflicting time once, then respects keeping it on the site", () => {
    const local = { ...original, startAt: new Date("2099-05-01T10:30:00+03:00") };
    expect(compareImportGroups(local, moved, original)).toMatchObject([{ conflict: true }]);
    expect(compareImportGroups(local, moved, moved)).toEqual([]);
    expect(compareImportGroups(moved, moved, original)).toEqual([]);
  });

  it("decides the start location and coordinates together, flagging missing values", () => {
    const local = { ...original, startLat: "55.760000" };
    const incoming = { ...original, startLocationName: "Мост", startLat: null, startLng: null };
    expect(compareImportGroups(local, incoming, original)).toMatchObject([
      { group: "start", conflict: true, clearsValue: true },
      { group: "start", conflict: true, clearsValue: true },
      { group: "start", conflict: true, clearsValue: true },
    ]);
  });

  it("groups pace changes even when one side agrees on a manually changed boundary", () => {
    const current = { paceMin: 20, paceMax: 25 };
    const incoming = { paceMin: 20, paceMax: 28 };
    expect(compareImportGroups(current, incoming, { paceMin: 18, paceMax: 25 }))
      .toMatchObject([{ group: "pace", field: "paceMax", conflict: true }]);
  });

  it("ignores formatting, empty values and equivalent instants", () => {
    expect(compareImportGroups({ ...original, rules: null }, {
      ...original, rules: " ", description: "Берём воду\r\n", startAt: new Date("2099-05-01T07:00:00Z"),
    })).toEqual([]);
  });

  it("never proposes roles, links, limits or a file even on legacy rides without snapshots", () => {
    expect(compareImportGroups(original, {
      ...original, organizerId: "other", maxParticipants: 19, externalRegistrationUrl: "https://example.com",
      sourceUrl: "https://example.com/1", coverImage: "other",
    })).toEqual([]);
  });
});
