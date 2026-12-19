import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  cancelClaimRequest,
  createClaimRequest,
  getCurrentUser,
  getMyClaimRequests,
  getOrganizerProfile,
  requestOrganizerAccess,
  verifyTelegramClaim,
} from "../../../lib/api";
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
  const handle = String(formData.get("handle") ?? "").trim();
  let message = "";
  try {
    const result = await verifyTelegramClaim(id, handle || undefined);
    message = result.outcome === "approved" ? "Профиль подтверждён" : result.outcome === "access_requested" ? "Запрос доступа отправлен владельцу" : "Заявка передана на ручную проверку";
  } catch (error) { back(id, "error", error instanceof Error ? error.message : "Не удалось проверить Telegram"); }
  back(id, "saved", message);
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
  if (!user) redirect(`/auth/telegram?returnTo=/organizers/${id}/claim`);
  const profile = profileResult.data;
  const requests = (await getMyClaimRequests()).filter((request) => request.organizer.id === id);
  const error = typeof query.error === "string" ? query.error : null;
  const saved = typeof query.saved === "string" ? query.saved : null;

  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${styles.page}`}>
    <header className={styles.header}><div><p>Доступ к существующему профилю</p><h1>{profile.displayName}</h1><p>{profile.kind === "club" ? "Клуб" : "Личный профиль организатора"}</p></div><LinkButton href={`/organizers/${id}`} tone="secondary">Публичная страница</LinkButton></header>
    {error ? <p className={`${styles.notice} ${styles.error}`} role="alert">{error}</p> : null}{saved ? <p className={styles.notice} role="status">{saved}</p> : null}
    {profile.isClaimable && profile.canVerifyTelegram && !user.telegramVerified ? <section className={`${styles.notice} ${styles.error}`}><strong>Для проверки через Telegram привяжите аккаунт</strong><p>По одному username доступ не выдаётся. Войдите через Telegram и вернитесь к этой странице.</p><Link className={styles.link} href={`/auth/telegram?returnTo=/organizers/${id}/claim`}>Подтвердить Telegram</Link></section> : null}
    {profile.isClaimable ? <>
      {profile.canVerifyTelegram && user.telegramVerified ? <section className={styles.card}><h2>Подтвердить через Telegram</h2><p className={styles.muted}>{profile.kind === "club" ? "Вы должны быть владельцем или администратором канала, а бот BikeTrips — его администратором без прав публикации." : "Telegram user ID должен однозначно соответствовать этому импортированному профилю."}</p><form className={styles.form} action={verifyAction}><input type="hidden" name="id" value={id} />{profile.kind === "club" ? <label>Username официального канала<input name="handle" required placeholder="club_channel" /></label> : null}<div><Button type="submit">Проверить права</Button></div></form></section> : null}
      <section className={styles.card}><h2>Ручная проверка</h2><p className={styles.muted}>Если автоматическая проверка не подходит, опишите связь с профилем. Модератор увидит комментарий и безопасные технические доказательства.</p><form className={styles.form} action={manualAction}><input type="hidden" name="id" value={id} /><label>Комментарий для модератора<textarea name="comment" maxLength={2000} /></label><div><Button type="submit" tone="secondary">Отправить заявку</Button></div></form></section>
    </> : profile.kind === "club" ? <section className={styles.card}><h2>Запросить доступ к клубу</h2><p className={styles.muted}>Вы запрашиваете роль организатора поездок. После одобрения владельцем вы сможете создавать поездки от имени клуба.</p><form className={styles.form} action={accessAction}><input type="hidden" name="id" value={id} /><label>Сообщение владельцу<textarea name="comment" maxLength={2000} /></label><div><Button type="submit">Запросить доступ</Button></div></form></section> : <section className={styles.notice}>Личный профиль уже подтверждён другим пользователем. Для спора создайте обращение к поддержке платформы.</section>}

    <section className={styles.card}><h2>Мои заявки по этому профилю</h2>{requests.length ? <ul className={styles.list}>{requests.map((request) => <li className={styles.item} key={request.id}><div><strong>{claimStatusLabels[request.status]}</strong><p>{request.method} · {new Date(request.createdAt).toLocaleString("ru-RU")}</p>{request.decisionComment ? <p>{request.decisionComment}</p> : null}</div>{request.status === "pending" ? <form action={cancelAction}><input type="hidden" name="organizerId" value={id} /><input type="hidden" name="requestId" value={request.id} /><Button type="submit" tone="secondary" size="small">Отменить</Button></form> : null}</li>)}</ul> : <p className={styles.muted}>Заявок пока нет.</p>}</section>
  </main></>;
}
