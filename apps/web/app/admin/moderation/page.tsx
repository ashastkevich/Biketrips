import type { Metadata } from "next";
import type { TripDetail } from "@biketrips/domain";
import { updateTag } from "next/cache";
import Link from "next/link";
import { noIndexMetadata } from "../../lib/site";
import { notFound, redirect } from "next/navigation";

import { AppTopbar } from "../../lib/app-topbar";
import { getCurrentUser, getTripsForModeration, moderateTrip } from "../../lib/api";
import { formatDateTime, formatDifficulty, formatDistance, formatSurfaceComposition } from "../../lib/labels";
import { getOrganizerHref } from "../../lib/organizer-links";
import {
  describeAttributionEditor,
  describeImportSource,
  describeTripLeaders,
  describeTripOrganizer,
} from "../../lib/import-source";
import { getTripEditHref } from "../../lib/trip-links";
import { Alert, Button, LinkButton } from "../../ui/components";
import { FormattedText } from "../../ui/formatted-text";
import { attributionAction } from "./attribution-editor";
import { DuplicateQueue } from "./duplicate-queue";
import { ModerationFields } from "./moderation-fields";
import styles from "./moderation.module.css";

export const metadata: Metadata = {
  title: "Модерация поездок",
  ...noIndexMetadata,
};

async function moderationAction(formData: FormData) {
  "use server";
  const tripId = formData.get("tripId");
  const decision = formData.get("decision");
  const comment = formData.get("comment");
  const imported = formData.get("imported") === "1";
  if (
    typeof tripId !== "string" ||
    (decision !== "approve" && decision !== "request_changes" && decision !== "reject")
  ) {
    redirect("/admin/moderation?error=Некорректное действие");
  }

  try {
    await moderateTrip(tripId, decision, typeof comment === "string" ? comment : "");
  } catch (error) {
    const message = error instanceof Error ? error.message : "Не удалось сохранить решение";
    redirect(`/admin/moderation?error=${encodeURIComponent(message)}`);
  }
  if (decision === "approve") {
    updateTag("public-trips");
  }
  redirect(`/admin/moderation?saved=${imported ? "imported" : "1"}`);
}

/** Who the trip is attributed to: a club or a person, never the source channel. */
function OrganizerFact({ trip }: { trip: TripDetail }) {
  const organizer = describeTripOrganizer(trip.organizer);
  if (!trip.organizer?.slug) return <>{organizer.displayName}</>;
  const username = trip.importedOrganizer?.telegramUsername;
  return (
    <>
      <Link href={getOrganizerHref(trip.organizer.slug)} target="_blank">
        {organizer.displayName}
      </Link>
      {organizer.kindLabel ? ` · ${organizer.kindLabel}` : null}
      {organizer.isVerified ? " · подтверждён" : " · не подтверждён"}
      {username ? (
        <>
          {" · "}
          <a href={`https://t.me/${username}`} target="_blank" rel="noopener noreferrer">
            @{username}
          </a>
        </>
      ) : null}
    </>
  );
}

/** The Telegram channel an imported trip came from and the post itself. */
function ImportSource({ trip }: { trip: TripDetail }) {
  const source = describeImportSource(trip);
  return (
    <>
      {source.channelName ? (
        source.channelUrl ? (
          <a href={source.channelUrl} target="_blank" rel="noopener noreferrer">
            {source.channelName}
          </a>
        ) : (
          source.channelName
        )
      ) : (
        "Канал не определён"
      )}
      {trip.secondaryPostUrls?.length ? (
        <details>
          <summary>Дополнительные публикации · {trip.secondaryPostUrls.length}</summary>
          {trip.secondaryPostUrls.map(url => <p key={url}><a href={url} target="_blank" rel="noreferrer">{url}</a></p>)}
        </details>
      ) : null}
      {source.postUrl ? (
        <>
          {" · "}
          <a href={source.postUrl} target="_blank" rel="noopener noreferrer">
            исходный пост
          </a>
        </>
      ) : null}
    </>
  );
}

