import { sourceSyncModes } from "@biketrips/domain";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import {
  archiveClub,
  listAccessRequests,
  decideAccess,
  pendingClubInvitations,
  demoteAdmin,
  withdrawInvitation,
  getCities,
  getClub,
  getClubAudit,
  getClubMembers,
  getClubTrips,
  getClubImportOverview,
  setClubTripSync,
  setChannelImport,
  getCurrentUser,
  inviteClubMember,
  revokeClubMember,
  transferClubOwnership,
  updateClub,
} from "../../lib/api";
import { AppTopbar } from "../../lib/app-topbar";
import { formatDateTime, tripStatusLabels } from "../../lib/labels";
import { clearReauthToken, readReauthToken } from "../../lib/reauth-cookie";
import { noIndexMetadata } from "../../lib/site";
import { getTripHref } from "../../lib/trip-links";
import { ClubImportPanel, decisionLabels } from "../club-import-panel";
import { Button, LinkButton } from "../../ui/components";
import styles from "../clubs.module.css";

export const metadata: Metadata = { title: "Кабинет клуба", ...noIndexMetadata };
const roleLabels = { owner: "Владелец", admin: "Администратор", trip_organizer: "Организатор поездок" };
const auditLabels: Record<string, string> = {
  "club.created": "Клуб создан",
  "club.updated": "Настройки клуба изменены",
  "club.archived": "Клуб архивирован",
  "organizer.merged": "Профиль объединён с другим",
  "organizer.merge_received": "В профиль перенесён дубликат",
  "invitation.revoked": "Приглашение отменено",
  "membership.role_changed": "Роль участника изменена",
  "membership.invited": "Приглашение в команду создано",
  "membership.accepted": "Приглашение в команду принято",
  "membership.revoked": "Доступ участника команды отозван",
  "ownership.transfer_requested": "Запрошена передача владения",
  "ownership.transferred": "Владение клубом передано",
  "trip.created": "Поездка создана",
  "trip.updated": "Поездка изменена",
  "trip.cancelled": "Поездка отменена",
  "trip.taken_over": "Поездка взята под управление",
  "trip_leader.invited": "Ведущий приглашён",
  "trip_leader.accepted": "Приглашение ведущего принято",
  "trip_leader.updated": "Права ведущего изменены",
  "trip_leader.revoked": "Назначение ведущего отозвано",
  "access.approved": "Запрос организатора одобрен",
  "access.rejected": "Запрос организатора отклонён",
  "claim.requested": "Создана заявка на профиль",
  "claim.approved": "Заявка на профиль подтверждена",
  "claim.manual_reviewed": "Заявка проверена администратором",
  "claim.rejected": "Заявка отклонена",
  "claim.cancelled": "Заявка отменена",
  "external_identity.verified": "Telegram-подтверждение обновлено",
  "external_identity.needs_reverification": "Требуется повторное подтверждение Telegram",
  "import.attribution_reviewed": "Атрибуция импортированной поездки изменена",
  "import.channel_enabled": "Включён импорт новых анонсов",
  "import.channel_disabled": "Отключён импорт новых анонсов",
  "import.sync_mode": "Изменён режим обновления поездки",
  "import.auto_updated": "Карточка обновлена из Telegram",
  "import.source_revision_applied": "Версия из источника применена",
  "import.source_revision_dismissed": "Версия из источника отклонена",
};

function value(formData: FormData, name: string): string {
  return String(formData.get(name) ?? "").trim();
}
function back(id: string, params: Record<string, string>): never {
  const query = new URLSearchParams(params);
  redirect(`/clubs/${id}?${query}`);
}
async function runClubAction(id: string, operation: () => Promise<unknown>, success: string): Promise<void> {
  try { await operation(); } catch (error) {
    back(id, { error: error instanceof Error ? error.message : "Действие не выполнено" });
  }
  back(id, { saved: success });
}

async function channelAction(formData: FormData) {
  "use server";
  const id = value(formData, "id");
  const mode = value(formData, "mode");
  if (mode !== "auto" && mode !== "manual") back(id, { error: "Выберите режим импорта" });
  await runClubAction(id, () => setChannelImport(id, value(formData, "sourceId"), mode === "auto",
    Number(value(formData, "revision"))), "channel");
}

