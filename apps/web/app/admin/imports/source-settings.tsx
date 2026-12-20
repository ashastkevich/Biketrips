"use client";
import { useState, useTransition } from "react";
import type {
  City,
  ImportSourceOptions,
  ImportSourceSummary,
  ImportSourceAttributionMode,
  ImportPreviewPost,
} from "@biketrips/domain";
import { Button } from "../../ui/components";
import { checkChannel, saveChannel } from "./actions";
import styles from "./imports.module.css";

type Props = { source?: ImportSourceSummary; options: ImportSourceOptions; cities: City[] };
const help = {
  mixed: "Организатор определяется по каждому анонсу отдельно.",
  own_club:
    "Клуб будет организатором собственных выездов канала, если в тексте не указан другой организатор.",
  aggregator:
    "Для чужих анонсов организатора подтверждает модератор. Ведущий не получает роль организатора автоматически.",
};

export function SourceSettings(props: Props) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  return (
    <div className={styles.settings}>
      {!open && (
        <Button
          type="button"
          size="small"
          tone={props.source ? "secondary" : "primary"}
          onClick={() => {
            setOpen(true);
            setSaved(false);
          }}
        >
          {props.source ? "Настроить канал" : "+ Добавить канал"}
        </Button>
      )}
      {saved && <span role="status"> Канал сохранён</span>}
      {open && (
        <Editor
          {...props}
          close={(success) => {
            setOpen(false);
            setSaved(success);
          }}
        />
      )}
    </div>
  );
}

function Editor({ source, options, cities, close }: Props & { close: (success: boolean) => void }) {
  const [handle, setHandle] = useState(source?.handle ?? "");
  const [mode, setMode] = useState<ImportSourceAttributionMode>(source?.attributionMode ?? "mixed");
  const [club, setClub] = useState(source?.defaultOrganizerId ?? "");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [posts, setPosts] = useState<ImportPreviewPost[]>([]);
  const [pending, start] = useTransition();
  const matches = options.clubs.filter((c) =>
    [c.name, c.city, c.handle].join(" ").toLowerCase().includes(query.trim().toLowerCase().replace(/^@/, ""))
  );
  function clubLabel(c: ImportSourceOptions["clubs"][number]) {
    const label = [c.name, c.city, c.handle && "@" + c.handle].filter(Boolean).join(" · ");
    const duplicate = options.clubs.some(
      (other) =>
        other.id !== c.id && other.name === c.name && other.city === c.city && other.handle === c.handle
    );
    return duplicate ? label + " · " + c.id.slice(-8) : label;
  }
  function preview(extract: boolean) {
    setError("");
    setPosts([]);
    start(async () => {
      const result = await checkChannel(handle, extract);
      if (result.posts) setPosts(result.posts);
      else setError(result.error);
    });
  }
  return (
    <form
      className={styles.editor}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        setError("");
        start(async () => {
          const result = await saveChannel(
            {
              handle,
              title: String(data.get("title")).trim(),
              cityId: String(data.get("city")),
              attributionMode: mode,
              defaultOrganizerId: mode === "own_club" ? club : null,
              intervalMinutes: data.get("interval") ? Number(data.get("interval")) : null,
              enabled: data.has("enabled"),
            },
            source?.id,
            source?.version
          );
          if ("error" in result) setError(result.error);
          else close(true);
        });
      }}
    >
      <h3>{source ? "Настройки канала" : "Новый источник"}</h3>
      <fieldset disabled={pending}>
        <div className={styles.grid}>
          <label>
            Публичный канал
            <input
              required
              readOnly={!!source}
              maxLength={100}
              value={handle}
              placeholder="@channel или https://t.me/channel"
              onChange={(event) => {
                setHandle(event.target.value);
                setPosts([]);
                setError("");
              }}
            />
          </label>
          <label>
            Название канала
            <input
              name="title"
              required
              maxLength={120}
              defaultValue={source?.title}
              placeholder="Как в Telegram"
            />
          </label>
        </div>
        <div className={styles.buttons}>
          <Button
            type="button"
            tone="secondary"
            size="small"
            disabled={!handle.trim()}
            onClick={() => preview(false)}
          >
            Проверить доступность
          </Button>
          <Button
            type="button"
            tone="ghost"
            size="small"
            disabled={!handle.trim()}
            onClick={() => preview(true)}
          >
            Предпросмотр импорта
          </Button>
        </div>
        <small>
          Предпросмотр передаёт до трёх последних публичных постов сервису распознавания. Поездки не
          сохраняются.
        </small>
        {posts.length > 0 && (
          <ul className={styles.preview} aria-live="polite">
            {posts.map((post) => (
              <li key={post.url}>
                <strong>{post.result}</strong>
                <a href={post.url} target="_blank" rel="noreferrer">
                  {post.excerpt || post.url} ↗
                </a>
              </li>
            ))}
          </ul>
        )}
        <div className={styles.grid}>
          <label>
            Город
            <select
              name="city"
              defaultValue={source?.cityId ?? cities.find((c) => c.slug === "moscow")?.id}
              required
            >
              {cities.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Тип источника
            <select value={mode} onChange={(e) => setMode(e.target.value as ImportSourceAttributionMode)}>
              <option value="mixed">Смешанный канал</option>
              <option value="aggregator">Агрегатор</option>
              <option value="own_club">Канал клуба</option>
            </select>
          </label>
        </div>
        <small>{help[mode]}</small>
        {mode === "own_club" && (
          <>
            <div className={styles.grid}>
              <label>
                Поиск клуба
                <input
                  type="search"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setClub("");
                  }}
                  placeholder="Название, город или Telegram"
                />
              </label>
              <label>
                Клуб-организатор
                <select value={club} required onChange={(e) => setClub(e.target.value)}>
                  <option value="">{matches.length ? "Выберите клуб" : "Клубы не найдены"}</option>
                  {matches.map((c) => (
                    <option key={c.id} value={c.id}>
                      {clubLabel(c)}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            {club && club !== source?.defaultOrganizerId && (
              <label className={styles.toggle}>
                <input key={club} type="checkbox" required />
                Подтверждаю, что канал принадлежит выбранному клубу
              </label>
            )}
          </>
        )}
        <div className={styles.grid}>
          <label>
            Интервал в минутах
            <input
              name="interval"
              type="number"
              min={1}
              max={10080}
              placeholder={`По умолчанию · ${options.intervalMinutes}`}
              defaultValue={source?.intervalMinutes ?? ""}
            />
          </label>
          <label className={styles.toggle}>
            <input name="enabled" type="checkbox" defaultChecked={source?.enabled ?? false} />
            Импортировать по расписанию
          </label>
        </div>
        <small>
          Оставьте интервал пустым для общего расписания. Изменения не затронут уже созданные поездки.
        </small>
        <div className={styles.buttons}>
          <Button type="submit" loading={pending}>
            {source ? "Сохранить настройки" : "Подключить канал"}
          </Button>
          <Button type="button" tone="ghost" onClick={() => close(false)}>
            Отмена
          </Button>
        </div>
      </fieldset>
      {pending && <p role="status">Обрабатываем запрос…</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
