import { describe, expect, it } from "vitest";

import { fallbackCities } from "./cities";
import { findCityBySlug, getCityHref, getCitySeoContent } from "./city-catalog";

describe("city catalog", () => {
  it("uses stable public URLs independently of internal API slugs", () => {
    expect(getCityHref("moscow")).toBe("/velopoezdki/moskva");
    expect(getCityHref("saint-petersburg")).toBe("/velopoezdki/saint-petersburg");
    expect(findCityBySlug(fallbackCities, "moskva")?.slug).toBe("moscow");
    expect(findCityBySlug(fallbackCities, "saint-petersburg")?.name).toBe("Санкт-Петербург");
    expect(findCityBySlug(fallbackCities, "unknown")).toBeUndefined();
  });

  it("provides unique search copy for Moscow and Saint Petersburg", () => {
    const moscow = getCitySeoContent(fallbackCities[0]!);
    const petersburg = getCitySeoContent(fallbackCities[1]!);

    expect(moscow.title).toContain("Москве");
    expect(petersburg.title).toContain("Санкт-Петербурге");
    expect(moscow.title).not.toBe(petersburg.title);
    expect(moscow.description).not.toBe(petersburg.description);
    expect(moscow.intro).not.toBe(petersburg.intro);
  });
});
