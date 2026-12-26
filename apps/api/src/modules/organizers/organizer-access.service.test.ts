import { ForbiddenException } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import type { OrganizerMembershipRole } from "@biketrips/domain";
import {
  OrganizerAccessService,
  computeTripAccess,
  type TripAccessSubject,
} from "./organizer-access.service.js";

const actor = { id: "user-1", role: "user" as const };
const nativeTrip: TripAccessSubject = {
  id: "trip-1",
  status: "published",
  startAt: new Date("2099-01-01"),
  organizerId: "club-1",
  source: "native",
  createdByUserId: "creator-1",
  managementMode: "organizer",
};

function access(
  role: OrganizerMembershipRole | null,
  isTripLeader = false,
  trip = nativeTrip,
) {
  return computeTripAccess(trip, actor, { membershipRole: role, isTripLeader });
}

describe("computeTripAccess", () => {
  it.each(["owner", "admin"] as const)("gives %s full club scope", (role) => {
    expect(access(role)).toMatchObject({
      membershipRole: role,
      canViewPrivate: true,
      canEditTrip: true,
      canManageParticipants: true,
      canManageLeaders: true,
      canExportParticipants: true,
    });
  });

  it("limits a trip organizer to trips they created", () => {
    expect(computeTripAccess(nativeTrip, { id: "creator-1", role: "user" }, {
      membershipRole: "trip_organizer",
      isTripLeader: false,
    })).toMatchObject({ canEditTrip: true, canManageLeaders: true, canExportParticipants: false });
    expect(access("trip_organizer").canEditTrip).toBe(false);
  });

  it("allows an assigned trip organizer to manage their trip and its leaders", () => {
    expect(access("trip_organizer", true)).toMatchObject({
      canEditTrip: true,
      canManageParticipants: true,
      canManageLeaders: true,
      canExportParticipants: false,
    });
  });

  it("gives a standalone leader trip scope without club or export permissions", () => {
    expect(access(null, true)).toMatchObject({
      membershipRole: null,
      isTripLeader: true,
      canEditTrip: true,
      canManageParticipants: true,
      canManageLeaders: false,
      canExportParticipants: false,
    });
  });

  it("denies unrelated users and anonymous viewers", () => {
    expect(access(null).canViewPrivate).toBe(false);
    expect(computeTripAccess(nativeTrip, null).canViewPrivate).toBe(false);
  });

  it("keeps platform-managed imported trips read-only for club members and leaders", () => {
    const imported = { ...nativeTrip, source: "telegram_import" as const, managementMode: null };
    for (const role of ["owner", "admin", "trip_organizer", null] as const) {
      expect(access(role, true, imported).canEditTrip).toBe(false);
    }
  });

  it("retains service access for platform administrators, including imported trips", () => {
    const imported = { ...nativeTrip, source: "telegram_import" as const, managementMode: "platform" as const };
    expect(computeTripAccess(imported, { id: "admin-1", role: "admin" })).toMatchObject({
      isPlatformAdmin: true,
      canEditTrip: true,
      canManageLeaders: true,
      canExportParticipants: true,
    });
  });

  it("treats legacy native trips as organizer-managed and imports as platform-managed", () => {
    const legacyNative = { ...nativeTrip, managementMode: null };
    expect(access("owner", false, legacyNative).canEditTrip).toBe(true);
    expect(access("owner", false, { ...legacyNative, source: "telegram_import" }).canEditTrip).toBe(false);
  });
});

describe("OrganizerAccessService", () => {
  it("ignores revoked memberships and revoked leader assignments", async () => {
    const membershipsRepository = { find: vi.fn(async () => []) };
    const leadersRepository = { find: vi.fn(async () => []) };
    const service = new OrganizerAccessService(
      membershipsRepository as never,
      leadersRepository as never,
    );

    const result = await service.getTripAccess(nativeTrip, actor);

    expect(result.canViewPrivate).toBe(false);
    expect(membershipsRepository.find).toHaveBeenCalledOnce();
    expect(leadersRepository.find).toHaveBeenCalledOnce();
  });

  it("resolves a leader through an active owner membership of the person organizer", async () => {
    const membershipsRepository = {
      find: vi.fn(async () => [{ organizerId: "person-1", userId: actor.id, role: "owner" }]),
    };
    const leadersRepository = {
      find: vi.fn(async () => [{ tripId: nativeTrip.id, personOrganizerId: "person-1" }]),
    };
    const service = new OrganizerAccessService(
      membershipsRepository as never,
      leadersRepository as never,
    );

    await expect(service.getTripAccess(nativeTrip, actor)).resolves.toMatchObject({
      isTripLeader: true,
      canManageParticipants: true,
      canManageLeaders: false,
    });
  });

  it("loads batch access with one leader query and one membership query", async () => {
    const membershipsRepository = { find: vi.fn(async () => []) };
    const leadersRepository = { find: vi.fn(async () => []) };
    const service = new OrganizerAccessService(
      membershipsRepository as never,
      leadersRepository as never,
    );
    const trips = [nativeTrip, { ...nativeTrip, id: "trip-2" }];

    const result = await service.getTripAccessMany(trips, actor);

    expect(result.size).toBe(2);
    expect(leadersRepository.find).toHaveBeenCalledOnce();
    expect(membershipsRepository.find).toHaveBeenCalledOnce();
  });

  it("rejects management after access has been revoked", async () => {
    const service = new OrganizerAccessService(
      { find: vi.fn(async () => []) } as never,
      { find: vi.fn(async () => []) } as never,
    );

    await expect(service.assertCanManageTrip(nativeTrip, actor)).rejects.toThrow(ForbiddenException);
  });
});
