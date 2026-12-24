import type { TripDetail } from "@biketrips/domain";

import { LinkButton } from "./components";
import styles from "./trip-details.module.css";

/** Imported trips take sign-ups in the organizer's Telegram, not on the site. */
export function ExternalRegistration({ trip }: { trip: TripDetail }) {
  const registrationUrl = trip.externalRegistrationUrl ?? trip.sourceUrl;

  return (
    <>
      <p className={styles.joinKicker}>
        {trip.status === "cancelled" ? "Поездка отменена" : "Запись у организатора"}
      </p>
      <div className={styles.importNotice}>
        <strong>Анонс из Telegram</strong>
        <p>
          {trip.managementMode === "organizer"
            ? "Клуб управляет этой поездкой на BikeTrips. Запись и вопросы — у организатора."
            : "Поездка добавлена из публичного анонса. Уточняйте детали и записывайтесь у организатора."}
          {trip.sourceUrl ? (
            <>
              {" "}
              <a data-club-activity="source" href={trip.sourceUrl} target="_blank" rel="noopener noreferrer">
                Исходный пост ↗
              </a>
            </>
          ) : null}
        </p>
      </div>
      {registrationUrl && trip.status !== "cancelled" ? (
        <LinkButton activity="registration" className={styles.joinButton} href={registrationUrl} size="large">
          Записаться у организатора
        </LinkButton>
      ) : null}
    </>
  );
}