async function syncAction(formData: FormData) {
  "use server";
  const id = value(formData, "id");
  const mode = sourceSyncModes.find(item => item === value(formData, "mode"));
  const previous = sourceSyncModes.find(item => item === value(formData, "previous"));
  if (!mode || !previous) back(id, { error: "Выберите режим обновления" });
  await runClubAction(id, () => setClubTripSync(id, value(formData, "tripId"), mode, previous), "sync");
}

async function updateAction(formData: FormData) {
  "use server";
  const id = value(formData, "id");
  await runClubAction(id, () => updateClub(id, {
    displayName: value(formData, "displayName"),
    bio: value(formData, "bio"),
    contactUrl: value(formData, "contactUrl") || null,
    avatarUrl: value(formData, "avatarUrl") || null,
    cityId: value(formData, "cityId") || null,
  }), "settings");
}
async function accessAction(formData: FormData) {
  "use server";
  const id = value(formData, "id");
  await runClubAction(id, () => decideAccess(id, value(formData, "request"), value(formData, "decision") === "approve"), "access");
}

async function teamAction(formData: FormData) {
  "use server";
  const id = value(formData, "id");
  const invitation = value(formData, "invitation");
  await runClubAction(id, () => invitation
    ? withdrawInvitation(invitation)
    : demoteAdmin(id, value(formData, "member")), "team");
}

async function inviteAction(formData: FormData) {
  "use server";
  const id = value(formData, "id");
  let token = "";
  try {
    const result = await inviteClubMember(id, {
      role: value(formData, "role") === "admin" ? "admin" : "trip_organizer",
      ...(value(formData, "userId") ? { userId: value(formData, "userId") }
        : value(formData, "telegramUsername").includes("@") && !value(formData, "telegramUsername").startsWith("@")
          ? { email: value(formData, "telegramUsername") }
          : { telegramUsername: value(formData, "telegramUsername") }),
    });
    token = result.token;
  } catch (error) { back(id, { error: error instanceof Error ? error.message : "Не удалось создать приглашение" }); }
  back(id, { invited: "1", inviteToken: token });
}
async function revokeAction(formData: FormData) {
  "use server";
  await runClubAction(value(formData, "id"), () => revokeClubMember(
    value(formData, "id"), value(formData, "membershipId"), value(formData, "revokeFutureLeaderships") === "true",
  ), "revoked");
}
async function transferAction(formData: FormData) {
  "use server";
  const id = value(formData, "id");
  let token = "";
  try {
    const result = await transferClubOwnership(id, {
      telegramUsername: value(formData, "telegramUsername"),
      previousOwnerRole: value(formData, "previousOwnerRole") === "leave" ? undefined : value(formData, "previousOwnerRole") === "admin" ? "admin" : "trip_organizer",
      reauthToken: (await readReauthToken()) ?? "",
    });
    token = result.token;
  } catch (error) { back(id, { error: error instanceof Error ? error.message : "Не удалось начать передачу владения" }); }
  await clearReauthToken();
  back(id, { transferred: "1", inviteToken: token });
}
async function archiveAction(formData: FormData) {
  "use server";
  const id = value(formData, "id");
  try { await archiveClub(id, (await readReauthToken()) ?? ""); } catch (error) {
    back(id, { error: error instanceof Error ? error.message : "Не удалось архивировать клуб" });
  }
  await clearReauthToken();
  back(id, { saved: "archived" });
}

