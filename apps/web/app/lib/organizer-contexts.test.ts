import { describe, expect, it } from "vitest";
import type { OrganizerContext, OrganizerMembershipRole } from "@biketrips/domain";
import { getOrganizerCapabilities } from "@biketrips/domain";

import { getCreatableOrganizerContexts, isAvailableOrganizerContext, selectOrganizerContext } from "./organizer-contexts";

function context(id: string, role: OrganizerMembershipRole = "owner", archived = false): OrganizerContext {
  return {
    organizer: {
      id,
      kind: id.startsWith("club") ? "club" : "person",
      displayName: id,
      avatarUrl: null,
      bio: null,
      contactUrl: null,
      cityId: null,
      isVerified: false,
      archivedAt: archived ? "2026-01-01T00:00:00.000Z" : null,
    },
    membershipRole: role,
    capabilities: getOrganizerCapabilities(role, archived),
  };
}

describe("organizer contexts", () => {
  it("allows only contexts where the backend grants trip creation", () => {
    const available = [context("person"), context("club-archived", "owner", true), context("club-active", "trip_organizer")];
    expect(getCreatableOrganizerContexts(available).map((item) => item.organizer.id)).toEqual(["person", "club-active"]);
  });

  it("selects the requested available club and falls back for an unknown or revoked ID", () => {
    const available = [context("person"), context("club")];
    expect(selectOrganizerContext(available, "club")?.organizer.id).toBe("club");
    expect(selectOrganizerContext(available, "other")?.organizer.id).toBe("person");
    expect(selectOrganizerContext([], "club")).toBeUndefined();
  });

  it("rejects stale organizer IDs restored from a local draft", () => {
    const available = [context("person"), context("club")];
    expect(isAvailableOrganizerContext(available, "club")).toBe(true);
    expect(isAvailableOrganizerContext(available, "revoked-club")).toBe(false);
  });
});
