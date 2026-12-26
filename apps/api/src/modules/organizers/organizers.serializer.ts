import type { OrganizerProfile } from "@biketrips/domain";

import type { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import type { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { serializeTripSummary } from "../trips/trips.serializer.js";

export interface OrganizerProfileTrips {
  upcomingTrips: TripEntity[];
  pastTrips: TripEntity[];
  completedTripsCount: number;
}

/**
 * The public organizer page. Fields are listed one by one so that contacts on the user
 * (email, phone, Telegram) or the organizer (contact URL) can never leak into it.
 */
export function serializeOrganizerProfile(
  organizer: OrganizerEntity,
  trips: OrganizerProfileTrips,
): OrganizerProfile {
  return {
    id: organizer.id,
    ...(organizer.publicSlug ? { slug: organizer.publicSlug } : {}),
    kind: organizer.kind,
    displayName:
      organizer.kind === "person"
        ? (organizer.user?.name ?? organizer.displayName)
        : organizer.displayName,
    avatarUrl: organizer.kind === "person" ? (organizer.user?.avatarUrl ?? null) : (organizer.avatarUrl ?? null),
    city: organizer.kind === "person" ? (organizer.user?.city?.name ?? null) : (organizer.city?.name ?? null),
    bio: organizer.bio,
    isVerified: organizer.isVerified,
    isClaimable: !organizer.isClaimed && !organizer.archivedAt && organizer.kind !== "channel",
    organizingSince: organizer.createdAt.toISOString(),
    completedTripsCount: trips.completedTripsCount,
    upcomingTrips: trips.upcomingTrips.map((trip) => serializeTripSummary(trip)),
    pastTrips: trips.pastTrips.map((trip) => serializeTripSummary(trip)),
  };
}