/** Named ride leaders, primary first; they are separate from the organizer. */
function LeadersFact({ trip }: { trip: TripDetail }) {
  const leaders = describeTripLeaders(trip.leaders);
  if (leaders.length === 0) return <>Не указаны</>;
  return (
    <>
      {leaders.map((leader, index) => (
        <span key={leader.id}>
          {index > 0 ? ", " : null}
          {leader.slug ? <Link href={getOrganizerHref(leader.slug)} target="_blank">
            {leader.displayName}
          </Link> : leader.displayName}
          {leader.isPrimary ? " · основной" : null}
        </span>
      ))}
    </>
  );
}

interface ModerationPageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export default async function ModerationPage({ searchParams }: ModerationPageProps) {
  const [user, result, query] = await Promise.all([getCurrentUser(), getTripsForModeration(), searchParams]);
  if (!user || user.role !== "admin") notFound();

  const error = Array.isArray(query.error) ? query.error[0] : query.error;

  return (
    <>
      <AppTopbar showCreateAction={false} />
      <main className={`shell app-content-shell ${styles.page}`}>
        <header className={styles.header}>
          <div>
            <p>Администрирование</p>
            <h1>Модерация поездок</h1>
          </div>
          <div className={styles.headerActions}>
            <LinkButton href="/admin/analytics" tone="secondary" size="small">Аналитика</LinkButton>
            <LinkButton href="/admin/registry" tone="secondary" size="small">
              Реестр поездок и клубов
            </LinkButton>
            <LinkButton href="/admin/imports" tone="secondary" size="small">
              Импорт из Telegram
            </LinkButton>
            <LinkButton href="/admin/claims" tone="secondary" size="small">
              Заявки организаторов
            </LinkButton>
            <strong>{result.data.length} на проверке</strong>
          </div>
        </header>

        {query.compared && <Alert tone="success" title="Решение сохранено">Список поездок обновлён.</Alert>}
        <DuplicateQueue />
        {query.saved === "1" ? (
          <Alert title="Решение сохранено" tone="success">
            Организатор получит уведомление.
          </Alert>
        ) : null}
        {query.saved === "imported" ? (
          <Alert title="Решение сохранено" tone="success">
            Поездка импортирована из Telegram, поэтому организатору уведомление не отправляется.
          </Alert>
        ) : null}
        {query.attributionSaved ? (
          <Alert title="Данные поездки сохранены" tone="success">
            Правки поста в канале больше не заменят выбранные данные автоматически — новая версия придёт на
            разбор.
          </Alert>
        ) : null}
        {error ? (
          <Alert title="Не удалось обработать поездку" tone="danger">
            {error}
          </Alert>
        ) : null}
        {result.source === "unavailable" ? (
          <Alert title="Очередь недоступна" tone="danger">
            {result.error}
          </Alert>
        ) : null}

        <div className={styles.queue}>
          {result.data.length === 0 ? (
            <section className={styles.empty}>Новых поездок на модерации пока нет.</section>
          ) : (
            result.data.map((trip) => {
              // Imported trips belong to their source channel, not to the organizer the post
              // names, so there is nobody to send them back to: the admin fixes them up.
              const isImported = trip.source !== "native";
              const editor = isImported ? describeAttributionEditor(trip) : null;
              return (
                <article className={styles.card} key={trip.id}>
                  <div className={styles.cardHeader}>
                    <div>
                      <p>
                        {trip.city} · {formatDateTime(trip.startDateTime)}
                      </p>
                      <h2>{trip.title}</h2>
                    </div>
                    <span>
                      {isImported ? "Импорт · " : ""}
                      {trip.hasPendingRevision ? "Редакция" : "Новая поездка"}
                    </span>
                  </div>

                  {isImported && trip.moderationComment ? (
                    <Alert title="Проверьте по исходному посту" tone="warning">
                      <span className={styles.importNote}>{trip.moderationComment}</span>
                      {trip.sourceUrl ? (
                        <>
                          {" "}
                          <a href={trip.sourceUrl} target="_blank" rel="noopener noreferrer">
                            Открыть пост
                          </a>
                        </>
                      ) : null}
                    </Alert>
                  ) : null}

                  <ModerationFields
                    key={trip.attributionEditor?.version}
                    editor={editor}
                    version={trip.attributionEditor?.version}
                    organizerName={describeTripOrganizer(trip.organizer).displayName}
                    registrationUrl={trip.externalRegistrationUrl ?? ""}
                    save={attributionAction}
                    organizer={<OrganizerFact trip={trip} />}
                    leaders={<LeadersFact trip={trip} />}
                    source={isImported ? <ImportSource trip={trip} /> : null}
                    actions={
                      <div className={styles.actions}>
                        <form action={moderationAction}>
                          <input name="tripId" type="hidden" value={trip.id} />
                          <input name="imported" type="hidden" value={isImported ? "1" : "0"} />
                          <input name="decision" type="hidden" value="approve" />
                          <Button type="submit">Опубликовать</Button>
                        </form>
                        {isImported ? (
                          <LinkButton
                            href={getTripEditHref(trip, { returnTo: "/", scope: "feed" })}
                            tone="secondary"
                          >
                            Редактировать
                          </LinkButton>
                        ) : null}
                        <form action={moderationAction} className={styles.commentAction}>
                          <input name="tripId" type="hidden" value={trip.id} />
                          <input name="imported" type="hidden" value={isImported ? "1" : "0"} />
                          <textarea
                            name="comment"
                            required
                            placeholder={
                              isImported
                                ? "Почему поездка не подходит"
                                : "Обязательный комментарий организатору"
                            }
                          />
                          <div>
                            {isImported ? null : (
                              <Button name="decision" value="request_changes" tone="secondary" type="submit">
                                Вернуть на исправление
                              </Button>
                            )}
                            <Button name="decision" value="reject" tone="danger" type="submit">
                              Отклонить окончательно
                            </Button>
                          </div>
                        </form>
                      </div>
                    }
                  >
                    <dl className={styles.facts}>
                      <div>
                        <dt>Место старта</dt>
                        <dd>{trip.startLocationName}</dd>
                      </div>
                      <div>
                        <dt>Дистанция</dt>
                        <dd>{formatDistance(trip.distanceKm)}</dd>
                      </div>
                      <div>
                        <dt>Сложность</dt>
                        <dd>{formatDifficulty(trip.difficulty)}</dd>
                      </div>
                      <div>
                        <dt>Покрытие</dt>
                        <dd>{formatSurfaceComposition(trip.asphaltPercent, trip.unpavedPercent)}</dd>
                      </div>
                      <div>
                        <dt>Описание</dt>
                        <dd>
                          <FormattedText text={trip.description} />
                        </dd>
                      </div>
                      <div>
                        <dt>Маршрут</dt>
                        <dd>
                          {trip.routeDescription ? (
                            <FormattedText text={trip.routeDescription} />
                          ) : (
                            "Не указан"
                          )}
                        </dd>
                      </div>
                      <div>
                        <dt>Снаряжение</dt>
                        <dd>{trip.equipmentRequirements || "Не указано"}</dd>
                      </div>
                      <div>
                        <dt>Правила</dt>
                        <dd>{trip.rules || "Не указаны"}</dd>
                      </div>
                    </dl>

                    {trip.coverImage ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        className={styles.cover}
                        src={
                          trip.coverImage.startsWith("/trips/") ? `/api${trip.coverImage}` : trip.coverImage
                        }
                        alt="Обложка поездки"
                      />
                    ) : null}
                  </ModerationFields>
                </article>
              );
            })
          )}
        </div>
      </main>
    </>
  );
}
