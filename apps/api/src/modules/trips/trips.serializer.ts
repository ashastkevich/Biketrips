import type { TripAttributionEditor, TripSummary, TripViewerCapabilities } from "@biketrips/domain";

import type { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import type { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import type { TripParticipantEntity } from "../../infrastructure/database/entities/trip-participant.entity.js";
import { normalizeRouteFileName } from "./route-file-names.js";

function countParticipants(
  participants: TripParticipantEntity[] | undefined,
  status: string
): number {
  return participants?.filter((participant) => participant.status === status).length ?? 0;
}

export interface ParticipantContactsAccess {
  /** Organizer or admin: contacts of every participant are visible. */
  all: boolean;
  /** A participant always sees their own contacts. */
  viewerUserId?: string | null;
}

/** Contacts always come from the participant's current profile, never from signup input. */
function serializeParticipantContacts(participant: TripParticipantEntity) {
  const user = participant.user;
  return {
    telegramUsername:
      user?.telegramAccounts?.find((account) => account.username)?.username ??
      user?.telegramUsername ??
      null,
    phone: user?.phoneNumber ?? null,
    email: user?.email ?? null,
  };
}

export function serializeTripParticipant(
  participant: TripParticipantEntity,
  includeContacts: boolean,
) {
  return {
    id: participant.id,
    status: participant.status,
    userId: participant.userId,
    name: participant.name,
    ...(includeContacts ? serializeParticipantContacts(participant) : {}),
  };
}

export function serializeTripSummary(
  trip: TripEntity,
  options: { includePendingRevision?: boolean } = {},
) {
  const summary: TripSummary = {
    id: trip.id,
    slug: trip.publicSlug,
    title: trip.title,
    cityId: trip.cityId,
    city: trip.city.name,
    organizerId: trip.organizer?.kind === "channel" || trip.importSource?.fallbackOrganizerId === trip.organizerId ? null : trip.organizerId,
    ...(trip.organizer?.publicSlug && trip.importSource?.fallbackOrganizerId !== trip.organizerId ? { organizerSlug: trip.organizer.publicSlug } : {}),
    startDateTime: trip.startAt.toISOString(),
    startLocationName: trip.startLocationName,
    distanceKm: trip.distanceKm === null ? null : Number(trip.distanceKm),
    difficulty: trip.difficulty,
    pace: trip.paceMax && trip.paceMax >= 28 ? "fast" : "steady",
    asphaltPercent: trip.asphaltPercent,
    unpavedPercent: trip.unpavedPercent,
    unpavedSurfaceDetails: trip.unpavedSurfaceDetails,
    source: trip.source,
    sourceUrl: trip.sourceUrl,
    externalRegistrationUrl: trip.externalRegistrationUrl,
    status: trip.status,
    moderationStatus: trip.moderationStatus,
    moderationComment: trip.moderationComment,
    hasPendingRevision: trip.pendingRevision !== null,
    capacity: trip.maxParticipants,
    confirmedParticipants: countParticipants(trip.participants, "confirmed"),
    coverImage: trip.coverImage,
  };

  if (options.includePendingRevision && trip.pendingRevision) {
    const pending = trip.pendingRevision;
    if (typeof pending.title === "string") summary.title = pending.title;
    if (typeof pending.startLocationName === "string") {
      summary.startLocationName = pending.startLocationName;
    }
    if (typeof pending.coverImage === "string" || pending.coverImage === null) {
      summary.coverImage = pending.coverImage;
    }
  }

  return summary;
}

function serializeTripOrganizer(organizer: OrganizerEntity, includeTelegramUsername = false) {
  return {
    id: organizer.id,
    ...(organizer.publicSlug ? { slug: organizer.publicSlug } : {}),
    // Channels and clubs are shown by their own name, not their system user.
    displayName:
      organizer.kind === "person"
        ? (organizer.user?.name ?? organizer.displayName)
        : organizer.displayName,
    isVerified: organizer.isVerified,
    kind: organizer.kind,
    contactUrl: organizer.kind === "channel" ? organizer.contactUrl : null,
    ...(includeTelegramUsername ? { telegramUsername: organizer.telegramUsername } : {}),
  };
}

function serializePublicTripLeaders(trip: TripEntity) {
  return (trip.leaders ?? [])
    .filter((leader) => leader.status === "active" && leader.isPublic)
    .map((leader) => ({
      id: leader.id,
      personOrganizerId: leader.personOrganizerId,
      ...(leader.personOrganizer.publicSlug ? { personOrganizerSlug: leader.personOrganizer.publicSlug } : {}),
      displayName: leader.personOrganizer.user?.name ?? leader.personOrganizer.displayName,
      avatarUrl: leader.personOrganizer.user?.avatarUrl ?? leader.personOrganizer.avatarUrl ?? null,
      isPrimary: leader.isPrimary,
      isPublic: true,
      canManage: false,
      status: "active" as const,
      acceptedAt: leader.acceptedAt?.toISOString() ?? null,
    }));
}

export function serializeTripDetail(
  trip: TripEntity,
  options: {
    includePendingRevision?: boolean;
    viewerCapabilities?: TripViewerCapabilities;
    participantContacts?: ParticipantContactsAccess;
    /** Moderators check the imported organizer against the post's username. */
    includeOrganizerTelegram?: boolean;
    /** Moderators need the source channel; riders only get the post link. */
    includeImportSource?: boolean;
    /** Prebuilt acting-parties editor; only the admin moderation queue passes it. */
    attributionEditor?: TripAttributionEditor | null;
  } = {},
) {
  const routeGpxFile = trip.routeFiles?.[0] ?? null;
  const detail = {
    ...serializeTripSummary(trip, options),
    viewerCapabilities: options.viewerCapabilities ?? {
      canEditTrip: false,
      canManageParticipants: false,
      canManageLeaders: false,
      canExportParticipants: false,
    },
    managementMode: trip.managementMode ?? (trip.source === "native" ? "organizer" : "platform"),
    sourceSyncMode: trip.sourceSyncMode ?? "automatic",
    hasSourceRevision: Boolean(trip.importedPosts?.some((post) => !post.secondary && post.sourceRevision)),
    ...(options.attributionEditor ? { attributionEditor: options.attributionEditor } : {}),
    ...(options.includeImportSource
      ? {
          secondaryPostUrls: trip.importedPosts?.filter(post => post.secondary).map(post => post.url),
          importSource: trip.importSource
            ? {
                handle: trip.importSource.handle,
                title: trip.importSource.title,
                url: `https://t.me/${trip.importSource.handle}`,
              }
            : null,
        }
      : {}),
    description: trip.description,
    startLat: trip.startLat === null ? null : Number(trip.startLat),
    startLng: trip.startLng === null ? null : Number(trip.startLng),
    paceMin: trip.paceMin,
    paceMax: trip.paceMax,
    routeDescription: trip.routeDescription,
    equipmentRequirements: trip.equipmentRequirements,
    rules: trip.rules,
    routeGpxFileName: routeGpxFile ? normalizeRouteFileName(routeGpxFile.originalName) : null,
    routeGpxDownloadUrl: routeGpxFile ? `/trips/${trip.id}/route-file` : null,
    registrationMode: trip.registrationMode,
    organizer: trip.organizer && trip.organizer.kind !== "channel" && trip.importSource?.fallbackOrganizerId !== trip.organizer.id ? serializeTripOrganizer(trip.organizer) : null,
    leaders: serializePublicTripLeaders(trip),
    importedOrganizer: trip.importedOrganizer && trip.importedOrganizer.kind !== "channel" && trip.importSource?.fallbackOrganizerId !== trip.importedOrganizer.id
      ? serializeTripOrganizer(trip.importedOrganizer, options.includeOrganizerTelegram)
      : null,
    participants:
      trip.participants?.map((participant) =>
        serializeTripParticipant(
          participant,
          Boolean(
            options.participantContacts?.all ||
              (options.participantContacts?.viewerUserId &&
                participant.userId === options.participantContacts.viewerUserId),
          ),
        ),
      ) ?? [],
    waitlist:
      trip.waitlistEntries?.map((entry) => ({
        id: entry.id,
        position: entry.position,
        userId: entry.userId,
        name: entry.user?.name,
        promotedAt: entry.promotedAt?.toISOString() ?? null,
      })) ?? [],
    updates:
      trip.updates?.map((update) => ({
        id: update.id,
        title: update.title,
        body: update.body,
        createdAt: update.createdAt.toISOString(),
      })) ?? [],
  };

  if (options.includePendingRevision && trip.pendingRevision) {
    const pending = trip.pendingRevision;
    if (typeof pending.description === "string") detail.description = pending.description;
    if (typeof pending.routeDescription === "string" || pending.routeDescription === null) {
      detail.routeDescription = pending.routeDescription;
    }
    if (
      typeof pending.equipmentRequirements === "string" ||
      pending.equipmentRequirements === null
    ) {
      detail.equipmentRequirements = pending.equipmentRequirements;
    }
    if (typeof pending.rules === "string" || pending.rules === null) {
      detail.rules = pending.rules;
    }
  }

  return detail;
}
