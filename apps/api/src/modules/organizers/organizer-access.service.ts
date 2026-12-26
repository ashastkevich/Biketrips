import { ForbiddenException, Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { In, Repository } from "typeorm";
import { isPastTrip, type OrganizerMembershipRole } from "@biketrips/domain";

import { OrganizerMembershipEntity } from "../../infrastructure/database/entities/organizer-membership.entity.js";
import { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import { TripLeaderEntity } from "../../infrastructure/database/entities/trip-leader.entity.js";
import { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";

export interface OrganizerAccessActor {
  id: string;
  role: "user" | "admin";
}

export interface TripAccess {
  isPlatformAdmin: boolean;
  membershipRole: OrganizerMembershipRole | null;
  isTripLeader: boolean;
  canViewPrivate: boolean;
  canEditTrip: boolean;
  canManageParticipants: boolean;
  canManageLeaders: boolean;
  canExportParticipants: boolean;
  canTakeOver?: boolean;
}

export interface TripAccessSubject extends Pick<TripEntity, "status" | "startAt"> {
  id: string;
  organizerId: string | null;
  source: TripEntity["source"];
  createdByUserId?: string | null;
  managementMode?: TripEntity["managementMode"];
  organizer?: { archivedAt?: Date | null } | null;
}

export interface TripAccessFacts {
  membershipRole: OrganizerMembershipRole | null;
  isTripLeader: boolean;
}

const noAccess: TripAccess = {
  isPlatformAdmin: false,
  membershipRole: null,
  isTripLeader: false,
  canViewPrivate: false,
  canEditTrip: false,
  canManageParticipants: false,
  canManageLeaders: false,
  canExportParticipants: false,
};

/** Pure role matrix. Database loading and HTTP errors stay outside this function. */
export function computeTripAccess(
  trip: TripAccessSubject,
  actor: OrganizerAccessActor | null,
  facts: TripAccessFacts = { membershipRole: null, isTripLeader: false },
): TripAccess {
  if (!actor) return { ...noAccess };

  const isPlatformAdmin = actor.role === "admin";
  const managementMode = trip.managementMode ?? (trip.source === "native" ? "organizer" : "platform");
  const organizerManaged = managementMode === "organizer" && !trip.organizer?.archivedAt;
  const isClubManager = facts.membershipRole === "owner" || facts.membershipRole === "admin";
  const isTripOrganizer = facts.membershipRole === "trip_organizer";
  const isInTripOrganizerScope =
    isTripOrganizer && (trip.createdByUserId === actor.id || facts.isTripLeader);
  const isManagingLeader = facts.isTripLeader && (!facts.membershipRole || isTripOrganizer);
  const canManage =
    organizerManaged && (isClubManager || isInTripOrganizerScope || isManagingLeader);
  const canManageLeaders =
    isPlatformAdmin || (organizerManaged && (isClubManager || isInTripOrganizerScope));
  const canExportParticipants = isPlatformAdmin || (organizerManaged && isClubManager);
  const canViewPrivate = isPlatformAdmin || canManage;
  const writable = !isPastTrip(trip);

  return {
    isPlatformAdmin,
    membershipRole: facts.membershipRole,
    isTripLeader: facts.isTripLeader,
    canViewPrivate,
    canEditTrip: writable && canViewPrivate,
    canManageParticipants: writable && canViewPrivate,
    canManageLeaders: writable && canManageLeaders,
    canExportParticipants,
  };
}

@Injectable()
export class OrganizerAccessService {
  constructor(
    @InjectRepository(OrganizerMembershipEntity)
    private readonly membershipsRepository: Repository<OrganizerMembershipEntity>,
    @InjectRepository(TripLeaderEntity)
    private readonly tripLeadersRepository: Repository<TripLeaderEntity>,
  ) {}

  async getTripAccess(
    trip: TripAccessSubject,
    actor: OrganizerAccessActor | null,
  ): Promise<TripAccess> {
    const result = await this.getTripAccessMany([trip], actor);
    return result.get(trip.id) ?? { ...noAccess };
  }

  /** Two authorization queries for any number of trips, regardless of card count. */
  async getTripAccessMany(
    trips: TripAccessSubject[],
    actor: OrganizerAccessActor | null,
  ): Promise<Map<string, TripAccess>> {
    if (!actor) {
      return new Map(trips.map((trip) => [trip.id, computeTripAccess(trip, null)]));
    }
    if (trips.length === 0) return new Map();

    const leaders = await this.tripLeadersRepository.find({
      where: { tripId: In(trips.map((trip) => trip.id)), status: "active", canManage: true },
      relations: { personOrganizer: true },
    });
    const organizerIds = [
      ...new Set([
        ...trips.map((trip) => trip.organizerId),
        ...leaders.map((leader) => leader.personOrganizerId),
      ].filter((id): id is string => id !== null)),
    ];
    const memberships = await this.membershipsRepository.find({
      where: { userId: actor.id, organizerId: In(organizerIds), status: "active" },
    });
    const membershipByOrganizer = new Map(
      memberships.map((membership) => [membership.organizerId, membership.role]),
    );
    const ownerPersonOrganizerIds = new Set(
      memberships
        .filter((membership) => membership.role === "owner")
        .map((membership) => membership.organizerId),
    );
    const leaderTripIds = new Set(
      leaders
        .filter((leader) => ownerPersonOrganizerIds.has(leader.personOrganizerId))
        .map((leader) => leader.tripId),
    );

    return new Map(
      trips.map((trip) => [
        trip.id,
        computeTripAccess(trip, actor, {
          membershipRole: trip.organizerId ? membershipByOrganizer.get(trip.organizerId) ?? null : null,
          isTripLeader: leaderTripIds.has(trip.id),
        }),
      ]),
    );
  }

  async ensureOwnerMembership(organizerId: string, userId: string): Promise<void> {
    const existing = await this.membershipsRepository.findOne({
      where: { organizerId, userId, status: "active" },
    });
    if (existing) return;

    await this.membershipsRepository.save(
      this.membershipsRepository.create({
        organizerId,
        userId,
        role: "owner",
        status: "active",
        createdByUserId: userId,
      }),
    );
  }

  async assertCanManageTrip(trip: TripAccessSubject, actor: OrganizerAccessActor): Promise<TripAccess> {
    const access = await this.getTripAccess(trip, actor);
    if (!access.canManageParticipants) {
      throw new ForbiddenException("You do not have access to manage this trip");
    }
    return access;
  }

  async assertCanCreateTrip(actor: OrganizerAccessActor, organizer: OrganizerEntity): Promise<void> {
    if (actor.role === "admin") return;
    // Legacy channel profiles are import sources, never a context trips are created for.
    if (organizer.archivedAt || organizer.kind === "channel") {
      throw new ForbiddenException("Trips cannot be created for this organizer");
    }

    const membership = await this.membershipsRepository.findOne({
      where: { organizerId: organizer.id, userId: actor.id, status: "active" },
    });
    if (!membership) {
      throw new ForbiddenException("You do not have access to create trips for this organizer");
    }
  }

  async listActiveMemberships(userId: string): Promise<OrganizerMembershipEntity[]> {
    return this.membershipsRepository.find({ where: { userId, status: "active" } });
  }

  async listManagingLeaderTripIds(userId: string): Promise<string[]> {
    const rows = await this.tripLeadersRepository
      .createQueryBuilder("leader")
      .select("leader.tripId", "tripId")
      .innerJoin(
        OrganizerMembershipEntity,
        "membership",
        "membership.organizerId = leader.personOrganizerId AND membership.role = 'owner' AND membership.status = 'active'",
      )
      .where("leader.status = 'active'")
      .andWhere("leader.canManage = true")
      .andWhere("membership.userId = :userId", { userId })
      .getRawMany<{ tripId: string }>();
    return rows.map((row) => row.tripId);
  }

  /** Users who should receive operational notifications for a trip. */
  async listTripManagerUserIds(trip: TripAccessSubject): Promise<string[]> {
    const organizerMemberships = trip.organizerId
      ? await this.membershipsRepository.find({
          where: { organizerId: trip.organizerId, status: "active" },
        })
      : [];
    const leaders = await this.tripLeadersRepository.find({
      where: { tripId: trip.id, status: "active", canManage: true },
    });
    const personOrganizerIds = leaders.map((leader) => leader.personOrganizerId);
    const personMemberships = personOrganizerIds.length
      ? await this.membershipsRepository.find({
          where: { organizerId: In(personOrganizerIds), role: "owner", status: "active" },
        })
      : [];
    const ownerByPersonOrganizer = new Map(
      personMemberships.map((membership) => [membership.organizerId, membership.userId]),
    );
    const userRoles = new Map<string, OrganizerMembershipRole | null>();
    for (const membership of organizerMemberships) {
      userRoles.set(membership.userId, membership.role);
    }
    const leaderUserIds = new Set<string>();
    for (const leader of leaders) {
      const userId = ownerByPersonOrganizer.get(leader.personOrganizerId);
      if (userId) {
        leaderUserIds.add(userId);
        if (!userRoles.has(userId)) userRoles.set(userId, null);
      }
    }

    return [...userRoles].filter(([userId, role]) =>
      computeTripAccess(trip, { id: userId, role: "user" }, {
        membershipRole: role,
        isTripLeader: leaderUserIds.has(userId),
      }).canViewPrivate,
    ).map(([userId]) => userId);
  }
}
