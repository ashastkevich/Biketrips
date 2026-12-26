import type { Metadata } from "next";
import type { TripSummary } from "@biketrips/domain";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { getMyOrganizerProfile, getOrganizerContexts, getOrganizerProfile } from "../../lib/api";
import { AppTopbar } from "../../lib/app-topbar";
import { getTripCardProps } from "../../lib/components";
import {
  describeOrganizer,
  formatOrganizingSince,
  getOrganizerClaimHref,
  getOrganizerHref,
  hasPublicTrips,
} from "../../lib/organizer-links";
import { getParticipantInitials } from "../../lib/participant-groups";
import { baseOpenGraph, noIndexMetadata } from "../../lib/site";
import { getOrganizerJsonLd } from "../../lib/structured-data";
import { Badge, TripCard } from "../../ui/components";
import { ClubActivity } from "../../ui/club-activity";
import { JsonLd } from "../../ui/json-ld";
import styles from "./organizer.module.css";

interface OrganizerPageProps {
  params: Promise<{ id: string }>;
}

export async function generateMetadata({ params }: OrganizerPageProps): Promise<Metadata> {
  const { id } = await params;
  const result = await getOrganizerProfile(id);

  if (result.source === "not_found") notFound();
  if (result.source === "unavailable") {
    throw new Error(result.error ?? "Сервис организаторов временно недоступен");
  }

  const profile = result.data;
  if (!profile?.slug) notFound();

  const title = `${profile.displayName} — организатор велопоездок`;
  const description = describeOrganizer(profile);
  const canonical = getOrganizerHref(profile.slug);

  return {
    title,
    description,
    alternates: { canonical },
    openGraph: { ...baseOpenGraph, type: "profile", url: canonical, title, description },
    ...(hasPublicTrips(profile) ? {} : noIndexMetadata),
  };
}

