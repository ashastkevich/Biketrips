import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  cancelClaimRequest,
  createClaimRequest,
  getCurrentUser,
  getClub,
  getClubImportOverview,
  getMyClaimRequests,
  getOrganizerProfile,
  requestOrganizerAccess,
  verifyTelegramClaim,
  issueClubCode,
  verifyClubCode,
} from "../../../lib/api";
import { CopyCode, CheckCode } from "./claim-code";
import { getOrganizerHref } from "../../../lib/organizer-links";
import { AppTopbar } from "../../../lib/app-topbar";
import { noIndexMetadata } from "../../../lib/site";
import { Button, LinkButton } from "../../../ui/components";
import styles from "../../../clubs/clubs.module.css";

export const metadata: Metadata = { title: "Подтверждение организатора", ...noIndexMetadata };
const claimStatusLabels = { pending: "На проверке", approved: "Подтверждена", rejected: "Отклонена", cancelled: "Отменена" };

function back(id: string, key: string, message: string): never {
  redirect(`/organizers/${id}/claim?${key}=${encodeURIComponent(message)}`);
}
async function verifyAction(formData: FormData) {
  "use server";
  const id = String(formData.get("id") ?? "");
  let message = "";
  try {
    const result = await verifyTelegramClaim(id);
    message = result.outcome === "approved" ? "Профиль подтверждён" : result.outcome === "access_requested" ? "Запрос доступа отправлен владельцу" : "Заявка передана на ручную проверку";
  } catch (error) { back(id, "error", error instanceof Error ? error.message : "Не удалось проверить Telegram"); }
  back(id, "saved", message);
}
async function checkCodeAction(id: string) {
  "use server";
  try {
    await verifyClubCode(id);
  } catch (error) {
    back(id, "error", error instanceof Error ? error.message : "Не удалось проверить Telegram");
  }
  back(id, "saved", "Профиль подтверждён");
}

async function manualAction(formData: FormData) {
  "use server";
  const id = String(formData.get("id") ?? "");
  try { await createClaimRequest(id, String(formData.get("comment") ?? "")); } catch (error) { back(id, "error", error instanceof Error ? error.message : "Не удалось создать заявку"); }
  back(id, "saved", "Заявка отправлена на ручную проверку");
}
async function accessAction(formData: FormData) {
  "use server";
  const id = String(formData.get("id") ?? "");
  try { await requestOrganizerAccess(id, String(formData.get("comment") ?? "")); } catch (error) { back(id, "error", error instanceof Error ? error.message : "Не удалось запросить доступ"); }
  back(id, "saved", "Запрос доступа сохранён");
}
async function cancelAction(formData: FormData) {
  "use server";
  const id = String(formData.get("organizerId") ?? "");
  try { await cancelClaimRequest(String(formData.get("requestId") ?? "")); } catch (error) { back(id, "error", error instanceof Error ? error.message : "Не удалось отменить заявку"); }
  back(id, "saved", "Заявка отменена");
}

