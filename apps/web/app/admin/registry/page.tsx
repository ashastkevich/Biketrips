import type { ImportRegistry } from "@biketrips/domain";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser, getImportRegistry, getRegistryReview, mergeOrganizer, takeOverTrip } from "../../lib/api";
import { getOrganizerHref } from "../../lib/organizer-links";
import { AppTopbar } from "../../lib/app-topbar";
import { clearReauthToken, readReauthToken } from "../../lib/reauth-cookie";
import { attributionStatusLabels, formatDateTime, tripStatusLabels } from "../../lib/labels";
import { noIndexMetadata } from "../../lib/site";
import { Button, LinkButton } from "../../ui/components";
import { AttributionEditor } from "../moderation/attribution-editor";
import s from "../../clubs/clubs.module.css";

export const metadata = { title: "Реестр поездок и клубов", ...noIndexMetadata };
const base = "/admin/registry";
const reasons: Record<string, string> = {
  legacy_unmatched_leader: "Проверить имена ведущих из старого анонса",
  aggregator_organizer_requires_review: "Организатор указан агрегатором",
  leader_requires_review: "Указан только ведущий",
  legacy_explicit_attribution: "Организатор из старого анонса",
  legacy_organizer_missing: "В старом анонсе нет организатора",
  legacy_attribution_requires_review: "Проверить старое назначение",
  needs_admin_review: "Требуется проверка администратора",
  multiple_explicit_organizations: "Несколько клубов",
  explicit_organization_identity_or_alias: "Совпадение по каналу или псевдониму",
  ambiguous_organization_candidates: "Несколько подходящих клубов",
  organization_name_requires_review: "Совпало только название",
  low_confidence_explicit_organization: "Неуверенное распознавание клуба",
  explicit_organization_created_without_access: "Новый профиль клуба",
  explicit_person_organizer_without_membership: "В посте указан человек",
  multiple_explicit_person_organizers: "Несколько организаторов",
  verified_source_default_rule: "Проверенное правило канала",
  own_club_default_missing: "Не настроена связь клуба с каналом",
  no_explicit_organizer: "Организатор не назван",
  organizer_from_post_leader: "Организатор определён по ведущему",
  ambiguous_attribution_channel_fallback: "Неоднозначное упоминание",
  no_explicit_organizer_channel_fallback: "Указан только источник",
  manual_moderation_edit: "Исправлено модератором",
  manual_admin_review: "Ручная проверка",
};
type Profile = ImportRegistry["profiles"][number];
const label = (p: Profile) => [p.name, p.handle && "@" + p.handle, p.city, p.id.slice(0, 8)].filter(Boolean).join(" · ");
const describe = (items: string[]) => items.map(item => reasons[item] ?? item).join(" · ");

async function mergeAction(data: FormData) {
  "use server";
  const source = String(data.get("source"));
  const target = String(data.get("target"));
  const token = await readReauthToken();
  if (!token || !data.has("confirmed")) redirect(base + "?tab=profiles&error=Подтвердите объединение");
  let failure = "";
  try {
    await mergeOrganizer(source, target, token);
    await clearReauthToken();
    revalidatePath("/", "layout");
  } catch (error) {
    failure = error instanceof Error ? error.message : "Объединение не выполнено";
  }
  redirect(base + "?tab=profiles&" + (failure ? "error=" + encodeURIComponent(failure) : "merged=1"));
}

async function Merge({ source, profiles, targetId }: { source: Profile; profiles: Profile[]; targetId: string }) {
  const targets = profiles.filter(p => p.kind === source.kind && p.id !== source.id);
  const target = targets.find(p => p.id === targetId);
  const confirmed = await readReauthToken();
  const back = base + "?tab=profiles&source=" + source.id + "&target=" + targetId;
  return <section className={s.card}>
    <h2>Объединение профилей</h2>
    <p>Дубль · <strong>{label(source)}</strong></p>
    <p>Поездок организатора — {source.trips}. Назначений ведущим — {source.leads}.</p>
    <form className={s.form}>
      <input type="hidden" name="tab" value="profiles" /><input name="source" type="hidden" value={source.id} />
      <label>Какой профиль оставить
        <select name="target" defaultValue={targetId} required>
          <option value="">Выберите профиль</option>
          {targets.map(p => <option key={p.id} value={p.id}>{label(p)}</option>)}
        </select>
      </label>
      <div><Button type="submit" tone="secondary">Проверить выбор</Button></div>
    </form>
    {target ? <div className={s.notice}>
      <p>Останется <strong>{label(target)}</strong>. Поездок — {target.trips}. Назначений — {target.leads}.</p>
      <p>Дубль уйдёт в архив. Ссылки на него откроют оставшийся профиль. Перенесутся поездки, публичные упоминания, псевдонимы и привязки источников. Приглашения будут отозваны. Роли не переносятся.</p>
      {confirmed ? <form action={mergeAction} className={s.form}>
        <input type="hidden" name="source" value={source.id} /><input type="hidden" name="target" value={target.id} />
        <label><input required name="confirmed" type="checkbox" />Проверил совпадение и направление объединения</label>
        <div><Button type="submit" tone="danger">Объединить профили</Button></div>
      </form> : <Link className={s.link} href={"/auth/reauthenticate?returnTo=" + encodeURIComponent(back)}>Подтвердить личность для объединения</Link>}
    </div> : null}
  </section>;
}

