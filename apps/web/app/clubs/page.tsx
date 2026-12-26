import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getCurrentUser, getOrganizerContexts } from "../lib/api";
import { getOrganizerHref } from "../lib/organizer-links";
import { AppTopbar } from "../lib/app-topbar";
import { noIndexMetadata } from "../lib/site";
import { LinkButton } from "../ui/components";
import styles from "./clubs.module.css";

export const metadata: Metadata = { title: "Мои клубы", ...noIndexMetadata };
const roleLabels = { owner: "Владелец", admin: "Администратор", trip_organizer: "Организатор поездок" };

export default async function ClubsPage() {
  const [user, contexts] = await Promise.all([getCurrentUser(), getOrganizerContexts()]);
  if (!user) redirect("/auth/telegram?returnTo=/clubs");
  const clubs = contexts.filter((context) => context.organizer.kind === "club");

  return <>
    <AppTopbar showCreateAction={false} />
    <main className={`shell app-content-shell ${styles.page}`}>
      <header className={styles.header}>
        <div><p>Кабинет организатора</p><h1>Мои клубы</h1><p>Управление поездками, командой и настройками.</p></div>
        <LinkButton href="/clubs/new">Создать клуб</LinkButton>
      </header>
      {clubs.length ? <div className={styles.grid}>{clubs.map((context) => <article className={styles.card} key={context.organizer.id}>
        <span className={styles.badge}>{roleLabels[context.membershipRole]}</span>
        <h2>{context.organizer.displayName}</h2>
        <p className={styles.muted}>{context.organizer.archivedAt ? "Архивный клуб" : context.organizer.isVerified ? "Клуб подтверждён" : "Клуб не подтверждён"}</p>
        <div className={styles.actions}>
          <LinkButton href={`/clubs/${context.organizer.id}`} size="small">Открыть кабинет</LinkButton>
          {context.organizer.slug ? <Link className={styles.link} href={getOrganizerHref(context.organizer.slug)}>Публичная страница</Link> : null}
        </div>
      </article>)}</div> : <section className={styles.card}><h2>Клубов пока нет</h2><p className={styles.muted}>Создайте новый клуб или подтвердите права на профиль, созданный импортом.</p><div className={styles.actions}><LinkButton href="/clubs/new">Создать клуб</LinkButton></div></section>}
      <Link className={styles.link} href="/profile">Вернуться в профиль</Link>
    </main>
  </>;
}
