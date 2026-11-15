import type { Metadata } from "next";

import { FindTripSection } from "./find-trip-section";
import { cookies } from "next/headers";
import Image from "next/image";
import { HomeHeader } from "./home-header";
import { getCities, getCurrentUser, getTrip, getTripFeed } from "./lib/api";
import { CITY_COOKIE_NAME, fallbackCities } from "./lib/cities";
import { ArrowIcon } from "./lib/components";
import { CreateTripLauncher } from "./lib/create-trip-launcher";
import { LinkButton } from "./ui/components";
import { ScrollToHash } from "./ui/scroll-to-hash";
import { baseOpenGraph, DEFAULT_DESCRIPTION, SITE_NAME } from "./lib/site";
import { getHomeJsonLd } from "./lib/structured-data";
import { JsonLd } from "./ui/json-ld";
import styles from "./home.module.css";

export const metadata: Metadata = {
  title: {
    absolute: "Велопоездки и покатушки — афиша совместных поездок",
  },
  description: DEFAULT_DESCRIPTION,
  alternates: { canonical: "/" },
  openGraph: {
    ...baseOpenGraph,
    url: "/",
    title: `${SITE_NAME} — велопоездки и покатушки`,
    description: DEFAULT_DESCRIPTION,
  },
};

interface HomePageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function HomePage({ searchParams }: HomePageProps) {
  const [query, cookieStore, currentUser, citiesResult] = await Promise.all([
    searchParams,
    cookies(),
    getCurrentUser(),
    getCities(),
  ]);
  const cities = citiesResult.data.length > 0 ? citiesResult.data : fallbackCities;
  const selectedCitySlug = cookieStore.get(CITY_COOKIE_NAME)?.value;
  const selectedCity = cities.find((city) => city.slug === selectedCitySlug) ?? null;
  const requestedTripSlug = Array.isArray(query.trip) ? query.trip[0] : query.trip;
  const [tripsResult, requestedTripResult] = await Promise.all([
    getTripFeed(),
    query.scope === "feed" && requestedTripSlug ? getTrip(requestedTripSlug) : null,
  ]);
  const trips =
    requestedTripResult?.data &&
    !tripsResult.data.some((trip) => trip.id === requestedTripResult.data?.id)
      ? [...tripsResult.data, requestedTripResult.data]
      : tripsResult.data;
  const isAuthorized = currentUser !== null;

  return (
    <>
      <HomeHeader isAuthorized={isAuthorized} isAdmin={currentUser?.role === "admin"} />

      <section className={styles.hero} id="hero" data-home-hero aria-labelledby="hero-title">
        <Image
          className={styles.heroImage}
          src="/img/hero-cycling-group.webp"
          alt=""
          fill
          preload
          fetchPriority="high"
          sizes="100vw"
        />
        <div className={styles.heroOverlay} aria-hidden="true" />
        <div className={`${styles.heroShell} ${styles.heroContent}`}>
          <h1 id="hero-title">Велопоездки и покатушки в вашем городе</h1>
          <p className={styles.lead}>
            Находите групповые велопоездки по дате, маршруту, дистанции, темпу и уровню подготовки.
            Присоединяйтесь к покатушке или соберите свою компанию.
          </p>

          <div className={styles.heroActions}>
            <LinkButton href="#rides">
              <ArrowIcon />
              Найти поездку
            </LinkButton>
            <CreateTripLauncher tone="secondary" />
          </div>
        </div>
      </section>

      <main>
        <JsonLd data={getHomeJsonLd()} />
        <div className={`page ${styles.section} ${styles.searchSection}`} id="rides">
          <ScrollToHash id="rides" />
          <FindTripSection
            trips={trips}
            isAuthenticated={isAuthorized}
            currentUserId={currentUser?.id}
            cities={cities}
            selectedCity={selectedCity}
            filterCitiesLocally
          />
        </div>

        <section className={styles.howSection} id="how" aria-labelledby="how-title">
          <div className="page">
            <div className={styles.howHead}>
              <h2 id="how-title">Как найти или организовать велопоездку</h2>
              <p>
                BikeTrips собирает поездки в понятную афишу: участник быстро оценивает маршрут, а
                организатор получает одну актуальную ссылку вместо длинной переписки.
              </p>
            </div>

            <div className={styles.steps}>
              <article className={styles.step}>
                <div className={styles.stepNumber}>1</div>
                <h3>Организатор публикует поездку</h3>
                <p>Указывает старт, время, сложность, длину маршрута, темп и лимит мест.</p>
              </article>
              <article className={styles.step}>
                <div className={styles.stepNumber}>2</div>
                <h3>Участник выбирает подходящую</h3>
                <p>Фильтры и карточки помогают быстро понять, подходит ли поездка по уровню.</p>
              </article>
              <article className={styles.step}>
                <div className={styles.stepNumber}>3</div>
                <h3>Все получают обновления</h3>
                <p>Запись, отмены и изменения маршрута остаются в одной карточке и уведомлениях.</p>
              </article>
            </div>
          </div>
        </section>
      </main>

    </>
  );
}
