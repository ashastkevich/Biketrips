import { describe, expect, it } from "vitest";

import { matchesCityFilter } from "./trip-filters";

describe("matchesCityFilter", () => {
  const moscowTrip = { cityId: "moscow-id" } as Parameters<typeof matchesCityFilter>[0];

  it("keeps every trip when all cities are selected", () => {
    expect(matchesCityFilter(moscowTrip, null)).toBe(true);
  });

  it("keeps only trips from the selected city", () => {
    expect(matchesCityFilter(moscowTrip, "moscow-id")).toBe(true);
    expect(matchesCityFilter(moscowTrip, "petersburg-id")).toBe(false);
  });
});
