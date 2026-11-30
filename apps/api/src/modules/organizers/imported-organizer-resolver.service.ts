import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { OrganizerResolution, ResolutionCandidate } from "@biketrips/domain";
import { IsNull, Repository } from "typeorm";

import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { OrganizerAliasEntity } from "../../infrastructure/database/entities/organizer-alias.entity.js";
import { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TelegramAccountEntity } from "../../infrastructure/database/entities/telegram-account.entity.js";
import { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import type { ExtractedAttribution } from "../trip-imports/trip-post-extraction.js";
import { normalizeTelegramUsername } from "./imported-organizers.service.js";

export const organizerResolutionAlgorithmVersion = "import-attribution-v2";
type AttributionOrganization = ExtractedAttribution["organizations"][number];
type AttributionPerson = ExtractedAttribution["people"][number];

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
  ) {}

  async resolve(
    source: Pick<ImportSourceEntity,
      "id" | "cityId" | "attributionMode" | "defaultOrganizerId">,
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

    if (explicitOrganizations.length > 1) {
      status = "needs_review";
      reasons.push("multiple_explicit_organizations");
      for (const organization of explicitOrganizations) {
        candidates.push(...this.matchClub(organization, source.cityId, organizers, aliases, identities));
      }
    } else if (explicitOrganizations.length === 1) {
      const organization = explicitOrganizations[0]!;
      const matches = this.matchClub(organization, source.cityId, organizers, aliases, identities);
      candidates.push(...matches);
      const ids = unique(matches.map((candidate) => candidate.organizerId));
      if (ids.length === 1 && !matches.some((candidate) => candidate.matchedBy === "name_city")) {
        organizerId = ids[0]!;
        status = "resolved";
        reasons.push("explicit_organization_identity_or_alias");
      } else if (ids.length > 1) {
        status = "needs_review";
        reasons.push("ambiguous_organization_candidates");
      } else if (ids.length === 1) {
        status = "needs_review";
        reasons.push("organization_name_requires_review");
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
      const resolved = await this.resolvePerson(person, organizers, aliases, accounts);
      leaders.push({ personOrganizerId: resolved.id, isPrimary: person.role === "organizer" });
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

  private matchClub(
    organization: AttributionOrganization,
    cityId: string,
    organizers: OrganizerEntity[],
    aliases: OrganizerAliasEntity[],
    identities: OrganizerExternalIdentityEntity[],
  ): ResolutionCandidate[] {
    const clubs = organizers.filter((organizer) => organizer.kind === "club");
    const telegram = normalizeTelegramUsername(organization.telegram);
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
    return candidatesFor(clubs.filter((club) =>
      normalizeName(club.displayName) === name && (!club.cityId || club.cityId === cityId))
      .map((club) => club.id), clubs, "name_city", organization.evidence);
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
      if (existing?.kind === profile.kind) return existing;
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
