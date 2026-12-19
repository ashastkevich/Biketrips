import type { AttributionOptionRef, ImportRegistry, TripDetail } from "@biketrips/domain";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { applyManualTripAttribution } from "../../lib/api";
import { describeAttributionEditor, describeTripOrganizer } from "../../lib/import-source";
import { attributionStatusLabels } from "../../lib/labels";
import { Button } from "../../ui/components";
import styles from "./moderation.module.css";

export async function attributionAction(formData: FormData) {
  "use server";
  const postId = formData.get("postId");
  if (typeof postId !== "string" || !postId) {
    redirect("/admin/moderation?error=Некорректный пост");
  }
  const registryId = String(formData.get("registryId") ?? "");
  const filters = new URLSearchParams(String(formData.get("filters") ?? ""));
  filters.set("trip", registryId);
  const dest = registryId ? "/admin/registry?" + filters.toString() + "&" : "/admin/moderation?";
  const organizerRef = String(formData.get("organizerRef") ?? "");
  const primaryRef = String(formData.get("primaryLeaderRef") ?? "");
  const registrationUrl = String(formData.get("registrationUrl") ?? "");
  try {
    await applyManualTripAttribution(postId, {
      version: String(formData.get("version") ?? ""),
      organizerRef: organizerRef ? (organizerRef as AttributionOptionRef) : null,
      leaderRefs: formData.getAll("leaderRefs").map(String) as AttributionOptionRef[],
      primaryLeaderRef: primaryRef ? (primaryRef as AttributionOptionRef) : null,
      registrationUrl: registrationUrl || null,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Не удалось сохранить изменения";
    redirect(dest + "error=" + encodeURIComponent(message));
  }
  revalidatePath("/", "layout");
  redirect(dest + "attributionSaved=1");
}

/**
 * Corrects the acting parties without leaving the queue: every club, person and contact the
 * post names is offered, with its role, so a wrong guess can be replaced by a deliberate pick.
 */
export function AttributionEditor({ trip, profiles, filters }: { trip: TripDetail; profiles?: ImportRegistry["profiles"]; filters?: string }) {
  const view = describeAttributionEditor(trip);
  if (!view) return null;
  const known = new Set(view.options.map(option => option.organizerId));
  const other = (profiles ?? []).filter(profile => !known.has(profile.id)).map(profile => ({
    ref: "profile:" + profile.id, kind: profile.kind,
    label: [profile.name, profile.kind === "club" ? "клуб" : "человек", profile.handle && "@" + profile.handle, profile.city, profile.id.slice(0, 8)].filter(Boolean).join(" · "),
  }));
  const currentOrganizer = describeTripOrganizer(trip.organizer);
  return (
    <form action={attributionAction} className={styles.attribution}>
      <input type="hidden" name="version" value={trip.attributionEditor?.version} />
      {filters && <input type="hidden" name="filters" value={filters} />}
      {profiles ? <input type="hidden" name="registryId" value={trip.id} /> : null}
      <input name="postId" type="hidden" value={view.postId} />
      <h3>Действующие лица из поста</h3>
      <p className={styles.attributionHint}>
        {attributionStatusLabels[view.status]}
        {view.reviewedAt ? " · проверено администратором" : " · определено автоматически"}
      </p>
      <label>
        Организатор
        <select name="organizerRef" defaultValue={view.status === "resolved" ? view.organizerRef : ""}>
          <option value="">Оставить: {currentOrganizer.displayName}</option>
          {view.options.map((option) => (
            <option key={option.ref} value={option.ref}>{option.label}</option>
          ))}
          {other.length ? <optgroup label="Другие профили">{other.map(item =>
            <option key={item.ref} value={item.ref}>{item.label}</option>)}</optgroup> : null}
        </select>
      </label>
      <fieldset>
        <legend>Ведущие</legend>
        <p className={styles.attributionHint}>Отмеченные заменят список ведущих поездки.</p>
        {view.personOptions.length === 0 ? (
          <p className={styles.attributionHint}>Пост не называет людей.</p>
        ) : (
          view.personOptions.map((option) => (
            <div key={option.ref} className={styles.attributionLeader}>
              <label>
                <input
                  name="leaderRefs"
                  type="checkbox"
                  value={option.ref}
                  defaultChecked={view.leaderRefs.includes(option.ref)}
                />
                {option.label}
              </label>
              <label>
                <input
                  name="primaryLeaderRef"
                  type="radio"
                  value={option.ref}
                  defaultChecked={view.primaryLeaderRef === option.ref}
                />
                основной
              </label>
            </div>
          ))
        )}
        {other.some(option => option.kind === "person") ? <details>
          <summary>Добавить ведущих из справочника</summary>
          {other.filter(option => option.kind === "person").map(item => (
            <div className={styles.attributionLeader} key={item.ref}>
              <label><input type="checkbox" name="leaderRefs" value={item.ref} />{item.label}</label>
              <label><input type="radio" name="primaryLeaderRef" value={item.ref} />основной</label>
            </div>
          ))}
        </details> : null}
        <label><input type="radio" name="primaryLeaderRef" value="" defaultChecked={!view.primaryLeaderRef} /> Без основного ведущего</label>
      </fieldset>
      <label>
        Запись
        <select name="registrationUrl" defaultValue={trip.externalRegistrationUrl ?? ""}>
          <option value="">Без ссылки</option>
          {view.registrationUrls.map((item) => (
            <option key={item.url} value={item.url}>
              {item.label ? `${item.label} · ${item.url}` : item.url}
            </option>
          ))}
        </select>
      </label>
      <Button type="submit" tone="secondary">Сохранить действующих лиц</Button>
    </form>
  );
}
