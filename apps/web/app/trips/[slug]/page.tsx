import type { Metadata } from "next";
import { canRegisterOnSite, isPastTrip, type ParticipantStatus, type TripDetail } from "@biketrips/domain";
import Link from "next/link";
import { revalidatePath } from "next/cache";
import { notFound, redirect } from "next/navigation";

import { AppTopbar } from "../../lib/app-topbar";
import { DataNotice, getTripCardProps } from "../../lib/components";
import {
  cancelParticipation,
  getCities,
  getCurrentUser,
  getTrip,
  joinTrip,
  previewTripSourceRevision,
  reviewTripSourceRevision,
  takeOverTrip,
  updateParticipantStatus,
  updateTripStatus,
} from "../../lib/api";
import { fallbackCities } from "../../lib/cities";
import { getCityHref } from "../../lib/city-catalog";
import { formattedTextToPlain } from "../../lib/formatted-text";
import { difficultyLabels } from "../../lib/labels";
import { baseOpenGraph, getSocialImage, noIndexMetadata, truncateMetaText } from "../../lib/site";
import { getTripJsonLd } from "../../lib/structured-data";
import { DEFAULT_TRIP_TIME_ZONE } from "../../lib/trip-time";
import { getTripEditHref, getTripHref } from "../../lib/trip-links";
import { Alert, Button, CapacityIndicator, LinkButton } from "../../ui/components";
import { ExternalRegistration } from "../../ui/external-registration";
import { JsonLd } from "../../ui/json-ld";
import { JoinSignInButton } from "../../ui/join-sign-in-button";
import { JoinSuccessGoal } from "../../ui/join-success-goal";
import { OrganizerParticipants } from "../../ui/organizer-participants";
import { TripDetailsCard } from "../../ui/trip-details-card";
import tripDetailsStyles from "../../ui/trip-details.module.css";

interface TripPageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

const participationTitles: Record<ParticipantStatus, string> = {
  confirmed: "Вы записаны",
  pending: "Заявка отправлена",
  waitlisted: "Вы в листе ожидания",
  cancelled: "Запись отменена",
};

const participationDescriptions: Record<ParticipantStatus, string> = {
  confirmed: "Поездка добавлена в ваш список.",
  pending: "Организатор подтвердит заявку.",
  waitlisted: "Сообщим, если освободится место.",
  cancelled: "",
};

const joinedTitles: Record<ParticipantStatus, string> = {
  confirmed: "Вы записаны на поездку",
  pending: "Заявка отправлена",
  waitlisted: "Вы в листе ожидания",
  cancelled: "Запись отменена",
};

const cancelParticipationLabels: Record<ParticipantStatus, string> = {
  confirmed: "Отменить запись",
  pending: "Отозвать заявку",
  waitlisted: "Покинуть лист ожидания",
  cancelled: "",
};

const participantUpdateNotices: Partial<Record<ParticipantStatus, string>> = {
  confirmed: "Участник подтверждён.",
  cancelled: "Заявка отклонена.",
};

function readQueryValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function describeParticipantUpdateError(error: unknown): string {
  const message = error instanceof Error ? error.message : "";
  if (message.includes("no free places")) {
    return "Свободных мест нет. Увеличьте лимит участников в настройках поездки.";
  }
  return "Не удалось изменить статус участника. Попробуйте ещё раз.";
}

function hasFlag(value: string | string[] | undefined): boolean {
  return value === "1" || (Array.isArray(value) && value.includes("1"));
}

const indexableStatuses = new Set<TripDetail["status"]>(["published", "cancelled", "finished"]);

function isIndexableTrip(trip: TripDetail): boolean {
  return trip.moderationStatus === "approved" && indexableStatuses.has(trip.status);
}

function getTripSocialImage(trip: TripDetail) {
  const publicCover = trip.status === "published" || (trip.status === "finished" && trip.moderationStatus === "approved");
  return getSocialImage(publicCover ? getTripCardProps(trip).coverImage : null, trip.title);
}

function formatTripDate(startDateTime: string): string {
  return new Date(startDateTime).toLocaleDateString("ru-RU", {
    timeZone: DEFAULT_TRIP_TIME_ZONE,
    day: "numeric",
    month: "long",
  });
}

