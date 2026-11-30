import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { createClub, getCities, getCurrentUser } from "../../lib/api";
import { AppTopbar } from "../../lib/app-topbar";
import { noIndexMetadata } from "../../lib/site";
import { Button } from "../../ui/components";
import styles from "../clubs.module.css";

export const metadata: Metadata = { title: "Новый клуб", ...noIndexMetadata };

async function createAction(formData: FormData) {
  "use server";
  const displayName = String(formData.get("displayName") ?? "").trim();
  const bio = String(formData.get("bio") ?? "").trim();
  const cityId = String(formData.get("cityId") ?? "");
  const contactUrl = String(formData.get("contactUrl") ?? "").trim();
  let destination = "/clubs/new?error=Не удалось создать клуб";
  try {
    const club = await createClub({ displayName, bio: bio || undefined, cityId: cityId || undefined, contactUrl: contactUrl || undefined });
    destination = `/clubs/${club.organizer.id}`;
  } catch (error) {
    destination = `/clubs/new?error=${encodeURIComponent(error instanceof Error ? error.message : "Не удалось создать клуб")}`;
  }
  redirect(destination);
}

export default async function NewClubPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [user, cities, query] = await Promise.all([getCurrentUser(), getCities(), searchParams]);
  if (!user) redirect("/auth/telegram?returnTo=/clubs/new");
  const error = typeof query.error === "string" ? query.error : null;
  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${styles.page}`}>
    <header className={styles.header}><div><p>Новый контекст организатора</p><h1>Создать клуб</h1><p>Вы станете владельцем и сможете пригласить команду.</p></div></header>
    {error ? <p className={`${styles.notice} ${styles.error}`} role="alert">{error}</p> : null}
    <section className={styles.card}><form className={styles.form} action={createAction}>
      <label>Название клуба<input name="displayName" required minLength={2} maxLength={120} /></label>
      <label>Город<select name="cityId" defaultValue=""><option value="">Не указан</option>{cities.data.map((city) => <option value={city.id} key={city.id}>{city.name}</option>)}</select></label>
      <label>Публичная ссылка<input name="contactUrl" type="url" placeholder="https://t.me/club" /></label>
      <label>Описание<textarea name="bio" maxLength={500} /></label>
      <div><Button type="submit">Создать клуб</Button></div>
    </form></section>
  </main></>;
}
