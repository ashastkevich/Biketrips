import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { getCurrentUser } from "../../lib/api";
import { AppTopbar } from "../../lib/app-topbar";
import { noIndexMetadata } from "../../lib/site";
import styles from "../../clubs/clubs.module.css";
import { ReauthenticateForm } from "./reauthenticate-form";

export const metadata: Metadata = { title: "Подтверждение действия", ...noIndexMetadata };

export default async function ReauthenticatePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [user, query] = await Promise.all([getCurrentUser(), searchParams]);
  const returnTo = typeof query.returnTo === "string" && query.returnTo.startsWith("/") && !query.returnTo.startsWith("//") ? query.returnTo : "/profile";
  if (!user) redirect(`/auth/email?returnTo=${encodeURIComponent(`/auth/reauthenticate?returnTo=${encodeURIComponent(returnTo)}`)}`);
  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${styles.page}`}><header className={styles.header}><div><p>Безопасность</p><h1>Повторное подтверждение</h1><p>Требуется для передачи владения, архивации и ручного claim.</p></div></header><section className={styles.card}>{user.emailVerified && user.email ? <ReauthenticateForm initialEmail={user.email} returnTo={returnTo} /> : <p>Сначала подтвердите почту в <Link href="/profile">профиле</Link>.</p>}</section><Link className={styles.link} href={returnTo}>Вернуться к форме</Link></main></>;
}
