import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getCurrentUser, getLeadingTrips } from "../lib/api";
import { AppTopbar } from "../lib/app-topbar";
import { noIndexMetadata } from "../lib/site";
import { LinkButton } from "../ui/components";
import styles from "../clubs/clubs.module.css";

export const metadata: Metadata = { title: "Мои ведущие поездки", ...noIndexMetadata };

const statusLabels = {
  active: "Назначение подтверждено",
  pending: "Ожидает подтверждения",
  revoked: "Доступ отозван",
};

export default async function LeadingPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/auth/telegram?returnTo=/leading");
  const assignments = await getLeadingTrips();

  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${styles.page}`}>
    <header className={styles.header}><div><p>Личный кабинет</p><h1>Поездки, где я ведущий</h1><p>Эта роль действует только для конкретной поездки и не даёт доступа к клубу или другим поездкам.</p></div><LinkButton href="/clubs" tone="secondary">Мои клубы</LinkButton></header>
    <section className={styles.card}>
      <h2>Назначения</h2>
      {assignments.length ? <ul className={styles.list}>{assignments.map((assignment) => {
        const manageable = assignment.status === "active" && assignment.canManage;
        const trip = assignment.trip;
        return <li className={styles.item} key={assignment.id}><div>
          <strong>{manageable ? <Link className={styles.link} href={`/trips/${encodeURIComponent(trip.slug)}`}>{trip.title}</Link> : trip.title}</strong>
          <p>{new Date(trip.startDateTime).toLocaleString("ru-RU")} · {trip.city} · {statusLabels[assignment.status]}</p>
          <p>{assignment.isPrimary ? "Основной ведущий" : "Ведущий"}{assignment.isPublic ? " · указан публично" : " · не отображается публично"}</p>
          {!manageable ? <p>{assignment.status === "revoked" ? "Сохранена только историческая атрибуция. Управление и контактные данные участников недоступны." : assignment.status === "pending" ? "Примите персональное приглашение, чтобы подтвердить назначение." : "Вы указаны как ведущий без права управления поездкой."}</p> : null}
        </div></li>;
      })}</ul> : <p className={styles.muted}>Назначений пока нет. Организатор поездки может отправить вам персональное приглашение.</p>}
    </section>
  </main></>;
}
