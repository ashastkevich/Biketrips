import { describe, expect, it } from "vitest";

import {
  attributionStatuses,
  invitationKinds,
  organizerInvitationRoles,
  organizerKinds,
  organizerMembershipRoles,
  sourceSyncModes,
  canInviteClubRole,
  canRevokeClubRole,
  getOrganizerCapabilities,
  tripLeaderRole,
  tripManagementModes,
  type OrganizerAccessRole,
} from "./index.js";

describe("organizer access domain", () => {
  it("keeps public organizer kinds separate from import sources", () => {
    expect(organizerKinds).toEqual(["person", "club"]);
  });

  it("keeps trip leader out of club memberships", () => {
    expect(organizerMembershipRoles).toEqual(["owner", "admin", "trip_organizer"]);
    expect(organizerMembershipRoles).not.toContain(tripLeaderRole);

    const accessRoles: OrganizerAccessRole[] = ["owner", "admin", "trip_organizer", "trip_leader"];
    expect(accessRoles).toHaveLength(4);
  });

  it("distinguishes club invitations, leader invitations and ownership transfer", () => {
    expect(invitationKinds).toEqual(["club_membership", "trip_leader", "ownership_transfer"]);
    expect(organizerInvitationRoles).toContain("owner");
    expect(organizerInvitationRoles).toContain("trip_leader");
  });

  it("restricts team administration by the current club role", () => {
    expect(canInviteClubRole("owner", "owner")).toBe(true);
    expect(canInviteClubRole("admin", "owner")).toBe(false);
    expect(canInviteClubRole("admin", "admin")).toBe(false);
    expect(canInviteClubRole("admin", "trip_organizer")).toBe(true);
    expect(canRevokeClubRole("admin", "admin")).toBe(false);
    expect(canRevokeClubRole("admin", "trip_organizer")).toBe(true);
    expect(canRevokeClubRole("owner", "owner")).toBe(false);
  });

  it("removes club mutation capabilities when the club is archived", () => {
    expect(getOrganizerCapabilities("trip_organizer")).toMatchObject({
      canCreateTrip: true,
      canManageClub: false,
      canManageTeam: false,
    });
    expect(getOrganizerCapabilities("owner", true)).toMatchObject({
      canCreateTrip: false,
      canManageClub: false,
      canTransferOwnership: false,
      canArchive: false,
    });
  });

  it("keeps management, synchronization and attribution states explicit", () => {
    expect(tripManagementModes).toEqual(["platform", "organizer"]);
    expect(sourceSyncModes).toEqual(["automatic", "compare", "locked"]);
    expect(attributionStatuses).toEqual(["resolved", "needs_review", "unknown"]);
  });
});
