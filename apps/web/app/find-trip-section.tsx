"use client";

import { trackGoal } from "./lib/metrika";
import Link from "next/link";
import { useMemo, useState } from "react";
import type { City, TripDetail } from "@biketrips/domain";

import { CitySelector } from "./city-selector";
import { getCityHref, getCitySeoContent } from "./lib/city-catalog";
import { getTripCardProps } from "./lib/components";
import {
  initialRouteFilters,
  matchesCityFilter,
  matchesRouteFilters,
} from "./lib/trip-filters";
import type { TripReturnPath } from "./lib/trip-links";
import { Button, LinkButton, TripCard } from "./ui/components";
import { RouteFilterBar, type RouteFilterValue } from "./ui/route-filter-bar";
import { TripDetailsModal } from "./ui/trip-details-modal";
import { useTripModal } from "./ui/use-trip-modal";
import styles from "./find-trip-section.module.css";
import filterStyles from "./ui/route-filters.module.css";

export function FindTripSection({
  trips,
  isAuthenticated = false,
  currentUserId,
  cities,
  selectedCity,
  catalogPath = "/",
  filterCitiesLocally = false,
  title = "Ближайшие велопоездки и покатушки",
  description = "Настройте дистанцию, сложность и покрытие — карточки обновятся сразу.",
  headingLevel = "h2",
}: {
  trips: TripDetail[];
  isAuthenticated?: boolean;
  currentUserId?: string;
  cities: City[];
  selectedCity: City | null;
  catalogPath?: TripReturnPath;
  filterCitiesLocally?: boolean;
  title?: string;
  description?: string;
  headingLevel?: "h1" | "h2";
}) {
  const [filters, setFilters] = useState<RouteFilterValue>(initialRouteFilters);
  const [homeSelectedCity, setHomeSelectedCity] = useState<City | null>(selectedCity);
  const activeCity = filterCitiesLocally ? homeSelectedCity : selectedCity;
  const Heading = headingLevel;
  const {
    selectedTrip,
    savedChanges,
    openTrip,
    closeTrip,
    acknowledgeSavedChanges,
  } = useTripModal(trips, catalogPath, "feed");

  const cityTrips = useMemo(
    () => trips.filter((trip) => matchesCityFilter(trip, activeCity?.id ?? null)),
    [activeCity, trips],
  );
  const filteredTrips = useMemo(
    () => cityTrips.filter((trip) => matchesRouteFilters(trip, filters)),
    [cityTrips, filters],
  );

  return (
    <section className={styles.pattern} aria-labelledby="rides-title">
      <header className={styles.header}>
        <div>
          <Heading id="rides-title">{title}</Heading>
          <p>{description}</p>
        </div>
        <div className={styles.headerMeta}>
          {filterCitiesLocally && activeCity ? (
            <Link className={styles.cityPageLink} href={getCityHref(activeCity.slug)}>
              Открыть страницу «{getCitySeoContent(activeCity).h1}» →
            </Link>
          ) : null}
          <strong className={styles.count}>{filteredTrips.length} из {cityTrips.length}</strong>
        </div>
      </header>

      <div className={filterStyles.findTripFilters}>
        <CitySelector
          cities={cities}
          selectedCity={activeCity}
          allowAll={filterCitiesLocally}
          onChange={filterCitiesLocally ? setHomeSelectedCity : undefined}
        />
        <RouteFilterBar
          value={filters}
          onChange={(next) => {
            trackGoal("filter_apply");
            setFilters(next);
          }}
        />
      </div>

      {filteredTrips.length > 0 ? (
        <section className={styles.results} aria-label="Найденные поездки">
          {filteredTrips.map((trip) => (
            <TripCard
              {...getTripCardProps(trip)}
              key={trip.id}
              onOpen={() => openTrip(trip)}
            />
          ))}
        </section>
      ) : cityTrips.length === 0 ? (
        <section className={styles.empty}>
          <h2>Пока нет ближайших поездок</h2>
          <p>
            {activeCity
              ? `${activeCity.name}: создайте первую поездку или выберите другой город.`
              : "Создайте первую поездку или выберите конкретный город."}
          </p>
          <LinkButton
            className={styles.emptyAction}
            href={activeCity ? `/trips/new?city=${encodeURIComponent(activeCity.slug)}` : "/trips/new"}
          >
            Создать поездку
          </LinkButton>
        </section>
      ) : (
        <section className={styles.empty}>
          <h2>Подходящих поездок нет</h2>
          <p>Попробуйте расширить диапазон или сбросить выбранные параметры.</p>
          <Button
            className={styles.emptyAction}
            tone="secondary"
            type="button"
            onClick={() => setFilters(initialRouteFilters)}
          >
            Сбросить фильтры
          </Button>
        </section>
      )}

      {selectedTrip ? (
        <TripDetailsModal
          open
          trip={selectedTrip}
          coverImage={getTripCardProps(selectedTrip).coverImage}
          isAuthenticated={isAuthenticated}
          currentUserId={currentUserId}
          onClose={closeTrip}
          returnPath={catalogPath}
          returnScope="feed"
          savedChanges={savedChanges}
          onSavedConfirmationClose={acknowledgeSavedChanges}
        />
      ) : null}
    </section>
  );
}
