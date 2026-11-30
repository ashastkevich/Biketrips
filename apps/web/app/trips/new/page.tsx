import type { Metadata } from "next";
import { noIndexMetadata } from "../../lib/site";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";

import {
  createTrip,
  createTripWithRouteFile,
  getCities,
  getOrganizerAuthState,
  getOrganizerContexts,
  submitTripForReview,
} from "../../lib/api";
import { CITY_COOKIE_NAME, fallbackCities, selectCity } from "../../lib/cities";
import { AppTopbar } from "../../lib/app-topbar";
import { getCreatableOrganizerContexts, selectOrganizerContext } from "../../lib/organizer-contexts";
import { readOptionalFile, readTripInput } from "../../lib/form-data";
import { Alert } from "../../ui/components";
import { TripCreationWizard } from "./trip-creation-wizard";

export const metadata: Metadata = {
  title: "Новая поездка",
  ...noIndexMetadata,
};

async function createTripAction(formData: FormData) {
  "use server";

  let destination = "/trips/new?error=Не удалось создать поездку";

  try {
    const input = readTripInput(formData);
    const routeFile = readOptionalFile(formData, "routeGpxFile");
    const coverImageFile = readOptionalFile(formData, "coverImageFile");
    const trip =
      routeFile || coverImageFile
        ? await createTripWithRouteFile(input, routeFile, coverImageFile)
        : await createTrip(input);
    const submittedTrip = await submitTripForReview(trip.id);
    destination = submittedTrip.status === "published"
      ? `/trips/${encodeURIComponent(submittedTrip.slug)}`
      : "/profile?submitted=1";
  } catch (error) {
    const message = error instanceof Error ? error.message : "Не удалось создать поездку";
    destination = `/trips/new?error=${encodeURIComponent(message)}`;
  }

  redirect(destination);
}

interface NewTripPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function NewTripPage({ searchParams }: NewTripPageProps) {
  const [query, cookieStore, citiesResult, authState, contexts] = await Promise.all([
    searchParams,
    cookies(),
    getCities(),
    getOrganizerAuthState(),
    getOrganizerContexts(),
  ]);
  const error = Array.isArray(query.error) ? query.error[0] : query.error;
  const requestedCity = Array.isArray(query.city) ? query.city[0] : query.city;
  const requestedStep = Array.isArray(query.step) ? query.step[0] : query.step;
  const requestedOrganizer = Array.isArray(query.organizer) ? query.organizer[0] : query.organizer;
  const initialStep = requestedStep === "2" ? 2 : requestedStep === "3" ? 3 : 1;
  const cities = citiesResult.data.length > 0 ? citiesResult.data : fallbackCities;
  const selectedCity = selectCity(
    cities,
    requestedCity ?? cookieStore.get(CITY_COOKIE_NAME)?.value
  );
  const canPublish = authState === "allowed";
  const organizerContexts = getCreatableOrganizerContexts(contexts);
  const selectedOrganizer = selectOrganizerContext(organizerContexts, requestedOrganizer);

  return (
    <>
      <AppTopbar showCreateAction={false} />

      <main className="shell app-content-shell">
        {!canPublish ? (
          <Alert
            title={
              authState === "telegram-required" ? "Привяжите Telegram" : "Отправка после входа"
            }
            tone="warning"
          >
            {authState === "telegram-required"
              ? "Отправлять поездки на модерацию могут пользователи с привязанным Telegram."
              : "Форму можно заполнить без входа. Для отправки потребуется регистрация и привязка Telegram."}
          </Alert>
        ) : null}
        {error ? (
          <Alert title="Не удалось создать поездку" tone="danger">
            {error}
          </Alert>
        ) : null}

        <TripCreationWizard
          action={createTripAction}
          canPublish={canPublish}
          cities={cities}
          initialStep={initialStep}
          initialValues={{ cityId: selectedCity.id, organizerId: selectedOrganizer?.organizer.id ?? "" }}
          isRegistered={authState !== "missing"}
          organizerContexts={organizerContexts}
        />
      </main>
    </>
  );
}