function describeTrip(trip: TripDetail): string {
  const parts = [
    `Велопоездка ${formatTripDate(trip.startDateTime)}, ${trip.city}`,
  ];
  if (trip.distanceKm !== null) parts.push(`${trip.distanceKm} км`);
  if (trip.difficulty) parts.push(`сложность: ${difficultyLabels[trip.difficulty].toLowerCase()}`);
  if (trip.paceMin && trip.paceMax) {
    const pace = trip.paceMin === trip.paceMax ? `${trip.paceMin}` : `${trip.paceMin}–${trip.paceMax}`;
    parts.push(`темп ${pace} км/ч`);
  }
  if (trip.startLocationName) parts.push(`старт: ${trip.startLocationName}`);

  const summary = `${parts.join(", ")}.`;
  const details = formattedTextToPlain(trip.description).replace(/\s+/g, " ").trim();
  const text = details ? `${summary} ${details}` : summary;

  return truncateMetaText(text);
}

export async function generateMetadata({ params }: TripPageProps): Promise<Metadata> {
  const { slug } = await params;
  const result = await getTrip(slug);

  // Resolve a genuine missing trip before streaming starts, otherwise the shell can return 200.
  if (result.source === "not_found") notFound();
  if (result.source === "unavailable") {
    throw new Error(result.error ?? "Сервис поездок временно недоступен");
  }

  const trip = result.data;
  if (!trip) notFound();

  const title = `${trip.title} — ${trip.city}, ${formatTripDate(trip.startDateTime)}`;
  const description = describeTrip(trip);
  const canonical = getTripHref(trip);
  const image = getTripSocialImage(trip);

  return {
    title,
    description,
    alternates: { canonical },
    openGraph: { ...baseOpenGraph, type: "article", url: canonical, title, description, images: image },
    ...(isIndexableTrip(trip) ? {} : noIndexMetadata),
  };
}