export default async function Registry({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if ((await getCurrentUser())?.role !== "admin") notFound();
  const params = await searchParams;
  const get = (key: string) => typeof params[key] === "string" ? params[key].trim() : "";
  const { profiles, trips } = await getImportRegistry();
  const clubs = profiles.filter(p => p.kind === "club" && !p.claimed);
  const tab = get("tab");
  const people = tab === "clubs" || tab === "profiles";
  const q = get("q").toLowerCase();
  const state = get("state");
  const reason = get("reason");
  const matching = trips.filter(t =>
    (!get("club") || t.organizerId === get("club")) &&
    (!reason || t.reasons.includes(reason)) &&
    (!get("leader") || t.leaders.some(name => name.toLowerCase().includes(get("leader").toLowerCase()))) &&
    [t.title, t.id, t.sourceUrl, t.organizer, ...t.leaders].join(" ").toLowerCase().includes(q) &&
    (!state || (state === "pending" ? t.pending : state === "past" ? Date.parse(t.startAt) < Date.now()
      : state === "review" ? t.attribution !== "resolved" || t.reasons.includes("legacy_unmatched_leader") : state === "missing" ? t.missingPost : t.status === state)));
  const filtered = (tab === "clubs" ? clubs : profiles).filter(p => label(p).toLowerCase().includes(q));
  const count = people ? filtered.length : matching.length;
  const page = Math.max(1, Math.min(Math.ceil(count / 15), Math.floor(Number(get("page"))) || 1));
  const start = (page - 1) * 15;
  const link = (n: number) => base + "?" + new URLSearchParams({ tab, q, state, reason, club: get("club"), leader: get("leader"), page: String(n) });
  const selected = trips.find(t => t.id === get("trip"));
  const review = selected ? await getRegistryReview(selected.id) : null;
  const recipient = review?.trip.organizer;
  const transferId = review?.trip.viewerCapabilities.canTakeOver ? review.trip.id : null;
  const returnUrl = link(page) + "&trip=" + selected?.id;
  async function transferAction() {
    "use server";
    if (!transferId || !recipient || (await getCurrentUser())?.role !== "admin") notFound();
    try {
      await takeOverTrip(transferId, recipient.id);
    } catch {
      redirect(returnUrl + "&error=" + encodeURIComponent("Не удалось передать управление. Проверьте организатора и его владельца."));
    }
    revalidatePath("/", "layout");
    redirect(returnUrl + "&transferred=1");
  }
  const source = profiles.find(p => !p.claimed && !p.requests && p.id === get("source"));
  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${s.page}`} style={{ overflowWrap: "anywhere", gridTemplateColumns: "minmax(0, 1fr)" }}>
    <header className={s.header}><div><p>Администрирование</p><h1>Реестр поездок и клубов</h1></div>
      <LinkButton href="/admin/moderation" tone="secondary">Модерация</LinkButton>
    </header>
    <nav className={s.actions}>
      <LinkButton href={base} tone={people ? "secondary" : "primary"}>Поездки · {trips.length}</LinkButton>
      <LinkButton href={base + "?tab=clubs"} tone={tab === "clubs" ? "primary" : "secondary"}>Без владельца · {clubs.length}</LinkButton>
      <LinkButton href={base + "?tab=profiles"} tone={tab === "profiles" ? "primary" : "secondary"}>Все профили</LinkButton>
      <LinkButton href="/admin/claims" tone="secondary">Заявки</LinkButton>
    </nav>
    {get("error") && <p role="alert" className={s.notice}>{get("error")}</p>}
    {get("merged") && <p role="status" className={s.notice}>Профили объединены</p>}
    {get("attributionSaved") && <p role="status" className={s.notice}>Назначения сохранены</p>}
    {source && <Merge key={source.id + get("target")} source={source} profiles={profiles} targetId={get("target")} />}
    {selected && review ? <section className={s.card}>
      <h2>{selected.title}</h2>
      <p>{formatDateTime(selected.startAt)} · {selected.organizer ?? "Организатор не указан"} · {selected.leaders.join(", ") || "Нет ведущих"}</p>
      <p>{describe(selected.reasons)}</p>
      <details open><summary>Исходный анонс</summary><p style={{ whiteSpace: "pre-wrap" }}>{review.text || "Текст недоступен"}</p></details>
      <p>{selected.sourceUrl?.startsWith("https://t.me/") && <><a href={selected.sourceUrl} target="_blank" rel="noopener noreferrer" className={s.link}>Открыть пост в Telegram</a> · </>}<Link className={s.link} href={"/trips/" + selected.id}>Карточка поездки{selected.pending && " · проверить изменения"}</Link></p>
      {get("transferred") && selected.managed && <p role="status">Управление передано организатору.</p>}
      {transferId && recipient && <details>
        <summary>Передать управление {recipient.kind === "club" ? "клубу" : "организатору"} «{recipient.displayName}»</summary>
        <p>Команда организатора сможет редактировать эту поездку и управлять участниками. Изменения из Telegram потребуют подтверждения.</p>
        <form action={transferAction}><Button type="submit" tone="secondary">Подтвердить передачу «{recipient.displayName}»</Button></form>
      </details>}
      {!review.trip.viewerCapabilities.canEditTrip ? <p>Прошедшая поездка доступна только для просмотра.</p> : selected.managed ? <p>Назначения меняет команда организатора.</p> : review.trip.attributionEditor
        ? <AttributionEditor key={review.trip.attributionEditor.version + selected.id} trip={review.trip} profiles={profiles} filters={link(page).split("?")[1]} /> : <p>Связанный анонс не найден.</p>}
    </section> : null}
    <section className={s.card}>
      <h2>{tab === "clubs" ? "Клубы без владельца" : people ? "Профили организаторов" : "Все импортированные поездки"}</h2>
      <form key={link(page)} className={s.form}>
        <input type="hidden" name="tab" value={tab} />
        <div className={s.formRow}>
          <label>Поиск<input name="q" defaultValue={get("q")} placeholder={people ? "Имя или город" : "Поездка, клуб, ссылка"} /></label>
          {!people && <>
            <label>Клуб<select name="club" defaultValue={get("club")}><option value="">Все клубы</option>
              {profiles.filter(p => p.kind === "club").map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
            <label>Ведущий<input name="leader" defaultValue={get("leader")} placeholder="Имя ведущего" /></label>
            <label>Состояние<select name="state" defaultValue={state}>
              <option value="">Все</option><option value="review">Проверить назначения</option>
              <option value="pending">Изменения источника</option><option value="past">Прошедшие</option>
              <option value="published">Опубликованные</option><option value="missing">Без поста</option>
            </select></label>
            <label>Причина<select name="reason" defaultValue={reason}><option value="">Все причины</option>
              {[...new Set(trips.flatMap(t => t.reasons))].map(r => <option value={r} key={r}>{reasons[r] ?? r}</option>)}</select></label>
          </>}
        </div>
        <div><Button type="submit">Найти</Button> <Link className={s.link} href={base + "?tab=" + tab}>Сбросить</Link></div>
      </form>
      <p className={s.muted}>Найдено · {count}</p>
      <ul className={s.list}>
        {people ? filtered.slice(start, start + 15).map(p => <li className={s.item} key={p.id}>
          <div><Link className={s.link} href={getOrganizerHref(p.slug)}>{label(p)}</Link>
            <p>{p.kind === "person" ? "Человек" : "Клуб"} · {p.claimed ? "Есть владелец" : "Без владельца"} · Поездок {p.trips} · Ведущий {p.leads}</p>
          </div>
          {p.requests ? <Link className={s.link} href={"/admin/claims#" + p.id}>Проверить заявки · {p.requests}</Link>
            : !p.claimed && <Link className={s.link} href={base + "?tab=profiles&source=" + p.id}>Проверить дубль</Link>}
        </li>) : matching.slice(start, start + 15).map(t => <li className={s.item} key={t.id}>
          <div><Link className={s.link} href={link(page) + "&trip=" + t.id}>{t.title}</Link>
            <p>{formatDateTime(t.startAt)} · {tripStatusLabels[t.status]} · {t.organizer || "Без организатора"}</p>
            <p>Ведущие · {t.leaders.join(", ") || "не указаны"}</p>
            <p>{attributionStatusLabels[t.attribution]} · {describe(t.reasons)}</p>
          </div>
          <span className={s.badge}>{t.pending ? "Изменения источника" : t.managed ? "У команды" : "У платформы"}</span>
        </li>)}
      </ul>
      <nav className={s.actions}>{page > 1 && <Link className={s.link} href={link(page - 1)}>Назад</Link>}
        {start + 15 < count && <Link className={s.link} href={link(page + 1)}>Дальше</Link>}</nav>
    </section>
  </main></>;
}
