import type { MetadataRoute } from "next";

import { legalDocuments } from "./legal/legal-documents";
import { getCities, getPublicTrips } from "./lib/api";
import { fallbackCities } from "./lib/cities";
import { getCityHref } from "./lib/city-catalog";
import { getOrganizerHref } from "./lib/organizer-links";
import { SITE_URL } from "./lib/site";
import { getTripHref } from "./lib/trip-links";

// Rendered per request: the trip list changes as trips are published and finished.
export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [{ data: trips }, citiesResult] = await Promise.all([getPublicTrips(), getCities()]);
  const cities = citiesResult.data.length > 0 ? citiesResult.data : fallbackCities;
  const nonEmptyCityIds = new Set(trips.map((trip) => trip.cityId));
  // Organizers with an upcoming public trip; their pages list those trips.
  const organizerReferences = [...new Set(trips.map((trip) => trip.organizerSlug ?? trip.organizerId).filter((id) => id !== null))];

  return [
    { url: `${SITE_URL}/`, changeFrequency: "daily", priority: 1 },
    ...cities.filter((city) => nonEmptyCityIds.has(city.id)).map((city) => ({
      url: `${SITE_URL}${getCityHref(city.slug)}`,
      changeFrequency: "daily" as const,
      priority: 0.9,
    })),
    ...trips.map((trip) => ({
      url: `${SITE_URL}${getTripHref(trip)}`,
      changeFrequency: "daily" as const,
      priority: 0.8,
    })),
    ...organizerReferences.map((reference) => ({
      url: `${SITE_URL}${getOrganizerHref(reference)}`,
      changeFrequency: "weekly" as const,
      priority: 0.5,
    })),
    ...legalDocuments.map((document) => ({
      url: `${SITE_URL}/legal/${document.slug}`,
      changeFrequency: "yearly" as const,
      priority: 0.2,
    })),
  ];
}
