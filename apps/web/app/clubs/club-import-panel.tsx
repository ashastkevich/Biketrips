import type { ClubImportDecision, ClubImportOverview } from "@biketrips/domain";
import { getOrganizerHref } from "../lib/organizer-links";
import { formatDateTime } from "../lib/labels";
import { Button, LinkButton } from "../ui/components";
import styles from "./clubs.module.css";

export const decisionLabels: Record<ClubImportDecision, string> = {
  managed: "Под управлением клуба",
  protected: "Сохранены ручные настройки",
  review: "Ожидает проверки изменений",
  duplicate: "Модератор проверяет возможный дубль",
  inactive: "Нужно подтвердить управление клубом",
  paused: "Импорт приостановлен",
  other_source: "Анонс из стороннего или смешанного канала",
  unverified: "Связь с каналом не подтверждена",
  attribution: "Нужно уточнить организатора поездки",
  repost: "Репост другого организатора",
  unknown: "Требуется проверка исходного анонса",
  eligible: "Доступно управление на странице поездки",
};

const channelStateLabels = {
  paused: "Импорт из этого канала отключён",
  scheduler_disabled: "Импорт анонсов включён в настройках канала",
  waiting: "Ожидает первой проверки",
  running: "Импорт включён",
  error: "Последняя проверка не удалась",
  unlinked: "Импорт канала не настроен",
};

export function ClubImportPanel({ overview, clubId, clubSlug, channelAction }: {
  overview: ClubImportOverview;
  clubId: string;
  clubSlug?: string;
  channelAction: (data: FormData) => Promise<void>;
}) {
  const { activity, channels } = overview;
  if (!channels.length && !activity) return null;
  return (
    <section className={styles.card}>
      <h2>{channels.length ? "Импорт из Telegram" : "Активность на BikeTrips"}</h2>
      {channels.length ? (
        <>
          <ul className={styles.list}>
            {channels.map((channel) => (
              <li key={channel.handle} className={styles.item} id={channel.configurableSourceId ? `channel-${channel.configurableSourceId}` : undefined}>
                <div className={styles.channel}>
                  <strong>@{channel.handle}</strong>
                  <p>{channel.publicationMode === "manual" ? "Импорт новых анонсов отключён" : channelStateLabels[channel.state]}</p>
                  {channel.lastRunAt ? <p>Последняя проверка · {formatDateTime(channel.lastRunAt)}</p> : null}
                  {channel.configurableSourceId && channel.revision ? (
                    <form className={styles.form} action={channelAction}>
                      <input type="hidden" name="id" value={clubId} />
                      <input type="hidden" name="sourceId" value={channel.configurableSourceId} />
                      <input type="hidden" name="revision" value={channel.revision} />
                      <label>Настройки канала
                        <select key={channel.revision} name="mode" defaultValue={channel.publicationMode ?? "auto"}>
                          <option value="auto">Импортировать новые анонсы</option>
                          <option value="manual">Публиковать самостоятельно</option>
                        </select>
                      </label>
                      <p>Изменения коснутся только новых анонсов. Уже добавленные поездки сохранят свои настройки.</p>
                      <div><Button size="small" type="submit" tone="secondary">Сохранить настройки канала</Button></div>
                    </form>
                  ) : null}
                </div>
                <span className={styles.badge}>{channel.verified ? "Канал подтверждён" : "Связь не подтверждена"}</span>
              </li>
            ))}
          </ul>
          <p className={styles.muted}>Анонсы проходят модерацию. Запись на импортированные поездки остаётся у организатора.</p>
        </>
      ) : null}
      {activity ? (
        <p>
          С {new Date(activity.since).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" })}
          {activity.published > 0 ? ` · Опубликовано поездок — ${activity.published}` : ""}
          {activity.views > 0 ? ` · Просмотров — ${activity.views}` : ""}
          {activity.registrationClicks > 0 ? ` · Переходов к записи — ${activity.registrationClicks}` : ""}
        </p>
      ) : null}
      <div className={styles.actions}>
        <LinkButton href={getOrganizerHref({ id: clubId, slug: clubSlug })} tone="secondary">Открыть расписание клуба</LinkButton>
      </div>
    </section>
  );
}
