import { BadRequestException, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { AttributionOption, AttributionOptionRef, OrganizerResolution, ResolutionCandidate } from "@biketrips/domain";
import { IsNull, Repository } from "typeorm";

import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { OrganizerAliasEntity } from "../../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import type { ExtractedAttribution } from "../trip-imports/trip-post-extraction.js";
import { normalizeTelegramUsername } from "./imported-organizers.service.js";

export const organizerResolutionAlgorithmVersion = "import-attribution-v3";
type AttributionOrganization = ExtractedAttribution["organizations"][number];
type AttributionPerson = ExtractedAttribution["people"][number];

type ClubSource = Pick<ImportSourceEntity, "title" | "attributionMode" | "defaultOrganizerId"> &
  Partial<Pick<ImportSourceEntity, "handle">>;
type ResolverSource = ClubSource & Pick<ImportSourceEntity, "id" | "cityId" | "organizerId" | "fallbackOrganizerId">;

function linkedSource(source: ClubSource | null, attribution: ExtractedAttribution) {
  if (source?.attributionMode !== "own_club" || !source.defaultOrganizerId) return null;
  return { ...source, defaultOrganizerId: source.defaultOrganizerId, usage: attribution.sourceUsage };
}

function clubName(value: string) {
  return normalizeName(value.replace(/^(?:анонсы|велоклуб|клуб)\s+/iu, "").replace(/[()]/g, ""));
}

/** Deterministic attribution: extraction supplies evidence, never access rights. */
@Injectable()
export class ImportedOrganizerResolverService {
  constructor(
    @InjectRepository(OrganizerEntity) private readonly organizers: Repository<OrganizerEntity>,
    @InjectRepository(UserEntity) private readonly users: Repository<UserEntity>,
    @InjectRepository(OrganizerAliasEntity) private readonly aliases: Repository<OrganizerAliasEntity>,
    @InjectRepository(OrganizerExternalIdentityEntity)
    private readonly identities: Repository<OrganizerExternalIdentityEntity>,
    @InjectRepository(TelegramAccountEntity) private readonly accounts: Repository<TelegramAccountEntity>,
    @InjectRepository(ImportSourceEntity) private readonly sources: Repository<ImportSourceEntity>,
  ) {}

  async resolve(
    source: ResolverSource,
    attribution: ExtractedAttribution,
  ): Promise<OrganizerResolution> {
    const [organizers, aliases, identities, accounts] = await Promise.all([
      this.organizers.find({ where: { archivedAt: IsNull() } }),
      this.aliases.find({ where: { validTo: IsNull() } }),
      this.identities.find(),
      this.accounts.find(),
    ]);
    const candidates: ResolutionCandidate[] = [];
    const reasons: string[] = [];
    const explicitOrganizations = attribution.organizations.filter((organization) =>
      organization.role === "organizer" || organization.role === "co_organizer");
    const explicitPeople = attribution.people.filter((person) => person.role === "organizer");
    let organizerId: string | null = null;
    let status: OrganizerResolution["status"] = "unknown";

    const binding = linkedSource(source, attribution);
    if (explicitOrganizations.length > 1) {
      status = "needs_review";
      reasons.push("multiple_explicit_organizations");
      for (const organization of explicitOrganizations) {
        candidates.push(...this.matchClub(organization, source.cityId, organizers, aliases, identities, binding));
      }
    } else if (explicitOrganizations.length === 1) {
      const organization = explicitOrganizations[0]!;
      const matches = this.matchClub(organization, source.cityId, organizers, aliases, identities, binding);
      candidates.push(...matches);
      const ids = unique(matches.map((candidate) => candidate.organizerId));
      if (ids.length === 1 && !matches.some((candidate) => candidate.matchedBy === "name_city")) {
        organizerId = ids[0]!;
        status = "resolved";
        reasons.push(matches.some((m) => m.matchedBy === "source_default")
          ? "verified_source_default_rule" : "explicit_organization_identity_or_alias");
      } else if (ids.length > 1) {
        status = "needs_review";
        reasons.push("ambiguous_organization_candidates");
      } else if (ids.length === 1) {
        status = "needs_review";
        reasons.push("organization_name_requires_review");
      } else if (binding && (binding.usage === "own_announcement" || binding.usage === "unknown") &&
        organizers.some((o) => o.id === binding.defaultOrganizerId && o.kind === "club" && !o.mergedIntoOrganizerId)) {
        // An unfamiliar name may be a variant of the linked club or a guest organizer.
        // Leave the choice to moderation instead of registering another club.
        status = "needs_review";
        reasons.push("organization_name_requires_review");
        candidates.push(...candidatesFor([binding.defaultOrganizerId], organizers, "source_default", organization.evidence));
      } else if (organization.confidence === "low") {
        status = "needs_review";
        reasons.push("low_confidence_explicit_organization");
      } else {
        organizerId = (await this.createPlaceholder({
          kind: "club",
          displayName: organization.name.trim(),
          telegramUsername: normalizeTelegramUsername(organization.telegram),
          cityId: source.cityId,
        })).id;
        status = "resolved";
        reasons.push("explicit_organization_created_without_access");
      }
    } else if (explicitPeople.length === 1) {
      const person = explicitPeople[0]!;
      organizerId = (await this.resolvePerson(person, organizers, aliases, accounts)).id;
      status = "resolved";
      reasons.push("explicit_person_organizer_without_membership");
    } else if (explicitPeople.length > 1) {
      status = "needs_review";
      reasons.push("multiple_explicit_person_organizers");
    } else if (source.attributionMode === "own_club" && attribution.sourceUsage === "own_announcement") {
      organizerId = source.defaultOrganizerId;
      status = organizerId ? "resolved" : "needs_review";
      reasons.push(organizerId ? "verified_source_default_rule" : "own_club_default_missing");
    } else {
      reasons.push("no_explicit_organizer");
    }

    const leaders: OrganizerResolution["leaders"] = [];
    const seenPeople = new Set<string>();
    for (const person of attribution.people) {
      if (!["organizer", "leader", "co_leader"].includes(person.role)) continue;
      const key = normalizeTelegramUsername(person.telegram) ?? normalizeName(person.name ?? "");
      if (!key || seenPeople.has(key)) continue;
      seenPeople.add(key);
      const resolved = person === explicitPeople[0] && explicitPeople.length === 1 && !explicitOrganizations.length && organizerId
        ? { id: organizerId }
        : await this.resolvePerson(person, organizers, aliases, accounts);
      leaders.push({ personOrganizerId: resolved.id, isPrimary: person.role === "organizer" });
    }

    if (!organizerId) {
      const filled = await this.fillOrganizerFromChain(source, leaders, reasons, {
        hasExplicitAttribution: explicitOrganizations.length > 0 || explicitPeople.length > 0,
      });
      organizerId = filled.organizerId;
      if (filled.confirmed) status = "resolved";
      else if (source.attributionMode === "aggregator") status = "needs_review";
    }

    if (status === "resolved" && source.attributionMode === "aggregator") {
      status = "needs_review";
      reasons.push("aggregator_organizer_requires_review");
    }
    if (status === "needs_review") {
      console.info(JSON.stringify({ level: "info", event: "import.attribution_needs_review", sourceId: source.id, reasons, algorithmVersion: organizerResolutionAlgorithmVersion }));
    }
    return {
      status,
      organizerId,
      leaders,
      leaderPersonOrganizerIds: leaders.map((leader) => leader.personOrganizerId),
      candidates: deduplicateCandidates(candidates),
      reasons,
      algorithmVersion: organizerResolutionAlgorithmVersion,
    };
  }

  /**
   * PRD 13.5: every trip has an organizer. When the post names nobody we take the source's
   * verified rule, then a named leader, then the channel's own club candidate. An explicit
   * but ambiguous club/person is never overwritten by the source or by a leader: such a post
   * goes straight to the channel candidate and stays in review.
   */
  private async fillOrganizerFromChain(
    source: Pick<ImportSourceEntity,
      "id" | "cityId" | "title" | "attributionMode" | "defaultOrganizerId" | "organizerId" | "fallbackOrganizerId">,
    leaders: OrganizerResolution["leaders"],
    reasons: string[],
    context: { hasExplicitAttribution: boolean },
  ): Promise<{ organizerId: string; confirmed: boolean }> {
    if (!context.hasExplicitAttribution) {
      const leader = leaders.find((item) => item.isPrimary) ?? leaders[0];
      if (leader && source.attributionMode !== "aggregator") {
        reasons.push("organizer_from_post_leader");
        return { organizerId: leader.personOrganizerId, confirmed: true };
      }
    }
    if (leaders.length && source.attributionMode === "aggregator") reasons.push("leader_requires_review");
    reasons.push(context.hasExplicitAttribution
      ? "ambiguous_attribution_channel_fallback"
      : "no_explicit_organizer_channel_fallback");
    return { organizerId: (await this.resolveChannelCandidate(source)).id, confirmed: false };
  }

  /** One unclaimed club per source, reused; it carries no owner, membership or verification. */
  private async resolveChannelCandidate(
    source: ResolverSource,
  ): Promise<OrganizerEntity> {
    const fallbackId = source.fallbackOrganizerId ??
      (await this.sources.findOne({ where: { id: source.id } }))?.fallbackOrganizerId;
    if (fallbackId) {
      const existing = await this.organizers.findOne({ where: { id: fallbackId } });
      if (existing && !existing.archivedAt && !existing.isClaimed) return existing;
    }
    const channel = await this.organizers.findOne({ where: { id: source.organizerId } });
    const candidate = await this.createPlaceholder({
      kind: "club",
      displayName: source.attributionMode === "own_club" && source.defaultOrganizerId
        ? "Организатор не определён · " + source.title
        : source.title?.trim() || channel?.displayName || "Канал-источник",
      // The handle stays on the legacy channel profile; copying it here would merge the two.
      telegramUsername: null,
      cityId: source.cityId,
    });
    await this.sources.update({ id: source.id }, { fallbackOrganizerId: candidate.id });
    return candidate;
  }

  /**
   * Everything the post names, for the moderation editor. Read-only: it never creates a
   * profile, it only reports which option already matches one the site knows.
   */
  async describeAttributionOptions(
    attribution: ExtractedAttribution,
    cityId: string | null = null,
    source: ClubSource | null = null,
  ): Promise<AttributionOption[]> {
    const [organizers, aliases, identities, accounts] = await Promise.all([
      this.organizers.find({ where: { archivedAt: IsNull() } }),
      this.aliases.find({ where: { validTo: IsNull() } }),
      this.identities.find(),
      this.accounts.find(),
    ]);
    const options: AttributionOption[] = [];
    const seen = new Map<string, number>();
    const push = (option: AttributionOption) => {
      const key = `${option.kind}:${option.telegram ?? normalizeName(option.displayName)}`;
      const existing = seen.get(key);
      // The same person is often both a leader and a contact: keep the responsible role.
      if (existing !== undefined) {
        if (options[existing]!.isContact && !option.isContact) options[existing] = option;
        return;
      }
      seen.set(key, options.length);
      options.push(option);
    };

    attribution.organizations.forEach((organization, index) => {
      const telegram = normalizeTelegramUsername(organization.telegram);
      const matches = this.matchClub(
        organization, cityId, organizers, aliases, identities, linkedSource(source, attribution),
      );
      const ids = unique(matches.map((candidate) => candidate.organizerId));
      push({
        ref: `organization:${index}`,
        kind: "club",
        displayName: organization.name.trim(),
        telegram,
        role: organization.role,
        isContact: !["organizer", "co_organizer"].includes(organization.role),
        organizerId: ids.length === 1 ? ids[0]! : null,
      });
    });

    attribution.people.forEach((person, index) => {
      const telegram = normalizeTelegramUsername(person.telegram);
      push({
        ref: `person:${index}`,
        kind: "person",
        displayName: person.name?.trim() || (telegram ? `@${telegram}` : "Без имени"),
        telegram,
        role: person.role,
        isContact: ["contact", "registration"].includes(person.role),
        organizerId: this.findPersonProfile(person, organizers, aliases, accounts)?.id ?? null,
      });
    });

    attribution.contacts.forEach((contact, index) => {
      const telegram = normalizeTelegramUsername(contact.telegram);
      const displayName = contact.label?.trim() || (telegram ? `@${telegram}` : contact.url) || "Контакт";
      push({
        ref: `contact:${index}`,
        kind: "person",
        displayName,
        telegram,
        role: contact.role,
        isContact: true,
        organizerId: telegram
          ? (this.findPersonProfile({ name: contact.label, telegram, role: "contact" } as AttributionPerson,
              organizers, aliases, accounts)?.id ?? null)
          : null,
      });
    });

    const slugs = new Map(organizers.map(profile => [profile.id, profile.publicSlug]));
    for (const option of options) {
      const slug = option.organizerId && slugs.get(option.organizerId);
      if (slug) option.organizerSlug = slug;
    }
    return options;
  }

  /** The profile a named person already has, or null. Never creates one. */
  private findPersonProfile(
    person: AttributionPerson,
    organizers: OrganizerEntity[],
    aliases: OrganizerAliasEntity[],
    accounts: TelegramAccountEntity[],
  ): OrganizerEntity | null {
    const telegram = normalizeTelegramUsername(person.telegram);
    const people = organizers.filter((organizer) => organizer.kind === "person");
    const account = telegram
      ? accounts.find((candidate) => candidate.username?.toLowerCase() === telegram)
      : undefined;
    if (account) {
      const own = people.find((organizer) => organizer.userId === account.userId);
      if (own) return own;
    }
    const byUsername = telegram
      ? people.find((organizer) => organizer.telegramUsername === telegram)
      : undefined;
    if (byUsername) return byUsername;
    const aliasValues = new Set([telegram, normalizeName(person.name ?? "")].filter(Boolean));
    const aliasIds = unique(aliases.filter((alias) => aliasValues.has(alias.valueNormalized))
      .map((alias) => alias.organizerId));
    const aliasMatches = people.filter((organizer) => aliasIds.includes(organizer.id));
    return aliasMatches.length === 1 ? aliasMatches[0]! : null;
  }

  /**
   * The profile behind a moderator's explicit choice. Unlike automatic resolution this may
   * create a profile for any named party, including a contact: the decision is a human's.
   */
  async profileForOption(
    attribution: ExtractedAttribution,
    ref: AttributionOptionRef,
    cityId: string | null,
    source: ClubSource | null = null,
  ): Promise<OrganizerEntity> {
    const [group, rawIndex] = ref.split(":");
    const index = Number(rawIndex);
    if (group === "profile") {
      const existing = await this.organizers.findOne({ where: { id: rawIndex! } });
      if (!existing || existing.archivedAt || existing.kind === "channel") {
        throw new BadRequestException("Unknown organizer profile");
      }
      return existing;
    }
    const [organizers, aliases, identities, accounts] = await Promise.all([
      this.organizers.find({ where: { archivedAt: IsNull() } }),
      this.aliases.find({ where: { validTo: IsNull() } }),
      this.identities.find(),
      this.accounts.find(),
    ]);
    if (group === "organization") {
      const organization = attribution.organizations[index];
      if (!organization) throw new BadRequestException("Unknown organization in the post");
      const matches = this.matchClub(
        organization, cityId, organizers, aliases, identities, linkedSource(source, attribution),
      );
      const ids = unique(matches.map((candidate) => candidate.organizerId));
      const existing = ids.length === 1
        ? organizers.find((organizer) => organizer.id === ids[0])
        : undefined;
      if (existing) return existing;
      return this.createPlaceholder({
        kind: "club",
        displayName: organization.name.trim(),
        telegramUsername: normalizeTelegramUsername(organization.telegram),
        cityId: cityId ?? undefined,
      });
    }
    const person = group === "person"
      ? attribution.people[index]
      : group === "contact"
        ? attribution.contacts[index] && {
            name: attribution.contacts[index]!.label,
            telegram: attribution.contacts[index]!.telegram,
            role: "contact" as const,
            evidence: attribution.contacts[index]!.evidence,
            confidence: "high" as const,
          }
        : undefined;
    if (!person) throw new BadRequestException("Unknown person in the post");
    return this.resolvePerson(person, organizers, aliases, accounts);
  }

  private matchClub(
    organization: AttributionOrganization,
    cityId: string | null,
    organizers: OrganizerEntity[],
    aliases: OrganizerAliasEntity[],
    identities: OrganizerExternalIdentityEntity[],
    binding: ReturnType<typeof linkedSource>,
  ): ResolutionCandidate[] {
    const clubs = organizers.filter((organizer) => organizer.kind === "club" && !organizer.mergedIntoOrganizerId);
    const telegram = normalizeTelegramUsername(organization.telegram) ??
      (organization.url && /^(?:https?:\/\/)?t\.me\//i.test(organization.url)
        ? normalizeTelegramUsername(organization.url) : null);
    if (telegram) {
      const verified = identities.filter((identity) =>
        identity.provider === "telegram_channel" && identity.isVerified &&
        identity.handle?.toLowerCase() === telegram);
      if (verified.length > 0) return candidatesFor(verified.map((identity) => identity.organizerId), clubs,
        "external_identity", organization.evidence);
    }
    const aliasValues = new Set([normalizeName(organization.name), telegram].filter(Boolean));
    const matchedAliases = aliases.filter((alias) =>
      aliasValues.has(alias.valueNormalized) && clubs.some((club) => club.id === alias.organizerId));
    if (matchedAliases.length > 0) {
      return candidatesFor(unique(matchedAliases.map((alias) => alias.organizerId)), clubs,
        "alias", organization.evidence);
    }
    const name = normalizeName(organization.name);
    const named = clubs.filter((club) =>
      normalizeName(club.displayName) === name && (!club.cityId || club.cityId === cityId));
    const linked = binding && clubs.find((club) => club.id === binding.defaultOrganizerId);
    if (linked && !named.some((club) => club.id !== linked.id)) {
      const handles = [normalizeTelegramUsername(binding.handle), normalizeTelegramUsername(linked.telegramUsername)];
      const names = [linked.displayName, binding.title, binding.handle ?? ""].map(clubName).filter(Boolean);
      const label = clubName(organization.name);
      // Some posts give both the channel title and the club name, e.g. Ракета (Rocket).
      const matchesName = names.includes(label) ||
        label === clubName(binding.title) + clubName(linked.displayName) ||
        label === clubName(linked.displayName) + clubName(binding.title);
      if (telegram ? handles.includes(telegram) : matchesName) {
        // A repost can explicitly name the channel, but a similar name alone is not proof.
        const certain = telegram || binding.usage === "own_announcement";
        return candidatesFor([linked.id], clubs, certain ? "source_default" : "name_city", organization.evidence);
      }
    }
    return candidatesFor(named.map((club) => club.id), clubs, "name_city", organization.evidence);
  }

  private async resolvePerson(
    person: AttributionPerson,
    organizers: OrganizerEntity[],
    aliases: OrganizerAliasEntity[],
    accounts: TelegramAccountEntity[],
  ): Promise<OrganizerEntity> {
    const telegram = normalizeTelegramUsername(person.telegram);
    const people = organizers.filter((organizer) => organizer.kind === "person");
    const account = telegram ? accounts.find((candidate) =>
      candidate.username?.toLowerCase() === telegram) : undefined;
    if (account) {
      const own = people.find((organizer) => organizer.userId === account.userId);
      if (own) return own;
    }
    const existing = people.find((organizer) => organizer.telegramUsername === telegram && telegram);
    if (existing) return existing;
    const aliasValues = new Set([telegram, normalizeName(person.name ?? "")].filter(Boolean));
    const aliasIds = unique(aliases.filter((alias) => aliasValues.has(alias.valueNormalized))
      .map((alias) => alias.organizerId));
    const aliasMatches = people.filter((organizer) => aliasIds.includes(organizer.id));
    if (aliasMatches.length === 1) return aliasMatches[0]!;
    const usernameBelongsToOtherKind = organizers.some((organizer) =>
      organizer.kind !== "person" && organizer.telegramUsername === telegram && telegram);
    return this.createPlaceholder({
      kind: "person",
      displayName: person.name?.trim() || (telegram ? `@${telegram}` : "Ведущий поездки"),
      // Never merge a person with a legacy channel merely because the handle matches.
      telegramUsername: usernameBelongsToOtherKind ? null : telegram,
    });
  }

  private async createPlaceholder(
    profile: Pick<OrganizerEntity, "kind" | "displayName" | "telegramUsername"> & { cityId?: string },
  ): Promise<OrganizerEntity> {
    if (profile.telegramUsername) {
      const existing = await this.organizers.findOne({
        where: { telegramUsername: profile.telegramUsername },
      });
      if (existing?.kind === profile.kind && !existing.archivedAt && !existing.mergedIntoOrganizerId) return existing;
      if (existing) profile = { ...profile, telegramUsername: null };
    }
    // Placeholder users are an implementation detail of the legacy schema, not members.
    const user = await this.users.save(this.users.create({ name: profile.displayName, role: "user" }));
    const organizer = await this.organizers.save(this.organizers.create({
      ...profile,
      userId: user.id,
      bio: null,
      contactUrl: null,
      isClaimed: false,
      isVerified: false,
    }));
    return organizer;
  }
}

function candidatesFor(
  ids: string[],
  organizers: OrganizerEntity[],
  matchedBy: ResolutionCandidate["matchedBy"],
  evidence: string,
): ResolutionCandidate[] {
  return unique(ids).map((organizerId) => ({
    organizerId,
    displayName: organizers.find((organizer) => organizer.id === organizerId)?.displayName ?? organizerId,
    matchedBy,
    evidence,
  }));
}

function deduplicateCandidates(candidates: ResolutionCandidate[]): ResolutionCandidate[] {
  return [...new Map(candidates.map((candidate) =>
    [`${candidate.organizerId}:${candidate.matchedBy}`, candidate])).values()];
}

function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

export function normalizeName(value: string): string {
  return value.toLowerCase().replace(/^@/, "").replace(/[\s"'«»„“”_./-]/g, "");
}
