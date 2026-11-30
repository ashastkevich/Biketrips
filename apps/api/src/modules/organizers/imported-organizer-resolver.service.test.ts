import { describe, expect, it, vi } from "vitest";
import type { Repository } from "typeorm";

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
  id: "source", cityId: "moscow", attributionMode: "mixed" as const, defaultOrganizerId: null,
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
  const organizers = (input.organizers ?? []).map((item) => ({ ...item }));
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
  });
  const organizerRepository = repository(organizers);
  const userRepository = repository<UserEntity>([]);
  const service = new ImportedOrganizerResolverService(
    organizerRepository as unknown as Repository<OrganizerEntity>,
    userRepository as unknown as Repository<UserEntity>,
    repository(input.aliases ?? []) as unknown as Repository<OrganizerAliasEntity>,
    repository(input.identities ?? []) as unknown as Repository<OrganizerExternalIdentityEntity>,
    repository(input.accounts ?? []) as unknown as Repository<TelegramAccountEntity>,
  );
  return { service, organizers, userRepository };
}

describe("ImportedOrganizerResolver golden import cases", () => {
  it("IMP-001 keeps a club and its leader as separate relations", async () => {
    const { service, organizers } = setup();
    const result = await service.resolve(source, { ...empty, organizations: [club], people: [leader] });
    expect(result.status).toBe("resolved");
    expect(result.leaders).toHaveLength(1);
    expect(result.leaderPersonOrganizerIds[0]).not.toBe(result.organizerId);
    expect(organizers.map((item) => item.kind).sort()).toEqual(["club", "person"]);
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
    const { service, organizers } = setup();
    const result = await service.resolve(source, { ...empty, people: [person], contacts: [{
      label: null, telegram: person.telegram, url: null, role: "questions", evidence: person.evidence,
    }] });
    expect(result).toMatchObject({ status: "unknown", organizerId: null, leaders: [] });
    expect(organizers).toHaveLength(0);
  });

  it("IMP-005 keeps a leader but does not infer organizer without explicit role", async () => {
    const { service } = setup();
    const result = await service.resolve(source, { ...empty, people: [leader, {
      ...leader, name: null, telegram: "signupbot", role: "registration",
    }] });
    expect(result).toMatchObject({ status: "unknown", organizerId: null });
    expect(result.leaders).toHaveLength(1);
  });

  it.each([
    ["IMP-006", "repost" as const],
    ["IMP-007", "own_announcement" as const],
  ])("%s does not inherit an organizer from a mixed source", async (_id, sourceUsage) => {
    const { service } = setup();
    const result = await service.resolve({ ...source, defaultOrganizerId: "channel" },
      { ...empty, sourceUsage });
    expect(result).toMatchObject({ status: "unknown", organizerId: null });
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
    expect(result).toMatchObject({ status: "needs_review", organizerId: null });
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
    expect(result.organizerId).toBeNull();
  });

  it("IMP-013 creates a club only from explicit attribution, not channel fallback", async () => {
    const { service, organizers } = setup();
    const result = await service.resolve(source, { ...empty, organizations: [club], sourceUsage: "repost" });
    expect(result.status).toBe("resolved");
    expect(organizers).toEqual([expect.objectContaining({ kind: "club", displayName: "Клуб X" })]);
  });

  it("IMP-014 does not select among multiple clubs", async () => {
    const { service, organizers } = setup();
    const result = await service.resolve(source, { ...empty, organizations: [club,
      { ...club, name: "Клуб Y", role: "co_organizer" }] });
    expect(result).toMatchObject({ status: "needs_review", organizerId: null });
    expect(organizers).toHaveLength(0);
  });

  it("IMP-015 ignores partner and mentioned clubs", async () => {
    const { service, organizers } = setup();
    const result = await service.resolve(source, { ...empty, organizations: [
      { ...club, role: "partner" }, { ...club, name: "Другой клуб", role: "mentioned" },
    ] });
    expect(result).toMatchObject({ status: "unknown", organizerId: null });
    expect(organizers).toHaveLength(0);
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
    const aliases = organizers.map((organizer) => ({
      organizerId: organizer.id!, kind: "telegram_username" as const,
      valueNormalized: normalizeName(organizer.telegramUsername!), validTo: null,
    }));
    const repeated = setup({ organizers, aliases });
    await repeated.service.resolve(source, { ...empty, people: [leader] });
    expect(repeated.organizers).toHaveLength(1);
  });
});
