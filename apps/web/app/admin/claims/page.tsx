import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { getAdminClaimRequests, getCurrentUser, reviewClaimRequest } from "../../lib/api";
import { AppTopbar } from "../../lib/app-topbar";
import { noIndexMetadata } from "../../lib/site";
import { Button, LinkButton } from "../../ui/components";
import styles from "../../clubs/clubs.module.css";

export const metadata: Metadata = { title: "Заявки организаторов", ...noIndexMetadata };

async function reviewAction(formData: FormData) {
  "use server";
  const id = String(formData.get("requestId") ?? "");
  const decision = formData.get("decision") === "approve" ? "approve" : "reject";
  const comment = String(formData.get("comment") ?? "").trim();
  const reauthToken = String(formData.get("reauthToken") ?? "").trim();
  if (!comment || (decision === "approve" && !reauthToken)) redirect("/admin/claims?error=Укажите комментарий и токен повторной авторизации для подтверждения");
  try {
    await reviewClaimRequest(id, decision, comment, reauthToken || undefined);
    redirect(`/admin/claims?saved=${decision}`);
  } catch (error) {
    redirect(`/admin/claims?error=${encodeURIComponent(error instanceof Error ? error.message : "Не удалось сохранить решение")}`);
  }
}

export default async function AdminClaimsPage({ searchParams }: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await getCurrentUser();
  if (!user || user.role !== "admin") notFound();
  const [requests, query] = await Promise.all([getAdminClaimRequests("pending"), searchParams]);
  const error = typeof query.error === "string" ? query.error : null;
  const saved = typeof query.saved === "string" ? query.saved : null;

  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${styles.page}`}>
    <header className={styles.header}><div><p>Администрирование</p><h1>Заявки организаторов</h1><p>Ручная проверка не создаёт доступ по одному username. Проверяйте доказательства и связь заявителя с профилем.</p></div><LinkButton href="/admin/moderation" tone="secondary">Модерация поездок</LinkButton></header>
    {error ? <p className={`${styles.notice} ${styles.error}`} role="alert">{error}</p> : null}
    {saved ? <p className={styles.notice} role="status">Решение сохранено: {saved === "approve" ? "доступ подтверждён" : "заявка отклонена"}.</p> : null}
    <p className={styles.muted}>Для подтверждения нужна <Link className={styles.link} href="/auth/reauthenticate?returnTo=/admin/claims">повторная авторизация</Link>. Скопируйте выданный токен в форму заявки; он действует ограниченное время.</p>
    {requests.length ? requests.map((request) => <section className={styles.card} key={request.id}>
      <div className={styles.header}><div><h2><Link className={styles.link} href={`/organizers/${request.organizer.id}`}>{request.organizer.displayName}</Link></h2><p>{request.organizer.kind === "club" ? "Клуб" : "Личный профиль"} · {request.method}</p></div><span className={styles.badge}>На проверке</span></div>
      <p>Заявитель: <strong>{request.requester.name}</strong> · {new Date(request.createdAt).toLocaleString("ru-RU")}</p>
      <details><summary>Технические доказательства</summary><pre className={styles.audit}>{JSON.stringify(request.evidence, null, 2)}</pre></details>
      <form className={styles.form} action={reviewAction}>
        <input type="hidden" name="requestId" value={request.id} />
        <label>Комментарий решения<textarea name="comment" required maxLength={2000} /></label>
        <label>Токен повторной авторизации для подтверждения<input name="reauthToken" autoComplete="off" /></label>
        <div className={styles.actions}><Button type="submit" name="decision" value="approve">Подтвердить доступ</Button><Button type="submit" name="decision" value="reject" tone="danger">Отклонить</Button></div>
      </form>
    </section>) : <section className={styles.card}><h2>Заявок нет</h2><p className={styles.muted}>Все заявки обработаны.</p></section>}
  </main></>;
}