export default async function ClubPage({ params, searchParams }: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [{ id }, query, user, cities] = await Promise.all([params, searchParams, getCurrentUser(), getCities()]);
  if (!user) redirect(`/auth/telegram?returnTo=/clubs/${id}`);
  const reauthConfirmed = Boolean(await readReauthToken());
  const result = await getClub(id);
  if (!result.data) notFound();
  const context = result.data;
  const club = context.organizer;
  const isManager = context.capabilities.canManageTeam;
  const auditPageSize = 30;
  const auditOffset = Math.max(0, Math.trunc(Number(query.auditOffset ?? 0)) || 0);
  const [trips, members, auditPage, pending, accessRequests, overview] = await Promise.all([
    getClubTrips(id),
    isManager ? getClubMembers(id) : Promise.resolve([]),
    isManager ? getClubAudit(id, { limit: auditPageSize + 1, offset: auditOffset }) : Promise.resolve([]),
    isManager ? pendingClubInvitations(id) : Promise.resolve([]),
    context.capabilities.canTransferOwnership ? listAccessRequests(id) : Promise.resolve([]),
    isManager && !club.archivedAt ? getClubImportOverview(id).catch(() => null) : undefined,
  ]);
  const decisions = new Map(overview?.trips.map(item => [item.tripId, item]));
  const questions = trips.filter(trip => {
    const info = decisions.get(trip.id);
    return info?.decision === "managed" && info.hasRevision && info.mode !== "locked";
  }).sort((a, b) => Date.parse(a.startDateTime) - Date.parse(b.startDateTime));
  const audit = auditPage.slice(0, auditPageSize);
  const auditHasMore = auditPage.length > auditPageSize;
  const error = typeof query.error === "string" ? query.error : null;
  const inviteToken = typeof query.inviteToken === "string" ? query.inviteToken : null;

  return <><AppTopbar showCreateAction={false} /><main className={`shell app-content-shell ${styles.page}`}>
    <header className={styles.header}><div><p>{roleLabels[context.membershipRole]}</p><h1>{club.displayName}</h1><p>{club.archivedAt ? "Клуб архивирован: изменения запрещены" : "Активный клуб"}</p></div><div className={styles.actions}>
      {context.capabilities.canCreateTrip ? <LinkButton href={`/trips/new?organizer=${id}`}>Новая поездка</LinkButton> : null}
      <LinkButton href="/clubs" tone="secondary">Все клубы</LinkButton>
    </div></header>
    {error ? <p className={`${styles.notice} ${styles.error}`} role="alert">{error}</p> : null}
    {query.saved ? <p className={styles.notice} role="status">Изменения сохранены.</p> : null}
    {query.invited || query.transferred ? <section className={styles.notice}><strong>{query.transferred ? "Передача владения создана" : "Приглашение создано"}</strong><p>Передайте ссылку лично получателю. Она действует 7 дней.</p>{inviteToken ? <Link className={styles.link} href={`/invitations/${inviteToken}`}>Открыть приглашение</Link> : null}</section> : null}

    {overview === null ? <p role="status">Не удалось загрузить информацию об импорте.</p> : null}
    {overview ? <ClubImportPanel overview={overview} clubId={id} clubSlug={club.slug} channelAction={channelAction} /> : null}
    {questions.length ? (
      <section className={styles.card}>
        <h2>Проверьте изменения из Telegram</h2>
        <ul className={styles.list}>
          {questions.map(trip => (
            <li className={styles.item} key={trip.id}>
              <Link className={styles.link} href={getTripHref(trip)}>{trip.title}</Link>
              <span>{formatDateTime(trip.startDateTime)}</span>
            </li>
          ))}
        </ul>
      </section>
    ) : null}
    <section className={styles.card}>
      <h2>Поездки клуба</h2>
      {trips.length ? <ul className={styles.list}>{trips.map(trip => {
        const info = decisions.get(trip.id);
        return (
          <li className={styles.item} key={trip.id}>
            <div className={styles.channel}>
              <Link className={styles.link} href={getTripHref(trip)}>{trip.title}</Link>
              <p>{formatDateTime(trip.startDateTime)} · {trip.city}</p>
              {info ? <p>{decisionLabels[info.decision]}</p> : null}
              {info?.decision === "managed" ? (
                <form key={info.mode} action={syncAction} className={styles.form}>
                  <input type="hidden" name="id" value={id} />
                  <input type="hidden" name="tripId" value={trip.id} />
                  <input type="hidden" name="previous" value={info.mode} />
                  <label>Обновления из Telegram
                    <select name="mode" defaultValue={info.mode}>
                      {info.canSync || info.mode === "automatic" ? <option value="automatic">Автоматически</option> : null}
                      <option value="compare">После проверки</option>
                      <option value="locked">Только правки на сайте</option>
                    </select>
                  </label>
                  {info.reviewReason === "missing_snapshot" ? (
                    <p>Нет исходной версии. Откройте поездку для сверки или дождитесь новой редакции анонса.</p>
                  ) : info.reviewReason === "review" ? (
                    <p>Проверьте изменения на странице поездки.</p>
                  ) : info.mode === "automatic" && !info.canSync ? (
                    <p>Автообновление приостановлено. {info.reviewReason && info.reviewReason !== "not_connected"
                      ? decisionLabels[info.reviewReason] : "Проверьте связь с каналом."}</p>
                  ) : null}
                  <div><Button size="small" type="submit" tone="secondary">Сохранить режим</Button></div>
                </form>
              ) : null}
            </div>
            <span>{tripStatusLabels[trip.status] ?? trip.status}</span>
          </li>
        );
      })}</ul> : <p className={styles.muted}>Поездок пока нет. Создайте первую от имени клуба.</p>}
    </section>

    {isManager ? <section className={styles.card}><h2>Команда</h2><p className={styles.muted}>Владелец управляет клубом и передаёт владение. Администратор управляет настройками, поездками и организаторами. Организатор поездок создаёт поездки и назначает ведущих.</p>
      <ul className={styles.list}>{members.filter((member) => member.status === "active").map((member) => <li className={styles.item} key={member.id}><div><strong>{member.user.name}</strong><p>{roleLabels[member.role]}{member.user.telegramUsername ? ` · @${member.user.telegramUsername}` : ""}</p>
        {context.membershipRole === "owner" && member.role !== "owner" ? (
          <form action={member.role === "admin" ? teamAction : inviteAction}>
            <input type="hidden" name="id" value={id} />
            <input type="hidden" name="member" value={member.id} />
            <input type="hidden" name="userId" value={member.user.id} />
            <input type="hidden" name="role" value="admin" />
            <Button type="submit" tone="secondary" size="small">{member.role === "admin" ? "Сменить роль на организатора" : "Пригласить администратором"}</Button>
          </form>
        ) : null}
      </div>{member.role !== "owner" && (member.role !== "admin" || context.membershipRole === "owner") ? <form className={styles.revokeForm} action={revokeAction}><input type="hidden" name="id" value={id} /><input type="hidden" name="membershipId" value={member.id} /><label><input type="checkbox" name="revokeFutureLeaderships" value="true" /> Также снять управление будущими поездками этого клуба. Иначе права ведущего сохранятся.</label><Button type="submit" tone="danger" size="small">Отозвать доступ</Button></form> : null}</li>)}</ul>
      {accessRequests.length ? <>
        <h3>Заявки организаторов поездок</h3>
        <ul className={styles.list}>{accessRequests.map(item => (
          <li key={item.id} className={styles.item}>
            <div><strong>{item.name}</strong><p>{item.comment}</p></div>
            <form action={accessAction} className={styles.actions}>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="request" value={item.id} />
              <Button type="submit" name="decision" value="approve" size="small">Назначить организатором</Button>
              <Button type="submit" name="decision" value="reject" tone="secondary" size="small">Отклонить</Button>
            </form>
          </li>
        ))}</ul>
      </> : null}
      {pending.length ? <>
        <h3>Ожидают принятия</h3>
        <ul className={styles.list}>{pending.map(item => (
          <li key={item.id} className={styles.item}>
            <div><strong>{item.recipient}</strong><p>{roleLabels[item.role]} · до {formatDateTime(item.expiresAt)}</p></div>
            <form action={teamAction}>
              <input type="hidden" name="id" value={id} />
              <input type="hidden" name="invitation" value={item.id} />
              <Button type="submit" tone="secondary" size="small">Отменить приглашение</Button>
            </form>
          </li>
        ))}</ul>
      </> : null}
      <h3>Пригласить по Telegram или email</h3><form className={styles.form} action={inviteAction}><input type="hidden" name="id" value={id} /><div className={styles.formRow}><label>Telegram username или email<input name="telegramUsername" required placeholder="username" /></label><label>Роль<select name="role"><option value="trip_organizer">Организатор поездок</option>{context.membershipRole === "owner" ? <option value="admin">Администратор</option> : null}</select></label></div><div><Button type="submit" tone="secondary">Создать приглашение</Button></div></form>
    </section> : null}

    {context.capabilities.canManageClub ? <section className={styles.card}><h2>Настройки клуба</h2><form className={styles.form} action={updateAction}><input type="hidden" name="id" value={id} /><label>Название<input name="displayName" required minLength={2} maxLength={120} defaultValue={club.displayName} /></label><label>Город<select name="cityId" defaultValue={club.cityId ?? ""}><option value="">Не указан</option>{cities.data.map((city) => <option key={city.id} value={city.id}>{city.name}</option>)}</select></label><label>Публичная ссылка<input name="contactUrl" type="url" defaultValue={club.contactUrl ?? ""} /></label><label>Логотип URL<input name="avatarUrl" type="url" defaultValue={club.avatarUrl ?? ""} /></label><label>Описание<textarea name="bio" maxLength={500} defaultValue={club.bio ?? ""} /></label><div><Button type="submit">Сохранить настройки</Button></div></form></section> : null}

    {context.capabilities.canTransferOwnership ? <section className={styles.card}><h2>Передать владение</h2><p className={styles.muted}>Новый владелец должен принять приглашение через подтверждённый Telegram. Выберите, останетесь ли вы в команде.</p><form className={styles.form} action={transferAction}><input type="hidden" name="id" value={id} />{reauthConfirmed ? <><label>Telegram нового владельца<input name="telegramUsername" required /></label><label>Ваша роль после передачи<select name="previousOwnerRole"><option value="admin">Администратор</option><option value="trip_organizer">Организатор поездок</option><option value="leave">Выйти из команды</option></select></label><p className={styles.muted}>Личность подтверждена. Подтверждение действует 10 минут и расходуется один раз.</p><div><Button type="submit" tone="secondary">Создать передачу владения</Button></div></> : <div><LinkButton href={`/auth/reauthenticate?returnTo=/clubs/${id}`} tone="secondary">Подтвердить личность по email</LinkButton></div>}</form></section> : null}

    {isManager ? <section className={styles.card}><h2>Журнал действий</h2><p className={styles.muted}>В журнале сохраняются только рабочие события, без токенов, контактов и материалов заявок.</p>{audit.length ? <><ul className={styles.list}>{audit.map((event) => <li className={styles.item} key={event.id}><div><strong className={styles.audit}>{auditLabels[event.action] ?? "Системное событие"}</strong><p>{formatDateTime(event.createdAt)}{context.membershipRole === "owner" && event.requestId ? ` · ID запроса: ${event.requestId}` : ""}</p></div></li>)}</ul>
      {auditOffset > 0 || auditHasMore ? <div className={styles.actions}>
        {auditOffset > 0 ? <LinkButton href={`/clubs/${id}?auditOffset=${Math.max(0, auditOffset - auditPageSize)}`} tone="secondary" size="small">Предыдущие {auditPageSize}</LinkButton> : null}
        {auditHasMore ? <LinkButton href={`/clubs/${id}?auditOffset=${auditOffset + auditPageSize}`} tone="secondary" size="small">Следующие {auditPageSize}</LinkButton> : null}
      </div> : null}</> : <p className={styles.muted}>{auditOffset > 0 ? "Дальше событий нет." : "Событий пока нет."}</p>}</section> : null}

    {context.capabilities.canArchive ? <section className={`${styles.card} ${styles.danger}`}><h2>Архивировать клуб</h2><p className={styles.muted}>Поездки и история сохранятся, но новые поездки и изменения будут запрещены.</p><form className={styles.form} action={archiveAction}><input type="hidden" name="id" value={id} />{reauthConfirmed ? <><p className={styles.muted}>Личность подтверждена. Подтверждение расходуется один раз.</p><div><Button type="submit" tone="danger">Архивировать клуб</Button></div></> : <div><LinkButton href={`/auth/reauthenticate?returnTo=/clubs/${id}`} tone="secondary">Подтвердить личность по email</LinkButton></div>}</form></section> : null}
  </main></>;
}
