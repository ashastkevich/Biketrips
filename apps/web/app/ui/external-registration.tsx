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
          Поездка импортирована из Telegram, а не создана на сайте. Запись, вопросы и изменения —
          у организатора в Telegram.
          {trip.sourceUrl ? (
            <>
              {" "}
              <a href={trip.sourceUrl} target="_blank" rel="noopener noreferrer">
                Исходный пост ↗
              </a>
            </>
          ) : null}
        </p>
      </div>
      {registrationUrl && trip.status !== "cancelled" ? (
        <LinkButton className={styles.joinButton} href={registrationUrl} size="large">
          Записаться у организатора
        </LinkButton>
      ) : null}
    </>
  );
}