export default async function TripPage({ params, searchParams }: TripPageProps) {
  const { slug } = await params;
  const query = await searchParams;
  const [result, currentUser, citiesResult] = await Promise.all([
    getTrip(slug),
    getCurrentUser(),
    getCities(),
  ]);

  if (result.source === "not_found") notFound();
  if (result.source === "unavailable") {
    throw new Error(result.error ?? "Сервис поездок временно недоступен");
  }

  const trip = result.data;
  if (!trip) notFound();
  const cities = citiesResult.data.length > 0 ? citiesResult.data : fallbackCities;
  const city = cities.find((item) => item.id === trip.cityId);
  const tripId = trip.id;
  const coverImage = getTripCardProps(trip).coverImage;
  const isPast = isPastTrip(trip);
  const isOrganizer = trip.viewerCapabilities.canViewPrivate ?? trip.viewerCapabilities.canManageParticipants;
  const canEdit = !isPast && trip.viewerCapabilities.canEditTrip;
  const recipient = trip.organizer;
  const canTakeOver = !isPast && currentUser?.role === "user" && trip.viewerCapabilities.canTakeOver && recipient;
  const canReviewSource = canEdit && trip.hasSourceRevision &&
    (currentUser?.role === "admin" || (trip.managementMode === "organizer" && trip.sourceSyncMode !== "locked"));
  const canRestore = canEdit && trip.managementMode === "organizer" && trip.source === "telegram_import" &&
    trip.sourceSyncMode !== "locked" && trip.status === "published";
  const proposal = canReviewSource || canRestore ? await previewTripSourceRevision(tripId) : null;
  const hasParticipantLimit = trip.capacity !== null;
  const placesLeft = Math.max((trip.capacity ?? 0) - trip.confirmedParticipants, 0);
  const waitlist = hasParticipantLimit && placesLeft === 0;
  const canCancelTrip = canEdit && trip.status !== "cancelled";
  const myParticipation = trip.participants.find(
    (participant) => participant.userId === currentUser?.id && participant.status !== "cancelled",
  );
  const canChangeParticipation = trip.status !== "cancelled" && trip.status !== "finished";
  const joinLabel = waitlist ? "Встать в лист ожидания" : "Записаться";
  const participantError = readQueryValue(query.participantError);
  const participantSuccess =
    participantUpdateNotices[readQueryValue(query.participantUpdated) as ParticipantStatus];
  const participantNotice = participantError
    ? { tone: "danger" as const, text: participantError }
    : participantSuccess
      ? { tone: "success" as const, text: participantSuccess }
      : undefined;

  async function joinAction() {
    "use server";

    let destination = `/trips/${slug}?joined=1`;

    try {
      await joinTrip(tripId);
      // Drop cached feed/profile pages so going back does not show the old signup state.
      revalidatePath("/", "layout");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Не удалось записаться";
      destination = `/trips/${slug}?joinError=${encodeURIComponent(message)}`;
    }

    redirect(destination);
  }

  async function cancelParticipationAction() {
    "use server";

    let destination = `/trips/${slug}?left=1`;

    try {
      await cancelParticipation(tripId);
      revalidatePath("/", "layout");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Не удалось отменить запись";
      destination = `/trips/${slug}?leaveError=${encodeURIComponent(message)}`;
    }

    redirect(destination);
  }

  async function updateParticipantAction(formData: FormData) {
    "use server";

    const participantId = formData.get("participantId");
    const status = formData.get("status");

    if (typeof participantId !== "string" || (status !== "confirmed" && status !== "cancelled")) {
      redirect(`/trips/${slug}`);
    }

    let destination = `/trips/${slug}?participantUpdated=${status}`;

    try {
      await updateParticipantStatus(tripId, participantId, status);
    } catch (error) {
      destination = `/trips/${slug}?participantError=${encodeURIComponent(
        describeParticipantUpdateError(error),
      )}`;
    }

    redirect(destination);
  }

  async function cancelTripAction() {
    "use server";

    let destination = `/trips/${slug}?cancelled=1`;

    try {
      await updateTripStatus(tripId, "cancel");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Не удалось отменить поездку";
      destination = `/trips/${slug}?cancelError=${encodeURIComponent(message)}`;
    }

    redirect(destination);
  }

  async function takeOverAction() {
    "use server";
    let destination = `/trips/${tripId}?takenOver=1`;
    if (!recipient || !canTakeOver) notFound();
    try {
      await takeOverTrip(tripId, recipient.id);
      revalidatePath("/", "layout");
    } catch (error) {
      destination = `/trips/${tripId}?takeoverError=${encodeURIComponent(error instanceof Error ? error.message : "Не удалось взять управление")}`;
    }
    redirect(destination);
  }

  async function reviewSourceAction(formData: FormData) {
    "use server";
    const apply = formData.get("apply") === "true";
    let destination = `/trips/${tripId}?sourceReviewed=${apply ? "applied" : "dismissed"}`;
    try {
      const groups = formData.has("chooseGroups") ? formData.getAll("group").map(String) : undefined;
      await reviewTripSourceRevision(tripId, apply, String(formData.get("version") ?? ""), groups);
      revalidatePath("/", "layout");
    } catch (error) {
      destination = `/trips/${tripId}?sourceError=${encodeURIComponent(error instanceof Error ? error.message : "Не удалось обработать версию источника")}`;
    }
    redirect(destination);
  }

  return (
    <>
      <AppTopbar />

      <main className="shell app-content-shell detail-shell">
        {isIndexableTrip(trip) ? (
          <JsonLd
            data={getTripJsonLd(
              trip,
              { description: describeTrip(trip), image: getTripSocialImage(trip) },
              city,
            )}
          />
        ) : null}
        <nav className={tripDetailsStyles.breadcrumbs} aria-label="Хлебные крошки">
          <Link href="/">BikeTrips</Link>
          {city ? (
            <>
              <span aria-hidden="true">/</span>
              <Link href={getCityHref(city.slug)}>{city.name}</Link>
            </>
          ) : null}
          <span aria-hidden="true">/</span>
          <span aria-current="page">{trip.title}</span>
        </nav>
        <DataNotice source={result.source} error={result.error} />
        {hasFlag(query.takenOver) ? <Alert title={recipient?.kind === "club" ? "Управление передано клубу" : "Управление передано организатору"} tone="success">Теперь доступна проверка новых версий из источника.</Alert> : null}
        {query.takeoverError ? <Alert title="Не удалось взять управление" tone="danger">{readQueryValue(query.takeoverError)}</Alert> : null}
        {proposal ? (
          <details key={proposal.version} open={!proposal.restore}>
            <summary>{proposal.restore ? "Снова обновлять из Telegram" : "Сравнить с Telegram"}</summary>
            <Alert title={proposal.restore ? "Ручные изменения на сайте" : proposal.kind === "cancellation" ? "В источнике поездку отменили" : "Анонс изменился"} tone="warning">
              {proposal.kind === "cancellation" ? (
                <p>Подтверждение отменит поездку на сайте и отправит уведомление участникам.</p>
              ) : proposal.kind === "unrecognized" ? (
                <p>Анонс удалён или не распознан. Проверьте исходный пост перед решением.</p>
              ) : (
                <>
                  <p>Организатор и ведущие сохранятся. Время указано по Москве.</p>
                  {proposal.restore ? <p>Выберите поля, чтобы заменить их значениями последнего анонса. Дальше действует режим обновления поездки.</p> : null}
                  {proposal.changes.some(change => change.group === "registration") ?
                    <p>Проверьте адрес записи. Ссылка изменится только при явном выборе этого пункта.</p> : null}
                  {proposal.changes.map(change => {
                    const show = (value: string | null) => change.field === "startAt" && value
                      ? new Date(value).toLocaleString("ru-RU", { timeZone: "Europe/Moscow" })
                      : value || "Не указано";
                    return <details key={change.field} open={change.field !== "description"} style={{ overflowWrap: "anywhere" }}>
                      <summary>{change.label}</summary>
                      <p><strong>Сейчас</strong> · {show(change.before)}</p>
                      <p><strong>В источнике</strong> · {show(change.after)}</p>
                    </details>;
                  })}
                </>
              )}
              {proposal.blocked === "extraction" ? <p>Не удалось прочитать новую редакцию анонса. Повторим при следующей проверке.</p> : null}
              {proposal.blocked === "moderation" ? <p>Сначала дождитесь проверки предыдущих правок модератором.</p> : null}
              {!proposal.blocked && !proposal.canApply && proposal.kind !== "unrecognized" ? <p>Нет изменений, которые можно применить автоматически.</p> : null}
              <form action={reviewSourceAction} key={proposal.version} hidden={Boolean(proposal.blocked)}>
                {proposal.kind === "trip" && proposal.canApply ? (
                  <fieldset className={tripDetailsStyles.revisionChoices}>
                    <legend>Что обновить из Telegram</legend>
                    <input type="hidden" name="chooseGroups" value="true" />
                    {Array.from(new Set(proposal.changes.map(change => change.group))).map(group => {
                      const members = proposal.changes.filter(change => change.group === group);
                      const conflict = members.some(change => change.conflict) || (group === "description" && proposal.changes.some(change => change.conflict));
                      const clears = members.some(change => change.clearsValue);
                      return (
                        <label key={group}>
                          <input type="checkbox" name="group" value={group} defaultChecked={!proposal.restore && group !== "registration" && !conflict && !clears} />
                          <span>{members.map(change => change.label).join(", ")}
                            {conflict ? " · изменено на сайте" : ""}
                            {clears ? " · в анонсе больше нет данных" : ""}
                          </span>
                        </label>
                      );
                    })}
                    <p>Неотмеченные данные останутся как на сайте.</p>
                  </fieldset>
                ) : null}
                <input type="hidden" name="version" value={proposal.version} />
                {proposal.canApply ? <Button name="apply" value="true" type="submit">
                  {proposal.kind === "cancellation" ? "Подтвердить отмену поездки" : "Применить изменения"}
                </Button> : null}{" "}
                {!proposal.restore ? <Button name="apply" value="false" type="submit" tone="secondary">Оставить текущую версию</Button> : null}
              </form>
            </Alert>
          </details>
        ) : canReviewSource ? <Alert title="Не удалось загрузить изменения" tone="warning">Обновите страницу для повторной проверки.</Alert> : null}
        {query.sourceReviewed ? <Alert title="Версия источника обработана" tone="success">Решение сохранено.</Alert> : null}
        {query.sourceError ? <Alert title="Не удалось обработать версию" tone="danger">{readQueryValue(query.sourceError)}</Alert> : null}
        {hasFlag(query.joined) && myParticipation ? (
          <Alert title={joinedTitles[myParticipation.status]} tone="success">
            <JoinSuccessGoal />
            {participationDescriptions[myParticipation.status]}
          </Alert>
        ) : null}
        {hasFlag(query.left) && !myParticipation ? (
          <Alert title="Запись отменена" tone="success">
            Если планы изменятся, вы сможете записаться снова.
          </Alert>
        ) : null}
        {query.leaveError ? (
          <Alert title="Не удалось отменить запись" tone="danger">
            {Array.isArray(query.leaveError) ? query.leaveError[0] : query.leaveError}
          </Alert>
        ) : null}
        {query.joinError ? (
          <Alert title="Не удалось записаться" tone="danger">
            {Array.isArray(query.joinError) ? query.joinError[0] : query.joinError}
          </Alert>
        ) : null}
        {hasFlag(query.cancelled) ? (
          <Alert title="Поездка отменена" tone="success">
            Участники увидят обновлённый статус поездки.
          </Alert>
        ) : null}
        {query.cancelError ? (
          <Alert title="Не удалось отменить поездку" tone="danger">
            {Array.isArray(query.cancelError) ? query.cancelError[0] : query.cancelError}
          </Alert>
        ) : null}

        <TripDetailsCard
          trip={trip}
          coverImage={coverImage}
          titleId="trip-page-title"
          headingLevel="h1"
          className={tripDetailsStyles.pageCard}
          aside={
            <aside
              className={tripDetailsStyles.join}
              aria-label={isOrganizer ? "Участники поездки" : isPast ? "Статус поездки" : "Запись на поездку"}
            >
              {isOrganizer ? (
                <>
                  <p className={tripDetailsStyles.joinKicker}>{isPast ? "Поездка завершена" : "Участники"}</p>
                  <p className={tripDetailsStyles.participantCount}>
                    Записались: <strong>{trip.confirmedParticipants}</strong>
                    {hasParticipantLimit ? ` из ${trip.capacity}` : " участников"}
                  </p>
                  {hasParticipantLimit ? (
                    <CapacityIndicator
                      className={tripDetailsStyles.capacity}
                      capacity={trip.capacity!}
                      confirmed={trip.confirmedParticipants}
                    />
                  ) : null}
                  <OrganizerParticipants
                    trip={trip}
                    updateAction={canCancelTrip ? updateParticipantAction : undefined}
                    notice={participantNotice}
                  />
                  {canEdit ? (
                    <LinkButton
                      className={tripDetailsStyles.joinButton}
                      href={getTripEditHref(trip, { returnTo: "/", scope: "feed" })}
                      tone="secondary"
                    >
                      Редактировать поездку
                    </LinkButton>
                  ) : null}
                  {canCancelTrip ? (
                    <form action={cancelTripAction}>
                      <Button className={tripDetailsStyles.joinButton} tone="danger" type="submit">
                        Отменить поездку
                      </Button>
                    </form>
                  ) : null}
                </>
              ) : isPast ? (
                <p className={tripDetailsStyles.joinKicker}>Поездка завершена</p>
              ) : !canRegisterOnSite(trip) ? (
                <>
                  <ExternalRegistration trip={trip} />
                  {canEdit && currentUser?.role === "admin" ? (
                    <LinkButton
                      className={tripDetailsStyles.joinButton}
                      href={getTripEditHref(trip, { returnTo: "/", scope: "feed" })}
                      tone="secondary"
                    >
                      Редактировать поездку
                    </LinkButton>
                  ) : null}
                </>
              ) : (
                <>
                  <p className={tripDetailsStyles.joinKicker}>
                    {myParticipation
                      ? "Ваша запись"
                      : waitlist
                        ? "Места закончились"
                        : "Можно присоединиться"}
                  </p>
                  {hasParticipantLimit ? (
                    <CapacityIndicator
                      className={tripDetailsStyles.capacity}
                      capacity={trip.capacity!}
                      confirmed={trip.confirmedParticipants}
                    />
                  ) : (
                    <p className={tripDetailsStyles.participantCount}>
                      Записались: <strong>{trip.confirmedParticipants}</strong> участников
                    </p>
                  )}
                  {myParticipation ? (
                    <div className={tripDetailsStyles.success} role="status">
                      <span aria-hidden="true">✓</span>
                      <h3>{participationTitles[myParticipation.status]}</h3>
                      <p>{participationDescriptions[myParticipation.status]}</p>
                      {canChangeParticipation ? (
                        <form action={cancelParticipationAction}>
                          <Button
                            className={`${tripDetailsStyles.joinButton} ${tripDetailsStyles.successButton}`}
                            tone="secondary"
                            type="submit"
                          >
                            {cancelParticipationLabels[myParticipation.status]}
                          </Button>
                        </form>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      {currentUser ? (
                        <form action={joinAction}>
                          <Button className={tripDetailsStyles.joinButton} size="large" type="submit">
                            {joinLabel}
                          </Button>
                        </form>
                      ) : (
                        <JoinSignInButton
                          className={tripDetailsStyles.joinButton}
                          returnTo={getTripHref(trip)}
                        >
                          {joinLabel}
                        </JoinSignInButton>
                      )}
                      <p className={tripDetailsStyles.joinNote}>
                        {trip.registrationMode === "automatic"
                          ? "Запись подтвердится сразу"
                          : "Организатор подтвердит заявку"}
                      </p>
                      <p className={tripDetailsStyles.contactsNote}>
                        Организатор увидит контакты из вашего{" "}
                        <Link href="/profile">профиля</Link>: телефон, почту и Telegram.
                      </p>
                    </>
                  )}
                </>
              )}
              {canTakeOver && recipient ? (
                <details className={tripDetailsStyles.management}>
                  <summary>Управление поездкой</summary>
                  <p>«{recipient.displayName}» сможет редактировать эту поездку в BikeTrips. Изменения из Telegram будут ждать подтверждения. Остальные поездки продолжат импортироваться как раньше.</p>
                  <form action={takeOverAction}>
                    <Button type="submit" tone="secondary" size="small">Управлять поездкой в BikeTrips</Button>
                  </form>
                </details>
              ) : null}
            </aside>
          }
        />
      </main>
    </>
  );
}
