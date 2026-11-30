import Link from "next/link";
import { redirect } from "next/navigation";

import { getTripLeaders, inviteTripLeader, revokeTripLeader, updateTripLeader } from "../../../lib/api";
import { Button } from "../../../ui/components";
import styles from "../../../clubs/clubs.module.css";

function back(reference: string, key: "error" | "saved", message: string, invitation?: string): never {
  const query = new URLSearchParams({ [key]: message });
  if (invitation) query.set("invitation", invitation);
  redirect(`/trips/${encodeURIComponent(reference)}/edit?${query.toString()}`);
}

async function inviteAction(formData: FormData) {
  "use server";
  const tripId = String(formData.get("tripId") ?? "");
  const reference = String(formData.get("reference") ?? "");
  let invitation = "";
  try {
    const result = await inviteTripLeader(tripId, {
      telegramUsername: String(formData.get("telegramUsername") ?? "").trim(),
      isPrimary: formData.get("isPrimary") === "on",
      isPublic: formData.get("isPublic") === "on",
      canManage: formData.get("canManage") === "on",
    });
    invitation = `/invitations/${encodeURIComponent(result.token)}`;
  } catch (error) {
    back(reference, "error", error instanceof Error ? error.message : "Не удалось пригласить ведущего");
  }
  back(reference, "saved", "Приглашение ведущего создано", invitation);
}

async function updateAction(formData: FormData) {
  "use server";
  const tripId = String(formData.get("tripId") ?? "");
  const leaderId = String(formData.get("leaderId") ?? "");
  const reference = String(formData.get("reference") ?? "");
  try {
    await updateTripLeader(tripId, leaderId, {
      isPrimary: formData.get("isPrimary") === "on",
      isPublic: formData.get("isPublic") === "on",
      canManage: formData.get("canManage") === "on",
    });
  } catch (error) {
    back(reference, "error", error instanceof Error ? error.message : "Не удалось обновить ведущего");
  }
  back(reference, "saved", "Права ведущего обновлены");
}

async function revokeAction(formData: FormData) {
  "use server";
  const tripId = String(formData.get("tripId") ?? "");
  const leaderId = String(formData.get("leaderId") ?? "");
  const reference = String(formData.get("reference") ?? "");
  try {
    await revokeTripLeader(tripId, leaderId);
  } catch (error) {
    back(reference, "error", error instanceof Error ? error.message : "Не удалось отозвать назначение");
  }
  back(reference, "saved", "Назначение ведущего отозвано");
}

export async function TripLeadersPanel({ tripId, reference, invitation }: { tripId: string; reference: string; invitation?: string }) {
  const leaders = await getTripLeaders(tripId);
  return <section className={`${styles.card} ${styles.leaderPanel}`} aria-labelledby="trip-leaders-title">
    <h2 id="trip-leaders-title">Ведущие поездки</h2>
    <p className={styles.muted}>Ведущий видит только эту поездку. Право управления включается отдельно от публичного отображения; клубный доступ приглашение не создаёт.</p>
    {invitation ? <div className={styles.notice}><strong>Передайте персональную ссылку приглашённому</strong><p><Link className={styles.link} href={invitation}>Открыть приглашение</Link></p><p className={styles.muted}>Не публикуйте ссылку в общем канале: принять её может только адресат.</p></div> : null}
    <form className={styles.form} action={inviteAction}>
      <input type="hidden" name="tripId" value={tripId} /><input type="hidden" name="reference" value={reference} />
      <label>Telegram нового ведущего<input name="telegramUsername" required placeholder="username" autoComplete="off" /></label>
      <label><input type="checkbox" name="isPrimary" /> Основной ведущий</label>
      <label><input type="checkbox" name="isPublic" defaultChecked /> Показывать на странице поездки</label>
      <label><input type="checkbox" name="canManage" /> Разрешить управление поездкой и участниками</label>
      <div><Button type="submit">Создать приглашение</Button></div>
    </form>
    {leaders.length ? <ul className={styles.list}>{leaders.map((leader) => <li className={styles.item} key={leader.id}><div>
      <strong>{leader.displayName}</strong>
      <p>{leader.status === "active" ? "Подтверждено" : leader.status === "pending" ? "Ожидает принятия" : "Отозвано"}</p>
    </div>{leader.status !== "revoked" ? <div>
      <form className={styles.form} action={updateAction}>
        <input type="hidden" name="tripId" value={tripId} /><input type="hidden" name="leaderId" value={leader.id} /><input type="hidden" name="reference" value={reference} />
        <label><input type="checkbox" name="isPrimary" defaultChecked={leader.isPrimary} /> Основной</label>
        <label><input type="checkbox" name="isPublic" defaultChecked={leader.isPublic} /> Публичный</label>
        <label><input type="checkbox" name="canManage" defaultChecked={leader.canManage} /> Управление</label>
        <Button type="submit" tone="secondary" size="small">Сохранить права</Button>
      </form>
      <form action={revokeAction}><input type="hidden" name="tripId" value={tripId} /><input type="hidden" name="leaderId" value={leader.id} /><input type="hidden" name="reference" value={reference} /><Button type="submit" tone="danger" size="small">Отозвать</Button></form>
    </div> : null}</li>)}</ul> : <p className={styles.muted}>Ведущие ещё не назначены.</p>}
  </section>;
}
