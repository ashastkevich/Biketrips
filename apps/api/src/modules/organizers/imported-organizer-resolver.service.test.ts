import { describe, expect, it, vi } from "vitest";
import type { Repository } from "typeorm";

import type { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import type { OrganizerAliasEntity } from "../../infrastructure/database/entities/organizer-alias.entity.js";
import type { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import type { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import type { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import type { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import type { ExtractedAttribution } from "../trip-imports/trip-post-extraction.js";
import { ImportedOrganizerResolverService, normalizeName } from "./imported-organizer-resolver.service.js";

const empty: ExtractedAttribution = {
  organizations: [], people: [], contacts: [], sourceUsage: "unknown",
};
const source = {
  id: "source", cityId: "moscow", title: "Канал города", attributionMode: "mixed" as const,
  defaultOrganizerId: null, organizerId: "channel-profile", fallbackOrganizerId: null,
};
const channelProfile: Partial<OrganizerEntity> = {
  id: "channel-profile", kind: "channel", displayName: "Канал города", telegramUsername: "citychannel",
};
const club = {
  name: "Клуб X", role: "organizer" as const, telegram: null, url: null,
  evidence: "организует клуб X", confidence: "high" as const,
};
const leader = {
  name: "Анна", telegram: "anna", role: "leader" as const,
  evidence: "ведёт Анна", confidence: "high" as const,
};

function setup(input: {
  organizers?: Partial<OrganizerEntity>[];
  aliases?: Partial<OrganizerAliasEntity>[];
  identities?: Partial<OrganizerExternalIdentityEntity>[];
  accounts?: Partial<TelegramAccountEntity>[];
} = {}) {
  const organizers = [{ ...channelProfile }, ...(input.organizers ?? []).map((item) => ({ ...item }))];
  const repository = <T extends { id?: string }>(items: Partial<T>[]) => ({
    find: vi.fn(async () => items),
    findOne: vi.fn(async ({ where }: { where: Record<string, unknown> }) =>
      items.find((item) => Object.entries(where).every(([key, value]) =>
        (item as Record<string, unknown>)[key] === value)) ?? null),
    create: vi.fn((value: Partial<T>) => ({ ...value })),
    save: vi.fn(async (value: Partial<T>) => {
      const saved = { id: value.id ?? `created-${items.length + 1}`, ...value } as T;
      if (!value.id) items.push(saved);
      return saved;
    }),
    update: vi.fn(async () => ({ affected: 1 })),
  });
  const organizerRepository = repository(organizers);
  const userRepository = repository<UserEntity>([]);
  const sourceRepository = repository<ImportSourceEntity>([{ ...source } as Partial<ImportSourceEntity>]);
  sourceRepository.update.mockImplementation(async (...args: unknown[]) => {
    Object.assign((await sourceRepository.find())[0]!, args[1]);
    return { affected: 1 };
  });
  const service = new ImportedOrganizerResolverService(
    organizerRepository as unknown as Repository<OrganizerEntity>,
    userRepository as unknown as Repository<UserEntity>,
    repository(input.aliases ?? []) as unknown as Repository<OrganizerAliasEntity>,
    repository(input.identities ?? []) as unknown as Repository<OrganizerExternalIdentityEntity>,
    repository(input.accounts ?? []) as unknown as Repository<TelegramAccountEntity>,
    sourceRepository as unknown as Repository<ImportSourceEntity>,
  );
  const created = () => organizers.filter((item) => item.id !== channelProfile.id);
  return { service, organizers, created, userRepository, sourceRepository };
}

describe("ImportedOrganizerResolver golden import cases", () => {
  it("reuses the same person for a named organizer without a handle", async () => {
    const { service, created } = setup();
    const result = await service.resolve(source, { ...empty, people: [{ ...leader, role: "organizer", telegram: null }] });
    expect(result.leaderPersonOrganizerIds).toEqual([result.organizerId]);
    expect(created()).toHaveLength(1);
  });

  it("IMP-001 keeps a club and its leader as separate relations", async () => {
    const { service, created } = setup();
    const result = await service.resolve(source, { ...empty, organizations: [club], people: [leader] });
    expect(result.status).toBe("resolved");
    expect(result.leaders).toHaveLength(1);
    expect(result.leaderPersonOrganizerIds[0]).not.toBe(result.organizerId);
    expect(created().map((item) => item.kind).sort()).toEqual(["club", "person"]);
  });

  it("IMP-002 preserves every leader and only an organizer person is primary", async () => {
    const { service } = setup();
    const result = await service.resolve(source, { ...empty, people: [
      { ...leader, role: "organizer" }, { ...leader, name: "Иван", telegram: "ivan" },
    ] });
    expect(result.leaders).toEqual([
      expect.objectContaining({ isPrimary: true }), expect.objectContaining({ isPrimary: false }),
    ]);
  });

  it.each([
    ["IMP-003", { ...leader, role: "contact" as const }],
    ["IMP-004", { ...leader, telegram: "signupbot", role: "registration" as const }],
  ])("%s does not turn a contact into an organizer", async (_id, person) => {
    const { service, created } = setup();
    const result = await service.resolve(source, { ...empty, people: [person], contacts: [{
      label: null, telegram: person.telegram, url: null, role: "questions", evidence: person.evidence,
    }] });
    expect(result).toMatchObject({ status: "unknown", leaders: [] });
    // The chain still fills an organizer, but it is the channel's club, never the contact.
    expect(created()).toEqual([expect.objectContaining({ kind: "club", isClaimed: false })]);
    expect(result.organizerId).toBe(created()[0]!.id);
  });

  it("requires confirmation for an organizer named by an aggregator", async () => {
    const { service } = setup();
    const result = await service.resolve({ ...source, attributionMode: "aggregator" }, { ...empty, organizations: [club] });
    expect(result.status).toBe("needs_review");
    expect(result.reasons).toContain("aggregator_organizer_requires_review");
  });

  it("never promotes a leader from an aggregator to organizer", async () => {
    const { service } = setup();
    const result = await service.resolve({ ...source, attributionMode: "aggregator" }, { ...empty, people: [leader] });
    expect(result.status).toBe("needs_review");
    expect(result.organizerId).not.toBe(result.leaders[0]!.personOrganizerId);
  });

  it("IMP-005 makes the named leader the organizer when the post names nobody else", async () => {
    const { service } = setup();
    const result = await service.resolve(source, { ...empty, people: [leader, {
      ...leader, name: null, telegram: "signupbot", role: "registration",
    }] });
    expect(result).toMatchObject({ status: "resolved" });
    expect(result.leaders).toHaveLength(1);
    expect(result.organizerId).toBe(result.leaders[0]!.personOrganizerId);
    expect(result.reasons).toContain("organizer_from_post_leader");
  });

  it.each([
    ["IMP-006", "repost" as const],
    ["IMP-007", "own_announcement" as const],
  ])("%s does not inherit an organizer from a mixed source", async (_id, sourceUsage) => {
    const { service, created } = setup();
    const result = await service.resolve({ ...source, defaultOrganizerId: "club-default" },
      { ...empty, sourceUsage });
    expect(result.status).toBe("unknown");
    expect(result.organizerId).not.toBe("club-default");
    expect(result.organizerId).toBe(created()[0]!.id);
  });

  it("IMP-008 applies the configured own_club default", async () => {
    const { service } = setup();
    const result = await service.resolve({ ...source, attributionMode: "own_club", defaultOrganizerId: "club" },
      { ...empty, sourceUsage: "own_announcement" });
    expect(result).toMatchObject({ status: "resolved", organizerId: "club" });
  });

  it("IMP-009 lets an explicit club override the source default", async () => {
    const { service } = setup();
    const result = await service.resolve({ ...source, attributionMode: "own_club", defaultOrganizerId: "default" },
      { ...empty, organizations: [club], sourceUsage: "own_announcement" });
    expect(result.organizerId).not.toBe("default");
    expect(result.status).toBe("resolved");
  });

  it("IMP-010 sends same-name clubs to review instead of choosing", async () => {
    const { service } = setup({ organizers: [
      { id: "a", kind: "club", displayName: "Клуб X", cityId: "moscow" },
      { id: "b", kind: "club", displayName: "Клуб X", cityId: "moscow" },
    ] });
    const result = await service.resolve(source, { ...empty, organizations: [club] });
    expect(result.status).toBe("needs_review");
    expect(["a", "b"]).not.toContain(result.organizerId);
    expect(result.candidates).toHaveLength(2);
  });

  it("IMP-011 resolves a verified Telegram identity first", async () => {
    const { service } = setup({
      organizers: [{ id: "club", kind: "club", displayName: "Old name" }],
      identities: [{ organizerId: "club", provider: "telegram_channel", handle: "clubx", isVerified: true }],
    });
    const result = await service.resolve(source, { ...empty, organizations: [{ ...club, telegram: "@ClubX" }] });
    expect(result).toMatchObject({ status: "resolved", organizerId: "club" });
  });

  it("IMP-012 treats a changed unverified username as review", async () => {
    const { service } = setup({
      organizers: [{ id: "a", kind: "club", displayName: "Клуб X", cityId: "moscow" }],
      identities: [{ organizerId: "a", provider: "telegram_channel", handle: "newname", isVerified: false }],
    });
    const result = await service.resolve(source, { ...empty, organizations: [{ ...club, telegram: "newname" }] });
    expect(result.status).toBe("needs_review");
    expect(result.organizerId).not.toBe("a");
  });

  it("IMP-013 creates a club from explicit attribution, not from the channel", async () => {
    const { service, created } = setup();
    const result = await service.resolve(source, { ...empty, organizations: [club], sourceUsage: "repost" });
    expect(result.status).toBe("resolved");
    expect(created()).toEqual([expect.objectContaining({ kind: "club", displayName: "Клуб X" })]);
  });

  it("IMP-014 does not select among multiple clubs", async () => {
    const { service, created } = setup();
    const result = await service.resolve(source, { ...empty, organizations: [club,
      { ...club, name: "Клуб Y", role: "co_organizer" }] });
    expect(result.status).toBe("needs_review");
    expect(created()).toEqual([expect.objectContaining({ kind: "club", isClaimed: false })]);
    expect(result.organizerId).toBe(created()[0]!.id);
  });

  it("IMP-015 ignores partner and mentioned clubs", async () => {
    const { service, created } = setup();
    const result = await service.resolve(source, { ...empty, organizations: [
      { ...club, role: "partner" }, { ...club, name: "Другой клуб", role: "mentioned" },
    ] });
    expect(result.status).toBe("unknown");
    expect(created().map((item) => item.displayName)).not.toContain("Клуб X");
    expect(result.organizerId).toBe(created()[0]!.id);
  });

  it("IMP-016 reuses a profile without creating a membership", async () => {
    const { service, userRepository } = setup({
      organizers: [{ id: "person", kind: "person", userId: "user" }],
      accounts: [{ username: "anna", userId: "user" }],
    });
    const result = await service.resolve(source, { ...empty, people: [{ ...leader, role: "organizer" }] });
    expect(result.organizerId).toBe("person");
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it("IMP-017 returns public non-managing leader input", async () => {
    const { service } = setup();
    const result = await service.resolve(source, { ...empty, people: [leader] });
    expect(result.leaders[0]).toMatchObject({ isPrimary: false });
    expect(result.leaderPersonOrganizerIds).toHaveLength(1);
  });

  it("IMP-018 reuses an exact Telegram alias on repeated resolution", async () => {
    const { service, organizers } = setup();
    await service.resolve(source, { ...empty, people: [leader] });
    const aliases = organizers.filter((organizer) => organizer.telegramUsername).map((organizer) => ({
      organizerId: organizer.id!, kind: "telegram_username" as const,
      valueNormalized: normalizeName(organizer.telegramUsername!), validTo: null,
    }));
    const repeated = setup({ organizers: organizers.slice(1), aliases });
    await repeated.service.resolve(source, { ...empty, people: [leader] });
    expect(repeated.created()).toHaveLength(1);
  });

  it("IMP-025 takes the primary leader when several are named and no organizer is", async () => {
    const { service } = setup();
    const result = await service.resolve(source, { ...empty, people: [
      { ...leader, name: "Иван", telegram: "ivan" },
      { ...leader, role: "organizer" },
    ] });
    expect(result.status).toBe("resolved");
    expect(result.organizerId).toBe(
      result.leaders.find((item) => item.isPrimary)!.personOrganizerId,
    );
  });

  it("IMP-026 reuses one channel club candidate per source", async () => {
    const { service, created, sourceRepository } = setup();
    const first = await service.resolve(source, empty);
    expect(first.status).toBe("unknown");
    expect(created()).toHaveLength(1);
    expect(sourceRepository.update).toHaveBeenCalledWith(
      { id: source.id }, { fallbackOrganizerId: first.organizerId },
    );
    const second = await service.resolve(
      source, empty,
    );
    expect(second.organizerId).toBe(first.organizerId);
    expect(created()).toHaveLength(1);
  });

  it("IMP-028 never replaces an explicit but ambiguous club with a leader or the source", async () => {
    const { service } = setup({
      organizers: [
        { id: "a", kind: "club", displayName: "Клуб X", cityId: "moscow" },
        { id: "b", kind: "club", displayName: "Клуб X", cityId: "moscow" },
      ],
      accounts: [{ username: "anna", userId: "user" }],
    });
    const result = await service.resolve(
      { ...source, attributionMode: "own_club", defaultOrganizerId: "club-default" },
      { ...empty, organizations: [club], people: [leader], sourceUsage: "own_announcement" },
    );
    expect(result.status).toBe("needs_review");
    expect(result.organizerId).not.toBe("club-default");
    expect(result.leaders).toHaveLength(1);
    expect(result.organizerId).not.toBe(result.leaders[0]!.personOrganizerId);
    expect(result.reasons).toContain("ambiguous_attribution_channel_fallback");
  });
});
describe("linked club announcements", () => {
  const linked = { ...source, attributionMode: "own_club" as const, title: "Ракета",
    handle: "rocket_moscow", defaultOrganizerId: "rocket" };
  const rocket = { kind: "club" as const, id: "rocket", displayName: "Rocket", cityId: source.cityId };
  const own = { ...empty, sourceUsage: "own_announcement" as const };

  it.each([
    ["Ракета", null], ["Rocket", null], ["Rocket Moscow", null], ["Ракета (Rocket)", null],
    ["Ракетный велоклуб", "https://t.me/ROCKET_MOSCOW"],
  ])("reuses the linked profile for %s on import and in moderation", async (name, telegram) => {
    const { service, userRepository } = setup({ organizers: [rocket] });
    const data = { ...own, organizations: [{ ...club, name: name!, telegram }] };
    expect(await service.resolve(linked, data)).toMatchObject({ organizerId: rocket.id, status: "resolved" });
    expect(await service.describeAttributionOptions(data, source.cityId, linked))
      .toMatchObject([{ organizerId: rocket.id }]);
    expect(await service.profileForOption(data, "organization:0", source.cityId, linked))
      .toMatchObject({ id: rocket.id });
    expect(userRepository.save).not.toHaveBeenCalled();
  });

  it("does not create a named club when the announcement type is unclear", async () => {
    const { service, created } = setup({ organizers: [rocket] });
    const data = { ...empty, organizations: [{ ...club, name: "Ракетный велоклуб" }] };
    const result = await service.resolve(linked, data);
    expect(result.status).toBe("needs_review");
    expect(created().some(o => o.displayName === "Ракетный велоклуб")).toBe(false);
    expect(await service.resolve(linked, {
      ...empty, organizations: [{ ...club, url: "https://t.me/rocket_moscow" }],
    })).toMatchObject({ status: "resolved", organizerId: rocket.id });
  });

  it("preserves a verified guest and its leaders", async () => {
    const { service } = setup({
      organizers: [rocket, { kind: "club", id: "guest", displayName: "Guest" }],
      identities: [{ provider: "telegram_channel", handle: "guest", isVerified: true, organizerId: "guest" }],
    });
    const data = { ...own, organizations: [{ ...club, telegram: "@guest" }], people: [leader] };
    expect(await service.resolve(linked, data)).toMatchObject({
      organizerId: "guest", status: "resolved", leaders: [{ isPrimary: false }],
    });
  });

  it("keeps an uncertain club in review without creating a named duplicate", async () => {
    const { service, created } = setup({ organizers: [rocket] });
    const data = { ...own, organizations: [{ ...club, name: "Ракета", telegram: "@another" }] };
    const first = await service.resolve(linked, data);
    const second = await service.resolve(linked, data);
    expect(first.status).toBe("needs_review");
    expect(first.organizerId).not.toBe(rocket.id);
    expect(first.organizerId).toBe(second.organizerId);
    expect(created().filter(o => o.telegramUsername === "another" || o.displayName === "Ракета")).toEqual([]);
  });

  it("does not inherit the linked club for reposts", async () => {
    const { service } = setup({ organizers: [rocket] });
    const data = { ...empty, sourceUsage: "repost" as const, organizations: [club] };
    expect((await service.resolve(linked, data)).organizerId).not.toBe(rocket.id);
  });
});
