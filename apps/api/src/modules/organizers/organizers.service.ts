import { Injectable, NotFoundException } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { LessThan, MoreThanOrEqual, Repository, type FindOptionsWhere } from "typeorm";

import { isOrganizerSlug } from "@biketrips/domain";
import { ImportSourceEntity } from "../../infrastructure/database/entities/import-source.entity.js";
import { OrganizerExternalIdentityEntity } from "../../infrastructure/database/entities/organizer-external-identity.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { clubActivitySummary, recordClubActivity, type ClubActivityDto } from "./club-activity.js";
import type { OrganizerProfileTrips } from "./organizers.serializer.js";

const pastTripsLimit = 6;

@Injectable()
export class OrganizersService {
  constructor(
    @InjectRepository(OrganizerEntity)
    private readonly organizersRepository: Repository<OrganizerEntity>,
    @InjectRepository(TripEntity)
    private readonly tripsRepository: Repository<TripEntity>,
  ) {}

  async get(slug: string): Promise<OrganizerEntity> {
    if (!isOrganizerSlug(slug)) throw new NotFoundException("Organizer not found");
    const [match] = await this.organizersRepository.query("SELECT organizer_id FROM organizer_slugs WHERE slug = $1", [slug]);
    if (!match) throw new NotFoundException("Organizer not found");
    let organizer = await this.findOrFail({ id: match.organizer_id });
    const visited = new Set<string>();
    while (organizer.mergedIntoOrganizerId) {
      if (visited.has(organizer.id)) throw new NotFoundException("Organizer merge chain is invalid");
      visited.add(organizer.id);
      organizer = await this.findOrFail({ id: organizer.mergedIntoOrganizerId });
    }
    return organizer;
  }

  async recordActivity(event: ClubActivityDto) {
    await recordClubActivity(this.organizersRepository.manager, event);
  }

  async claimOptions(organizer: OrganizerEntity) {
    const manager = this.organizersRepository.manager;
    const organizerId = organizer.id;
    if (organizer.archivedAt || organizer.kind === "channel" ||
      (organizer.kind === "club" && await manager.exists(ImportSourceEntity, { where: { fallbackOrganizerId: organizerId } }))) {
      return { isClaimable: false, accessUnavailable: true, canVerifyTelegram: false };
    }
    const activity = organizer.kind === "club" ? await clubActivitySummary(manager, organizerId) : undefined;
    if (organizer.isClaimed) return { canVerifyTelegram: false, activity };
    if (organizer.kind === "person") return { canVerifyTelegram: true };
    const canVerifyTelegram = await manager.exists(ImportSourceEntity, { where: { organizerId } }) ||
      await manager.exists(OrganizerExternalIdentityEntity, { where: { organizerId, provider: "telegram_channel" } });
    return { canVerifyTelegram, activity };
  }

  async getByUserId(userId: string): Promise<OrganizerEntity> {
    return this.findOrFail({ userId, kind: "person" });
  }

  async updateBio(userId: string, bio: string): Promise<OrganizerEntity> {
    const organizer = await this.getByUserId(userId);
    organizer.bio = bio.replace(/\r\n?/g, "\n").trim() || null;
    await this.organizersRepository.save(organizer);
    return organizer;
  }

  /** Only trips anyone may see: published upcoming ones and approved ones that already took place. */
  async listPublicTrips(organizerId: string, now = new Date()): Promise<OrganizerProfileTrips> {
    // Trips they created, plus imported ones whose post names them. A channel's own
    // imports are not its trips unless the post says the channel organizes them.
    const byOrganizer = (where: FindOptionsWhere<TripEntity>): FindOptionsWhere<TripEntity>[] => [
      { ...where, source: "native", organizerId },
      { ...where, source: "telegram_import", importedOrganizerId: organizerId },
    ];
    const pastWhere: FindOptionsWhere<TripEntity>[] = [
      ...byOrganizer({ status: "finished", moderationStatus: "approved" }),
      // Published trips stay published until the auto-finish job catches up with them.
      ...byOrganizer({ status: "published", startAt: LessThan(now) }),
    ];
    const [upcomingTrips, pastTrips, completedTripsCount] = await Promise.all([
      this.tripsRepository.find({
        where: byOrganizer({ status: "published", startAt: MoreThanOrEqual(now) }),
        relations: { city: true, participants: true, organizer: true, importSource: true },
        order: { startAt: "ASC" },
      }),
      this.tripsRepository.find({
        where: pastWhere,
        relations: { city: true, participants: true, organizer: true, importSource: true },
        order: { startAt: "DESC" },
        take: pastTripsLimit,
      }),
      this.tripsRepository.count({ where: pastWhere }),
    ]);

    return { upcomingTrips, pastTrips, completedTripsCount };
  }

  private async findOrFail(where: FindOptionsWhere<OrganizerEntity>): Promise<OrganizerEntity> {
    const organizer = await this.organizersRepository.findOne({
      where,
      relations: { user: { city: true }, city: true },
    });

    if (!organizer) {
      throw new NotFoundException("Organizer not found");
    }

    return organizer;
  }
}
