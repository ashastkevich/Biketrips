"use client";

import { useState, type ReactNode } from "react";
import type { AttributionEditorView } from "../../lib/import-source";
import { getOrganizerHref } from "../../lib/organizer-links";
import { Button } from "../../ui/components";
import styles from "./moderation.module.css";

interface Props {
  editor: AttributionEditorView | null;
  version?: string;
  organizerName: string;
  registrationUrl: string;
  save: (data: FormData) => Promise<void>;
  organizer: ReactNode;
  leaders: ReactNode;
  source: ReactNode;
  children: ReactNode;
  actions: ReactNode;
}

export function ModerationFields({
  editor,
  version,
  organizerName,
  registrationUrl,
  save,
  organizer,
  leaders,
  source,
  children,
  actions,
}: Props) {
  const initialOrganizer = editor?.status === "resolved" ? editor.organizerRef : "";
  const [selected, setSelected] = useState(initialOrganizer);
  const [refs, setRefs] = useState<string[]>(editor?.leaderRefs ?? []);
  const [primary, setPrimary] = useState(editor?.primaryLeaderRef ?? "");
  const [url, setUrl] = useState(registrationUrl);

  if (!editor)
    return (
      <>
        <dl className={styles.facts}>
          <div>
            <dt>Организатор</dt>
            <dd>{organizer}</dd>
          </div>
          <div>
            <dt>Ведущие</dt>
            <dd>{leaders}</dd>
          </div>
          {source && (
            <>
              <div>
                <dt>Запись</dt>
                <dd>{registrationUrl || "Без отдельной ссылки"}</dd>
              </div>
              <div>
                <dt>Источник · Telegram-канал</dt>
                <dd>{source}</dd>
              </div>
            </>
          )}
        </dl>
        {children}
        {actions}
      </>
    );

  const dirty =
    selected !== initialOrganizer ||
    url !== registrationUrl ||
    primary !== editor.primaryLeaderRef ||
    refs.length !== editor.leaderRefs.length ||
    refs.some((ref) => !editor.leaderRefs.includes(ref));
  const available = editor.personOptions.filter((person) => !refs.includes(person.ref));
  const chosen = editor.options.find((option) => option.ref === selected);
  const current = !selected || selected === editor.organizerRef;

  function reset() {
    setSelected(initialOrganizer);
    setRefs(editor?.leaderRefs ?? []);
    setPrimary(editor?.primaryLeaderRef ?? "");
    setUrl(registrationUrl);
  }

  return (
    <>
      <form action={save}>
        <input type="hidden" name="postId" value={editor.postId} />
        <input type="hidden" name="version" value={version} />
        <input type="hidden" name="primaryLeaderRef" value={primary} />
        <dl className={styles.facts}>
          <div>
            <dt>Организатор</dt>
            <dd className={styles.field}>
              <select
                aria-label="Организатор"
                name="organizerRef"
                value={selected}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="">{organizerName} · без изменений</option>
                {editor.options.map((option) => (
                  <option key={option.ref} value={option.ref}>
                    {option.label}
                  </option>
                ))}
              </select>
              {current ? (
                <small>{organizer}</small>
              ) : chosen?.organizerSlug ? (
                <a href={getOrganizerHref(chosen.organizerSlug)} target="_blank" rel="noreferrer">
                  Открыть профиль
                </a>
              ) : null}
            </dd>
          </div>
          <div>
            <dt>Ведущие</dt>
            <dd className={styles.field}>
              {editor.personOptions
                .filter((person) => refs.includes(person.ref))
                .map((person) => (
                  <span className={styles.leaderRow} key={person.ref}>
                    <input type="hidden" name="leaderRefs" value={person.ref} />
                    {person.organizerSlug ? (
                      <a href={getOrganizerHref(person.organizerSlug)} target="_blank" rel="noreferrer">
                        {person.displayName}
                      </a>
                    ) : (
                      <strong>{person.displayName}</strong>
                    )}
                    <button
                      type="button"
                      aria-pressed={primary === person.ref}
                      aria-label={`${primary === person.ref ? "Снять роль основного" : "Сделать основным"} · ${person.displayName}`}
                      onClick={() => setPrimary(primary === person.ref ? "" : person.ref)}
                    >
                      {primary === person.ref ? "★ Основной" : "☆ Сделать основным"}
                    </button>
                    <button
                      type="button"
                      aria-label={`Убрать ведущего · ${person.displayName}`}
                      onClick={() => {
                        setRefs(refs.filter((ref) => ref !== person.ref));
                        if (primary === person.ref) setPrimary("");
                      }}
                    >
                      Убрать
                    </button>
                  </span>
                ))}
              {!refs.length && <small>Ведущие не указаны</small>}
              {available.length > 0 && (
                <select
                  aria-label="Добавить ведущего"
                  value=""
                  onChange={(event) => setRefs([...refs, event.target.value])}
                >
                  <option value="" disabled>
                    + Добавить ведущего из поста
                  </option>
                  {available.map((person) => (
                    <option key={person.ref} value={person.ref}>
                      {person.label}
                    </option>
                  ))}
                </select>
              )}
            </dd>
          </div>
          <div>
            <dt>Запись</dt>
            <dd className={styles.field}>
              <select
                aria-label="Запись"
                name="registrationUrl"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              >
                <option value="">Без отдельной ссылки</option>
                {registrationUrl && !editor.registrationUrls.some((item) => item.url === registrationUrl) && (
                  <option value={registrationUrl}>{registrationUrl}</option>
                )}
                {editor.registrationUrls.map((item) => (
                  <option key={item.url} value={item.url}>
                    {item.label && item.label !== "Текущая ссылка" ? item.label + " · " : ""}
                    {item.url}
                  </option>
                ))}
              </select>
              {/^https?:\/\//i.test(url) && (
                <a href={url} target="_blank" rel="noreferrer">
                  Проверить ссылку ↗
                </a>
              )}
            </dd>
          </div>
          <div>
            <dt>Источник · Telegram-канал</dt>
            <dd>{source}</dd>
          </div>
        </dl>
        <div className={styles.saveRow}>
          <span role="status">
            {dirty
              ? "Есть несохранённые изменения"
              : editor.reviewedAt
                ? "Проверено администратором"
                : editor.status === "resolved"
                  ? "Данные определены автоматически"
                  : "Сверьте организатора и ведущих с постом"}
          </span>
          {dirty && (
            <button type="button" onClick={reset}>
              Отменить изменения
            </button>
          )}
          <Button type="submit" tone="secondary">
            {dirty ? "Сохранить изменения" : "Подтвердить данные"}
          </Button>
        </div>
      </form>
      {children}
      {dirty && <p>Перед публикацией или отклонением сохраните либо отмените изменения в полях поездки.</p>}
      <fieldset disabled={dirty} inert={dirty} className={styles.decisions}>
        {actions}
      </fieldset>
    </>
  );
}
