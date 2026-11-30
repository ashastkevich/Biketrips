import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";

import { acceptInvitation, getCurrentUser, previewInvitation } from "../../lib/api";
import { AppTopbar } from "../../lib/app-topbar";
import { noIndexMetadata } from "../../lib/site";
import { Button, LinkButton } from "../../ui/components";
import styles from "../../clubs/clubs.module.css";

export const metadata: Metadata = { title: "Приглашение", ...noIndexMetadata };
const roleLabels = { owner: "владельца", admin: "администратора", trip_organizer: "организатора поездок", trip_leader: "ведущего" };

async function acceptAction(formData: FormData) {
  "use server";
  const token = String(formData.get("token") ?? "");
  let destination = `/invitations/${encodeURIComponent(token)}?error=Не удалось принять приглашение`;
  try {
    const invitation = await acceptInvitation(token);
    destination = invitation.kind === "trip_leader" ? "/leading" : `/clubs/${invitation.organizer.id}`;
  } catch (error) {
    destination = `/invitations/${encodeURIComponent(token)}?error=${encodeURIComponent(error instanceof Error ? error.message : "Не удалось принять приглашение")}`;
  }
  redirect(destination);
}

export default async function InvitationPage({ params, searchParams }: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ token }, query, user] = await Promise.all([params, searchParams, getCurrentUser()]);
  let invitation;
  try { invitation = await previewInvitation(token); } catch { notFound(); }
  const error = typeof query.error === "string" ? query.error : null;
  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${styles.page}`}>
    <header className={styles.header}><div><p>Приглашение в BikeTrips</p><h1>{invitation.organizer.displayName}</h1><p>{invitation.kind === "trip_leader" ? `Поездка: ${invitation.trip.title}` : `Роль: ${roleLabels[invitation.role]}`}</p></div></header>
    {error ? <p className={`${styles.notice} ${styles.error}`} role="alert">{error}</p> : null}
    <section className={styles.card}>
      {invitation.status !== "pending" ? <><h2>Приглашение недействительно</h2><p className={styles.muted}>Оно уже использовано, отозвано или истекло. Попросите создать новое.</p></> : user ? <>
        <h2>Принять приглашение?</h2><p className={styles.muted}>Оно должно быть адресовано вашему подтверждённому email или Telegram. Доступ начнёт действовать сразу после принятия.</p>
        <form action={acceptAction}><input type="hidden" name="token" value={token} /><Button type="submit">Принять приглашение</Button></form>
      </> : <><h2>Требуется вход</h2><p className={styles.muted}>Войдите в аккаунт, которому адресовано приглашение. Если аккаунта ещё нет, Telegram создаст его автоматически.</p><div className={styles.actions}><LinkButton href={`/auth/telegram?returnTo=/invitations/${encodeURIComponent(token)}`}>Войти через Telegram</LinkButton><LinkButton href={`/auth/email?returnTo=/invitations/${encodeURIComponent(token)}`} tone="secondary">Войти по email</LinkButton></div></>}
    </section>
  </main></>;
}
