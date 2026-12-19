import { describe, expect, it } from "vitest";
import type { TripDetail, TripLeader, TripOrganizer } from "@biketrips/domain";

import { describeAttributionEditor, describeImportSource, describeTripLeaders, describeTripOrganizer } from "./import-source";

type SourceInput = Pick<TripDetail, "importSource" | "sourceUrl">;

function organizer(input: Partial<TripOrganizer> = {}): TripOrganizer {
  return {
    id: "organizer-1",
    displayName: "Велоклуб Поток",
    isVerified: false,
    kind: "club",
    contactUrl: null,
    ...input,
  };
}

function leader(input: Partial<TripLeader> = {}): TripLeader {
  return {
    id: "leader-1",
    personOrganizerId: "person-1",
    displayName: "Анна",
    avatarUrl: null,
    isPrimary: false,
    isPublic: true,
    canManage: false,
    status: "active",
    acceptedAt: null,
    ...input,
  };
}

describe("import source display", () => {
  it("reads the channel from the import source, not from the organizer", () => {
    const trip: SourceInput = {
      importSource: { handle: "mskvelo", title: "Москва Вело", url: "https://t.me/mskvelo" },
      sourceUrl: "https://t.me/mskvelo/19663",
    };

    expect(describeImportSource(trip)).toEqual({
      channelName: "Москва Вело",
      channelUrl: "https://t.me/mskvelo",
      postUrl: "https://t.me/mskvelo/19663",
    });
  });

  it("keeps the post link when the source channel is unknown", () => {
    expect(describeImportSource({ importSource: null, sourceUrl: "https://t.me/x/1" })).toEqual({
      channelName: null,
      channelUrl: null,
      postUrl: "https://t.me/x/1",
    });
  });

  it("never presents a club organizer as the source channel", () => {
    const view = describeTripOrganizer(organizer());
    expect(view).toMatchObject({ displayName: "Велоклуб Поток", kindLabel: "клуб" });
    expect(describeImportSource({ importSource: null, sourceUrl: null }).channelName).toBeNull();
  });

  it("labels a person organizer and falls back when there is none", () => {
    expect(describeTripOrganizer(organizer({ kind: "person", displayName: "Анна" })).kindLabel)
      .toBe("частный организатор");
    expect(describeTripOrganizer(null)).toMatchObject({ id: null, displayName: "Не указано" });
  });

  it("lists public active leaders with the primary first", () => {
    const leaders = [
      leader({ id: "l1", personOrganizerId: "p1", displayName: "Иван" }),
      leader({ id: "l2", personOrganizerId: "p2", displayName: "Анна", isPrimary: true }),
      leader({ id: "l3", personOrganizerId: "p3", displayName: "Скрытый", isPublic: false }),
      leader({ id: "l4", personOrganizerId: "p4", displayName: "Отозванный", status: "revoked" }),
    ];

    expect(describeTripLeaders(leaders)).toEqual([
      { id: "p2", displayName: "Анна", isPrimary: true },
      { id: "p1", displayName: "Иван", isPrimary: false },
    ]);
  });

  it("does not reorder the caller's array", () => {
    const leaders = [leader({ id: "l1" }), leader({ id: "l2", isPrimary: true })];
    describeTripLeaders(leaders);
    expect(leaders.map((item) => item.id)).toEqual(["l1", "l2"]);
  });
});

describe("moderation acting-parties editor", () => {
  const editor = {
    postId: "post-1",
    status: "unknown" as const,
    reviewedAt: null,
    options: [
      { ref: "organization:0" as const, kind: "club" as const, displayName: "Велоклуб Тест",
        telegram: "testclub", role: "organizer", isContact: false, organizerId: "club-1" },
      { ref: "person:0" as const, kind: "person" as const, displayName: "Анна",
        telegram: "anna", role: "leader", isContact: false, organizerId: "person-1" },
      { ref: "person:1" as const, kind: "person" as const, displayName: "Витя Сталь",
        telegram: "vitya", role: "contact", isContact: true, organizerId: null },
    ],
    registrationUrls: [{ url: "https://t.me/anna", label: "Вопросы" }],
  };

  it("preselects the current organizer and leaders so an untouched save changes nothing", () => {
    const view = describeAttributionEditor({
      organizer: organizer({ id: "club-1", kind: "club" }),
      leaders: [
        leader({ personOrganizerId: "person-1", isPrimary: true }),
        leader({ id: "l2", personOrganizerId: "person-2" }),
      ],
      attributionEditor: editor,
    });

    expect(view).toMatchObject({
      postId: "post-1",
      organizerRef: "organization:0",
      leaderRefs: ["person:0"],
      primaryLeaderRef: "person:0",
    });
  });

  it("labels every option with its role and offers only people as leaders", () => {
    const view = describeAttributionEditor({
      organizer: null, leaders: [], attributionEditor: editor,
    });

    expect(view!.options.map((option) => option.label)).toEqual([
      "Велоклуб Тест · клуб · организатор",
      "Анна · ведущий",
      "Витя Сталь · контакт",
    ]);
    expect(view!.personOptions.map((option) => option.ref)).toEqual(["person:0", "person:1"]);
    expect(view!.organizerRef).toBe("");
  });

  it("returns nothing when the trip has no parsed post", () => {
    expect(describeAttributionEditor({ organizer: null, leaders: [], attributionEditor: null })).toBeNull();
  });
});