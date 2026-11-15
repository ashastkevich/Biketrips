import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";

import { FindTripSection } from "../../find-trip-section";
import { getCurrentUser, getCities, getTrip, getTripFeed } from "../../lib/api";
import { AppTopbar } from "../../lib/app-topbar";
import { fallbackCities, selectCity } from "../../lib/cities";
import {
  findCityBySlug,
  getCityHref,
  getCitySeoContent,
} from "../../lib/city-catalog";
import { baseOpenGraph } from "../../lib/site";
import { getCityJsonLd } from "../../lib/structured-data";
import { JsonLd } from "../../ui/json-ld";
import styles from "./city-page.module.css";

interface CityPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

async function getCityContext(slug: string) {
  const citiesResult = await getCities();
  const cities = citiesResult.data.length > 0 ? citiesResult.data : fallbackCities;
  return { city: findCityBySlug(cities, slug), cities };
}

export async function generateMetadata({ params }: CityPageProps): Promise<Metadata> {
  const { slug } = await params;
  const { city } = await getCityContext(slug);

  if (!city) notFound();

  const tripsResult = await getTripFeed({ city: city.slug });

  const copy = getCitySeoContent(city);
  const canonical = getCityHref(city.slug);

  return {
    title: copy.title,
    description: copy.description,
    alternates: { canonical },
    openGraph: {
      ...baseOpenGraph,
      url: canonical,
      title: copy.title,
      description: copy.description,
    },
    // A valid city stays reachable while it has no inventory, but an empty feed is not a search landing page.
    ...(tripsResult.data.length === 0 ? { robots: { index: false, follow: true } } : {}),
  };
}

export default async function CityPage({ params, searchParams }: CityPageProps) {
  const { slug } = await params;
  const [query, { city, cities }, currentUser] = await Promise.all([
    searchParams,
    getCityContext(slug),
    getCurrentUser(),
  ]);

  if (!city) notFound();

  const requestedTripSlug = Array.isArray(query.trip) ? query.trip[0] : query.trip;
  const [tripsResult, requestedTripResult] = await Promise.all([
    getTripFeed({ city: city.slug }),
    query.scope === "feed" && requestedTripSlug ? getTrip(requestedTripSlug) : null,
  ]);

  if (requestedTripResult?.source === "not_found") notFound();
  if (requestedTripResult?.source === "unavailable") {
    throw new Error(requestedTripResult.error ?? "Сервис поездок временно недоступен");
  }

  const trips =
    requestedTripResult?.data &&
    !tripsResult.data.some((trip) => trip.id === requestedTripResult.data?.id)
      ? [...tripsResult.data, requestedTripResult.data]
      : tripsResult.data;
  const copy = getCitySeoContent(city);
  const cityPath = getCityHref(city.slug);

  return (
    <>
      <AppTopbar />

      <main className={`shell app-content-shell ${styles.page}`}>
        <JsonLd data={getCityJsonLd(city)} />

        <nav className={styles.breadcrumbs} aria-label="Хлебные крошки">
          <Link href="/">BikeTrips</Link>
          <span aria-hidden="true">/</span>
          <span aria-current="page">{copy.h1}</span>
        </nav>

        <div id="rides">
          <FindTripSection
            trips={trips}
            isAuthenticated={currentUser !== null}
            currentUserId={currentUser?.id}
            cities={cities}
            selectedCity={selectCity(cities, city.slug)}
            catalogPath={cityPath}
            headingLevel="h1"
            title={copy.h1}
            description="Выбирайте по дате, маршруту, дистанции, темпу и сложности."
          />
        </div>

      </main>
    </>
  );
}
