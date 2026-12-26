import { describe, expect, it } from "vitest";

import type { OrganizerEntity } from "../../infrastructure/database/entities/organizer.entity.js";
import type { RouteFileEntity } from "../../infrastructure/database/entities/route-file.entity.js";
import type { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import type { TripParticipantEntity } from "../../infrastructure/database/entities/trip-participant.entity.js";
import type { TripUpdateEntity } from "../../infrastructure/database/entities/trip-update.entity.js";
import type { UserEntity } from "../../infrastructure/database/entities/user.entity.js";
import type { WaitlistEntryEntity } from "../../infrastructure/database/entities/waitlist-entry.entity.js";
import { serializeTripDetail, serializeTripSummary } from "./trips.serializer.js";

const tripId = "11111111-1111-4111-8111-111111111111";

describe("trip serializers", () => {
  it("serializes a public trip summary with numeric values and participant counts", () => {
    const trip = createTrip({
      paceMax: 30,
      participants: [
        createParticipant({ status: "confirmed" }),
        createParticipant({ id: "participant-2", status: "waitlisted" }),
      ],
    });

    expect(serializeTripSummary(trip)).toEqual({
      id: tripId,
      slug: "forest-route",
      title: "Forest route",
      cityId: "city-1",
      city: "Москва",
      organizerId: "organizer-1",
      startDateTime: "2099-08-16T08:00:00.000Z",
      startLocationName: "Park",
      distanceKm: 42.5,
      difficulty: "medium",
      pace: "fast",
      asphaltPercent: 70,
      unpavedPercent: 30,
      unpavedSurfaceDetails: ["hardpack"],
      status: "published",
      moderationStatus: "approved",
      moderationComment: null,
      hasPendingRevision: false,
      capacity: 10,
      confirmedParticipants: 1,
      coverImage: "/cover.webp",
      source: "native",
      sourceUrl: null,
      externalRegistrationUrl: null,
    });
  });

  it("serializes a trip detail with route file, organizer, waitlist and updates", () => {
    const organizerUser = createUser({ name: "Organizer real name" });
    const waitlistedUser = createUser({
      id: "waitlisted-user",
      name: "Waitlisted rider",
    });
    const trip = createTrip({
      paceMax: 24,
      startLat: null,
      startLng: null,
      organizer: createOrganizer({
        displayName: "Fallback name",
        user: organizerUser,
      }),
      participants: [
        createParticipant({
          // Signup-time copies are ignored: contacts come from the profile.
          telegramUsername: "stale_handle",
          phone: "+7 (000) 000-00-00",
          user: createUser({
            id: "participant-user",
            phoneNumber: "+7 (999) 000-00-00",
            email: "rider@example.com",
            telegramAccounts: [
              { username: null } as UserEntity["telegramAccounts"][number],
              { username: "rider" } as UserEntity["telegramAccounts"][number],
            ],
          }),
        }),
      ],
      waitlistEntries: [
        createWaitlistEntry({
          user: waitlistedUser,
          promotedAt: new Date("2099-08-16T09:00:00.000Z"),
        }),
      ],
      updates: [createTripUpdate()],
      routeFiles: [
        createRouteFile({
          originalName: Buffer.from("маршрут.gpx", "utf8").toString("latin1"),
        }),
      ],
    });

    expect(serializeTripDetail(trip).participants[0]).not.toHaveProperty("phone");
    expect(serializeTripDetail(trip).participants[0]).not.toHaveProperty("telegramUsername");
    expect(serializeTripDetail(trip).participants[0]).not.toHaveProperty("email");
    expect(
      serializeTripDetail(
        createTrip({
          participants: [
            createParticipant({
              user: createUser({ id: "participant-user", telegramUsername: "typed_in_profile" }),
            }),
          ],
        }),
        { participantContacts: { all: true } },
      ).participants[0],
    ).toMatchObject({ telegramUsername: "typed_in_profile" });
    expect(
      serializeTripDetail(trip, { participantContacts: { all: false, viewerUserId: "participant-user" } })
        .participants[0],
    ).toMatchObject({ phone: "+7 (999) 000-00-00" });
    expect(serializeTripDetail(trip, { participantContacts: { all: true } })).toMatchObject({
      pace: "steady",
      startLat: null,
      startLng: null,
      routeGpxFileName: "маршрут.gpx",
      routeGpxDownloadUrl: `/trips/${tripId}/route-file`,
      organizer: {
        id: "organizer-1",
        displayName: "Organizer real name",
        isVerified: true,
      },
      participants: [
        {
          id: "participant-1",
          status: "confirmed",
          userId: "participant-user",
          name: "Participant",
          telegramUsername: "rider",
          phone: "+7 (999) 000-00-00",
          email: "rider@example.com",
        },
      ],
      waitlist: [
        {
          id: "waitlist-1",
          position: 1,
          userId: "waitlisted-user",
          name: "Waitlisted rider",
          promotedAt: "2099-08-16T09:00:00.000Z",
        },
      ],
      updates: [
        {
          id: "update-1",
          title: "Update",
          body: "Details changed",
          createdAt: "2099-08-16T10:00:00.000Z",
        },
      ],
    });
  });

  it.each(["published", "finished"] as const)("uses current organizer and leader URLs for %s trips", (status) => {
    const organizer = createOrganizer({ publicSlug: "ivan-petrov" });
    const trip = createTrip({
      status,
      organizer,
      importedOrganizer: organizer,
      source: "telegram_import",
      leaders: [{
        id: "leader", personOrganizerId: "person", status: "active", isPublic: true,
        personOrganizer: createOrganizer({ id: "person", publicSlug: "anna" }),
      } as TripEntity["leaders"][number]],
    });
    expect(serializeTripDetail(trip)).toMatchObject({
      organizerSlug: "ivan-petrov",
      organizer: { slug: "ivan-petrov" },
      importedOrganizer: { slug: "ivan-petrov" },
      leaders: [{ personOrganizerId: "person", personOrganizerSlug: "anna" }],
    });
  });

  it("keeps an unknown imported organizer null without substituting the source channel", () => {
    const detail = serializeTripDetail(createTrip({
      source: "telegram_import",
      organizer: null,
      organizerId: null,
      importedOrganizer: null,
      sourceUrl: "https://t.me/source/1",
    }));

    expect(detail.organizer).toBeNull();
    expect(detail.organizerId).toBeNull();
    expect(detail.sourceUrl).toBe("https://t.me/source/1");
  });

  it("gives the source channel to moderators only, never to the public card", () => {
    const trip = createTrip({
      source: "telegram_import",
      sourceUrl: "https://t.me/mskvelo/19663",
      importSource: {
        id: "source-1", handle: "mskvelo", title: "Москва Вело",
      } as unknown as TripEntity["importSource"],
    });

    expect(serializeTripDetail(trip)).not.toHaveProperty("importSource");
    expect(serializeTripDetail(trip, { includeImportSource: true }).importSource).toEqual({
      handle: "mskvelo", title: "Москва Вело", url: "https://t.me/mskvelo",
    });
    expect(serializeTripDetail(createTrip(), { includeImportSource: true }).importSource).toBeNull();
  });
});

function createTrip(input: Partial<TripEntity> = {}): TripEntity {
  return {
    id: tripId,
    title: "Forest route",
    description: "A ride through forest roads",
    startAt: new Date("2099-08-16T08:00:00.000Z"),
    startLocationName: "Park",
    startLat: "55.755864",
    startLng: "37.617698",
    distanceKm: "42.5",
    paceMin: 18,
    paceMax: 24,
    difficulty: "medium",
    asphaltPercent: 70,
    unpavedPercent: 30,
    unpavedSurfaceDetails: ["hardpack"],
    routeDescription: "Loop route",
    equipmentRequirements: "Helmet",
    rules: "Ride safely",
    maxParticipants: 10,
    registrationMode: "automatic",
    coverImage: "/cover.webp",
    source: "native",
    sourceUrl: null,
    externalRegistrationUrl: null,
    status: "published",
    publicSlug: "forest-route",
    organizer: createOrganizer(),
    organizerId: "organizer-1",
    importedOrganizer: null,
    importedOrganizerId: null,
    city: {
      id: "city-1",
      name: "Москва",
      slug: "moscow",
      timezone: "Europe/Moscow",
      centerLat: "55.755864",
      centerLng: "37.617698",
      trips: [],
    },
    cityId: "city-1",
    leaders: [],
    participants: [],
    waitlistEntries: [],
    updates: [],
    routeFiles: [],
    createdAt: new Date("2099-08-01T08:00:00.000Z"),
    updatedAt: new Date("2099-08-01T08:00:00.000Z"),
    ...input,
    moderationStatus: input.moderationStatus ?? "approved",
    moderationComment: input.moderationComment ?? null,
    pendingRevision: input.pendingRevision ?? null,
    pendingCoverStorageKey: input.pendingCoverStorageKey ?? null,
    submittedForReviewAt: input.submittedForReviewAt ?? null,
    moderatedAt: input.moderatedAt ?? null,
    moderatedByUserId: input.moderatedByUserId ?? null,
  };
}

function createOrganizer(input: Partial<OrganizerEntity> = {}): OrganizerEntity {
  return {
    id: "organizer-1",
    displayName: "Organizer",
    bio: null,
    contactUrl: null,
    kind: "person",
    telegramUsername: null,
    isClaimed: true,
    isVerified: true,
    userId: "organizer-user",
    user: createUser({ id: "organizer-user", name: "Organizer" }),
    trips: [],
    createdAt: new Date("2099-08-01T08:00:00.000Z"),
    updatedAt: new Date("2099-08-01T08:00:00.000Z"),
    ...input,
  };
}

function createUser(input: Partial<UserEntity> = {}): UserEntity {
  return {
    id: "user-1",
    name: "User",
    email: null,
    emailVerifiedAt: null,
    role: "user",
    phoneNumber: null,
    phoneVerifiedAt: null,
    telegramUsername: null,
    avatarUrl: null,
    cityId: null,
    city: null,
    createdAt: new Date("2099-08-01T08:00:00.000Z"),
    updatedAt: new Date("2099-08-01T08:00:00.000Z"),
    organizerProfiles: [],
    telegramAccounts: [],
    tripParticipants: [],
    ...input,
  };
}

function createParticipant(input: Partial<TripParticipantEntity> = {}): TripParticipantEntity {
  return {
    id: "participant-1",
    status: "confirmed",
    name: "Participant",
    telegramUsername: null,
    phone: null,
    comment: null,
    trip: null as unknown as TripEntity,
    tripId,
    user: createUser({ id: "participant-user" }),
    userId: "participant-user",
    createdAt: new Date("2099-08-01T08:00:00.000Z"),
    updatedAt: new Date("2099-08-01T08:00:00.000Z"),
    ...input,
  };
}

function createWaitlistEntry(input: Partial<WaitlistEntryEntity> = {}): WaitlistEntryEntity {
  return {
    id: "waitlist-1",
    position: 1,
    promotedAt: null,
    trip: null as unknown as TripEntity,
    tripId,
    user: createUser({ id: "waitlisted-user" }),
    userId: "waitlisted-user",
    createdAt: new Date("2099-08-01T08:00:00.000Z"),
    ...input,
  };
}

function createTripUpdate(input: Partial<TripUpdateEntity> = {}): TripUpdateEntity {
  return {
    id: "update-1",
    trip: null as unknown as TripEntity,
    tripId,
    title: "Update",
    body: "Details changed",
    createdAt: new Date("2099-08-16T10:00:00.000Z"),
    ...input,
  };
}

function createRouteFile(input: Partial<RouteFileEntity> = {}): RouteFileEntity {
  return {
    id: "route-file-1",
    storageKey: `${tripId}/route.gpx`,
    originalName: "route.gpx",
    contentType: "application/gpx+xml",
    trip: null as unknown as TripEntity,
    tripId,
    createdAt: new Date("2099-08-01T08:00:00.000Z"),
    ...input,
  };
}
