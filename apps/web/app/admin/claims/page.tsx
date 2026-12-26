import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { getAdminClaimRequests, getCurrentUser, reviewClaimRequest } from "../../lib/api";
import { getOrganizerHref } from "../../lib/organizer-links";
import { AppTopbar } from "../../lib/app-topbar";
import { clearReauthToken, readReauthToken } from "../../lib/reauth-cookie";
import { noIndexMetadata } from "../../lib/site";
import { Button, LinkButton } from "../../ui/components";
import styles from "../../clubs/clubs.module.css";

export const metadata: Metadata = { title: "Заявки организаторов", ...noIndexMetadata };

async function reviewAction(formData: FormData) {
  "use server";
  const id = String(formData.get("requestId") ?? "");
  const decision = formData.get("decision") === "approve" ? "approve" : "reject";
  const comment = String(formData.get("comment") ?? "").trim();
  const reauthToken = decision === "approve" ? (await readReauthToken()) ?? "" : "";
  if (!comment || (decision === "approve" && !reauthToken)) redirect("/admin/claims?error=Укажите комментарий и подтвердите личность для одобрения");
  let failure: string | null = null;
  try {
    await reviewClaimRequest(id, decision, comment, reauthToken || undefined);
    if (decision === "approve") await clearReauthToken();
  } catch (error) {
    failure = error instanceof Error ? error.message : "Не удалось сохранить решение";
  }
  // redirect() throws, so it must stay outside the catch that handles API failures.
  redirect(failure ? `/admin/claims?error=${encodeURIComponent(failure)}` : `/admin/claims?saved=${decision}`);
}

export default async function AdminClaimsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") notFound();
  const [requests, query] = await Promise.all([getAdminClaimRequests("pending"), searchParams]);
  const reauthConfirmed = Boolean(await readReauthToken());
  const error = typeof query.error === "string" ? query.error : null;
  const saved = typeof query.saved === "string" ? query.saved : null;

  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${styles.page}`}>
    <header className={styles.header}><div><p>Администрирование</p><h1>Заявки организаторов</h1><p>Ручная проверка не создаёт доступ по одному username. Проверяйте доказательства и связь заявителя с профилем.</p></div><LinkButton href="/admin/moderation" tone="secondary">Модерация поездок</LinkButton></header>
    <Link className={styles.link} href="/admin/registry?tab=clubs">Клубы без владельца</Link>
    {error ? <p className={`${styles.notice} ${styles.error}`} role="alert">{error}</p> : null}
    {saved ? <p className={styles.notice} role="status">Решение сохранено: {saved === "approve" ? "доступ подтверждён" : "заявка отклонена"}.</p> : null}
    {reauthConfirmed ? <p className={styles.muted}>Личность подтверждена: одобрение доступно, подтверждение расходуется один раз.</p> : <p className={styles.muted}>Для одобрения нужна <Link className={styles.link} href="/auth/reauthenticate?returnTo=/admin/claims">повторная авторизация</Link>. Отклонение подтверждения не требует.</p>}
    {requests.length ? requests.map((request) => <section className={styles.card} key={request.id} id={requests.find(item => item.organizer.id === request.organizer.id)?.id === request.id ? request.organizer.id : undefined}>
      <div className={styles.header}><div><h2>{request.organizer.slug ? <Link className={styles.link} href={getOrganizerHref(request.organizer.slug)}>{request.organizer.displayName}</Link> : request.organizer.displayName}</h2><p>{request.organizer.kind === "club" ? "Клуб" : "Личный профиль"} · {request.method}</p></div><span className={styles.badge}>На проверке</span></div>
      <p>Заявитель: <strong>{request.requester.name}</strong> · {new Date(request.createdAt).toLocaleString("ru-RU")}</p>
      <details><summary>Технические доказательства</summary><pre className={styles.audit}>{JSON.stringify(request.evidence, null, 2)}</pre></details>
      <form className={styles.form} action={reviewAction}>
        <input type="hidden" name="requestId" value={request.id} />
        <label>Комментарий решения<textarea name="comment" required maxLength={2000} /></label>
        <div className={styles.actions}>{reauthConfirmed ? <Button type="submit" name="decision" value="approve">Подтвердить доступ</Button> : null}<Button type="submit" name="decision" value="reject" tone="danger">Отклонить</Button></div>
      </form>
    </section>) : <section className={styles.card}><h2>Заявок нет</h2><p className={styles.muted}>Все заявки обработаны.</p></section>}
  </main></>;
}