export default async function ClaimPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, query, user] = await Promise.all([params, searchParams, getCurrentUser()]);
  const profileResult = await getOrganizerProfile(id);
  if (!profileResult.data || profileResult.data.accessUnavailable) notFound();
  if (!user) redirect(`/auth/${profileResult.data.kind === "club" ? "email" : "telegram"}?returnTo=/organizers/${id}/claim`);
  const profile = profileResult.data;
  const requests = (await getMyClaimRequests()).filter((request) => request.organizer.id === id);
  const club = profile.kind === "club" && !profile.isClaimable ? (await getClub(profile.id)).data : null;
  const overview = club?.capabilities.canManageTeam ? await getClubImportOverview(profile.id).catch(() => null) : null;
  const pending = requests.find((request) => request.status === "pending");
  const proof = profile.kind === "club" && profile.isClaimable && pending?.method !== "manual"
    ? await issueClubCode(id).catch(() => undefined) : null;
  const challenge = proof?.challenge;
  const isGroup = challenge?.chatType === "supergroup";
  const error = typeof query.error === "string" ? query.error : null;
  const saved = typeof query.saved === "string" ? query.saved : null;

  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${styles.page}`}>
    <header className={styles.header}><div><p>Доступ к существующему профилю</p><h1>{profile.displayName}</h1><p>{profile.kind === "club" ? "Клуб" : "Личный профиль организатора"}</p></div><LinkButton href={getOrganizerHref(profile)} tone="secondary">Публичная страница</LinkButton></header>
    {error ? <p className={`${styles.notice} ${styles.error}`} role="alert">{error}</p> : null}{saved ? <p className={styles.notice} role="status">{saved}</p> : null}
    {club ? (
      <section className={styles.card}>
        <h2>Клуб в вашем кабинете</h2>
        {requests.some(request => request.method === "verification_code" && request.status === "approved")
          ? <p>Код можно удалить из Telegram. Доступ сохранится.</p> : null}
        {overview?.channels.map(channel => (
          <p key={channel.handle}>
            {channel.state === "unlinked" ? `Импорт из @${channel.handle} ещё не настроен.`
              : channel.state === "paused" || channel.publicationMode === "manual"
                ? `Импорт новых анонсов из @${channel.handle} отключён.`
                : `Импорт из Telegram сохранён. Продолжайте публиковать анонсы в канале @${channel.handle}.`}
            {channel.configurableSourceId ? <> Вы можете {channel.publicationMode === "manual" ? "включить" : "отключить"} импорт в{" "}
              <Link className={styles.link} href={`/clubs/${club.organizer.id}#channel-${channel.configurableSourceId}`}>настройках канала</Link>.</> : null}
          </p>
        ))}
        <p>В расписании клуба предстоящих поездок — {profile.upcomingTrips.length}.</p>
        {overview?.trips.length ? (
          <p>Под управлением клуба — {overview.trips.filter(trip => trip.decision === "managed").length}
            {" "}из {overview.trips.length} предстоящих импортированных поездок. Подробности доступны в кабинете.</p>
        ) : null}
        <div className={styles.actions}>
          <LinkButton href={`/clubs/${club.organizer.id}`}>Перейти в кабинет клуба</LinkButton>
          <LinkButton href={getOrganizerHref(club.organizer)} tone="secondary">Открыть расписание</LinkButton>
        </div>
      </section>
    ) : pending && pending.method === "manual" ? (
      <section className={styles.card}>
        <h2>Заявка на рассмотрении</h2>
        <p>Повторно отправлять её не нужно. Статус можно проверить ниже.</p>
      </section>
    ) : <>
    {challenge ? (
      <section className={styles.card}>
        <h2>Подтвердите управление {isGroup ? "группой" : "каналом"}</h2>
        <p>Добавьте этот код в описание {isGroup ? "группы" : "канала"} <a className={styles.link} href={`https://t.me/${challenge.handle}`} target="_blank" rel="noreferrer">@{challenge.handle}</a>{isGroup ? ". Сообщение в чате не подойдёт." : " или в конец свежего анонса от имени канала."}</p>
        <CopyCode code={challenge.code} />
        <p className={styles.muted}>Код действует до {new Date(challenge.expiresAt).toLocaleTimeString("ru-RU", { timeZone: "Europe/Moscow", hour: "2-digit", minute: "2-digit" })} мск. После проверки его можно удалить.</p>
        <form action={checkCodeAction.bind(null, id)}><CheckCode /></form>
      </section>
    ) : profile.kind === "club" && profile.isClaimable ? (
      <p className={styles.notice}>{proof === undefined ? "Проверка Telegram временно недоступна. Обновите страницу или отправьте заявку." : "Не удалось однозначно определить канал или группу клуба. Подтвердите клуб через модератора."}</p>
    ) : null}
    {profile.kind === "person" && profile.isClaimable && profile.canVerifyTelegram && !user.telegramVerified ? <section className={`${styles.notice} ${styles.error}`}><strong>Для проверки через Telegram привяжите аккаунт</strong><p>По одному username доступ не выдаётся. Войдите через Telegram и вернитесь к этой странице.</p><Link className={styles.link} href={`/auth/telegram?returnTo=/organizers/${id}/claim`}>Подтвердить Telegram</Link></section> : null}
    {profile.isClaimable ? <>
      {profile.kind === "person" && profile.canVerifyTelegram && user.telegramVerified ? (
        <section className={styles.card}>
          <h2>Подтвердить через Telegram</h2>
          <p className={styles.muted}>Telegram user ID должен однозначно соответствовать этому импортированному профилю.</p>
          <form className={styles.form} action={verifyAction}>
            <input type="hidden" name="id" value={id} />
            <div><Button type="submit">Проверить права</Button></div>
          </form>
        </section>
      ) : null}
      <details className={styles.card} open={!challenge}>
        <summary>{challenge ? "Не получается добавить код?" : "Ручная проверка"}</summary>
        <p>Опишите вашу связь с профилем. Заявку рассмотрит модератор.</p>
        <form className={styles.form} action={manualAction}>
          <input type="hidden" name="id" value={id} />
          <label>Комментарий для модератора<textarea name="comment" maxLength={2000} /></label>
          <div><Button type="submit" tone="secondary">Отправить заявку</Button></div>
        </form>
      </details>
    </> : profile.kind === "club" ? <section className={styles.card}><h2>Запросить доступ к клубу</h2><p className={styles.muted}>Вы запрашиваете роль организатора поездок. После одобрения владельцем вы сможете создавать поездки от имени клуба.</p><form className={styles.form} action={accessAction}><input type="hidden" name="id" value={id} /><label>Сообщение владельцу<textarea name="comment" maxLength={2000} /></label><div><Button type="submit">Запросить доступ</Button></div></form></section> : <section className={styles.notice}>Личный профиль уже подтверждён другим пользователем. Для спора создайте обращение к поддержке платформы.</section>}

    </>}
    {requests.length ? <section className={styles.card}><h2>Мои заявки по этому профилю</h2><ul className={styles.list}>{requests.map((request) => <li className={styles.item} key={request.id}><div><strong>{claimStatusLabels[request.status]}</strong><p>{request.method === "verification_code" ? "Код в Telegram" : request.method === "manual" ? "Ручная проверка" : "Telegram"} · {new Date(request.createdAt).toLocaleString("ru-RU")}</p>{request.decisionComment ? <p>{request.decisionComment}</p> : null}</div>{request.status === "pending" ? <form action={cancelAction}><input type="hidden" name="organizerId" value={id} /><input type="hidden" name="requestId" value={request.id} /><Button type="submit" tone="secondary" size="small">Отменить</Button></form> : null}</li>)}</ul></section> : null}
  </main></>;
}