export default async function OrganizerPage({ params }: OrganizerPageProps) {
  const { id } = await params;
  const [result, myProfile] = await Promise.all([getOrganizerProfile(id), getMyOrganizerProfile()]);

  if (result.source === "not_found") notFound();
  if (result.source === "unavailable") {
    throw new Error(result.error ?? "Сервис организаторов временно недоступен");
  }

  const profile = result.data;
  if (!profile?.slug) notFound();

  if (id !== profile.slug) redirect(getOrganizerHref(profile.slug));

  const inClub = profile.kind === "club" && !profile.isClaimable && !profile.accessUnavailable &&
    (await getOrganizerContexts()).some((context) => context.organizer.id === profile.id);
  const activity = profile.activity;
  const isOwner = myProfile?.id === profile.id;
  const meta = [profile.city, `Организует поездки с ${formatOrganizingSince(profile.organizingSince)}`]
    .filter(Boolean)
    .join(" · ");

  return (
    <>
      <AppTopbar />

      <main data-club-profile={profile.kind === "club" ? "" : undefined} className={`shell app-content-shell ${styles.page}`}>
        {hasPublicTrips(profile) ? <JsonLd data={getOrganizerJsonLd(profile)} /> : null}
        <header className={styles.hero}>
          {profile.avatarUrl ? (
            // Telegram avatars live on an external host that next/image is not configured for.
            // eslint-disable-next-line @next/next/no-img-element
            <img className={styles.avatar} src={profile.avatarUrl} alt="" referrerPolicy="no-referrer" />
          ) : (
            <div className={styles.avatar} aria-hidden="true">
              {getParticipantInitials(profile.displayName) || "О"}
            </div>
          )}
          <div className={styles.identity}>
            <p className={styles.eyebrow}>Организатор</p>
            <div className={styles.nameRow}>
              <h1>{profile.displayName}</h1>
              {profile.isVerified ? <Badge tone="success">Проверенный организатор</Badge> : null}
            </div>
            <p className={styles.meta}>{meta}</p>
            {isOwner ? (
              <Link className={styles.ownerLink} href="/profile#organizer-profile">
                Это ваша страница — изменить описание
              </Link>
            ) : null}
          </div>
        </header>

        {profile.isClaimable && profile.kind === "club" ? (
          <section className={styles.claim} aria-labelledby="club-claim-title">
            <ClubActivity kind="offer" targetId={profile.id} />
            <div className={styles.offer}>
              <h2 id="club-claim-title">Вы представляете клуб «{profile.displayName}»?</h2>
              <p>Управляйте страницей и командой клуба. Продолжайте публиковать анонсы в Telegram.
                Подключение клуба сохранит импорт и привычный способ записи.</p>
            </div>
            <Link className={styles.claimLink} href={getOrganizerClaimHref(profile.slug)}>
              Это мой клуб — получить управление
            </Link>
          </section>
        ) : profile.isClaimable ? (
          <section className={styles.claim}>
            <p>Профиль создан по анонсам поездок. Отправьте заявку на ручную проверку.{profile.canVerifyTelegram ? " Также доступна проверка через Telegram." : ""}</p>
            <Link className={styles.claimLink} href={getOrganizerClaimHref(profile.slug)}>Это мой профиль</Link>
          </section>
        ) : profile.kind === "club" && !profile.accessUnavailable && !inClub ? (
          <section className={styles.claim}>
            <p>Вы работаете с этим клубом? Владелец может пригласить вас в команду; также можно отправить запрос на доступ.</p>
            <Link className={styles.claimLink} href={getOrganizerClaimHref(profile.slug)}>Запросить доступ к клубу</Link>
          </section>
        ) : null}

        <dl className={styles.stats}>
          <div>
            <dt>Предстоящих поездок</dt>
            <dd>{profile.upcomingTrips.length}</dd>
          </div>
          <div>
            <dt>Проведено поездок</dt>
            <dd>{profile.completedTripsCount}</dd>
          </div>
        </dl>

        {activity ? (
          <section className={styles.activity}>
            <h2>Активность на BikeTrips</h2>
            <p>С {new Date(activity.since).toLocaleDateString("ru-RU", {
              day: "numeric", month: "long", timeZone: "Europe/Moscow",
            })} по сегодня</p>
            <dl className={styles.stats}>
              {activity.published > 0 ? <div><dt>Опубликовано поездок</dt><dd>{activity.published}</dd></div> : null}
              {activity.views > 0 ? <div><dt>Просмотров поездок</dt><dd>{activity.views}</dd></div> : null}
              {activity.registrationClicks > 0 ? <div><dt>Переходов к записи</dt><dd>{activity.registrationClicks}</dd></div> : null}
            </dl>
          </section>
        ) : null}

        {profile.bio ? (
          <section className={styles.card} aria-labelledby="organizer-bio-title">
            <h2 id="organizer-bio-title">О себе</h2>
            <p className={styles.bio}>{profile.bio}</p>
          </section>
        ) : null}

        {hasPublicTrips(profile) ? (
          <>
            <TripSection id="organizer-upcoming-title" title="Ближайшие поездки" trips={profile.upcomingTrips}>
              <p className={styles.empty}>Новых поездок пока нет — загляните позже.</p>
            </TripSection>
            {profile.pastTrips.length > 0 ? (
              <TripSection id="organizer-past-title" title="Прошедшие поездки" trips={profile.pastTrips} />
            ) : null}
          </>
        ) : (
          <section className={styles.card}>
            <h2>Пока нет поездок</h2>
            <p className={styles.empty}>Когда организатор опубликует поездку, она появится здесь.</p>
          </section>
        )}
      </main>
    </>
  );
}

function TripSection({
  id,
  title,
  trips,
  children,
}: {
  id: string;
  title: string;
  trips: TripSummary[];
  children?: React.ReactNode;
}) {
  return (
    <section className={styles.tripSection} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {trips.length > 0 ? (
        <div className={styles.trips}>
          {trips.map((trip) => {
            const { href, ...cardProps } = getTripCardProps(trip);
            return (
              <Link key={trip.id} className={styles.tripLink} href={href} aria-label={trip.title}>
                <TripCard {...cardProps} />
              </Link>
            );
          })}
        </div>
      ) : (
        children
      )}
    </section>
  );
}
