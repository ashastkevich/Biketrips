"use client";

import type { AdminAnalytics, AnalyticsCounts, AnalyticsRank } from "@biketrips/domain";
import { useState } from "react";
import s from "./analytics.module.css";

const numbers = new Intl.NumberFormat("ru-RU");
const fmt = (n: number) => numbers.format(n);
const dates = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "short", timeZone: "UTC" });
const date = (iso: string) => dates.format(new Date(iso));
const metrics = {
  users: "Новые пользователи", published: "Публикации", applications: "Заявки", views: "Просмотры",
  active: "Активные пользователи", cancellations: "Отмены заявок", clicks: "Клики по записи",
  imported: "Публикации из Telegram",
} satisfies Record<keyof AnalyticsCounts, string>;
type Metric = keyof AnalyticsCounts;
const keys = Object.keys(metrics) as Metric[];
const dimensions = {
  trips: "Поездки", organizers: "Организаторы", clubs: "Клубы", cities: "Города", channels: "Telegram",
};
type Dimension = keyof typeof dimensions;
const columns = {
  views: "Просмотры", published: "Публикации", applications: "Заявки", participants: "Участники", clicks: "Клики",
  rate: "Клики / просмотры", growth: "Δ заявок", clickGrowth: "Δ кликов",
};
type Column = keyof typeof columns;

function Delta({ value }: { value: number }) {
  return <span className={s.delta} data-sign={Math.sign(value)}>{value > 0 ? "+" : ""}{fmt(value)}</span>;
}

function Trend({ daily, metric }: { daily: AdminAnalytics["daily"]; metric: Metric }) {
  const [index, setIndex] = useState(daily.length - 1);
  const peak = Math.max(...daily.map(day => day[metric]));
  const selected = daily[index];
  const first = daily[0];
  const last = daily.at(-1);
  if (!first || !last || !selected) return null;
  return (
    <section className={s.panel} aria-label="Динамика по дням">
      <div className={s.row}>
        <h2>{metrics[metric]}</h2>
        <output className={s.readout}>{date(selected.date)} · {fmt(selected[metric])}</output>
      </div>
      {peak ? (
        <div className={s.plot}>
          <div className={s.axis}><span>{fmt(peak)}</span><span>0</span></div>
          <div className={s.bars}>
            {daily.map((day, i) => (
              <button key={day.date} aria-label={`${date(day.date)}, ${fmt(day[metric])}`}
                tabIndex={index === i ? 0 : -1}
                onKeyDown={event => {
                  const next = event.key === "ArrowRight" ? event.currentTarget.nextElementSibling
                    : event.key === "ArrowLeft" ? event.currentTarget.previousElementSibling : null;
                  if (next instanceof HTMLButtonElement) next.focus();
                }}
                aria-pressed={i === index} onClick={() => setIndex(i)}
                onFocus={() => setIndex(i)} onMouseEnter={() => setIndex(i)}>
                <span style={{ height: `${day[metric] / peak * 100}%` }} />
              </button>
            ))}
          </div>
        </div>
      ) : <p className={s.empty}>За этот период событий нет</p>}
      {peak > 0 && daily.length > 7 && (
        <input type="range" min={0} max={daily.length - 1} aria-label="День на графике"
          aria-valuetext={date(selected.date)} value={index} className={s.slider}
          onChange={event => setIndex(event.currentTarget.valueAsNumber)} />
      )}
      <div className={s.range}>
        <span>{date(first.date)}</span>
        {daily.length > 1 && <span>{date(last.date)}</span>}
      </div>
    </section>
  );
}

function Sources({ report }: { report: AdminAnalytics }) {
  const { published, imported } = report.current;
  const share = published ? Math.round(imported / published * 100) : null;
  return (
    <section className={s.panel}>
      <h2>Источники поездок</h2>
      <div className={s.sources}>
        <div className={s.ring} style={{ background: published
          ? `conic-gradient(#4f6814 ${imported / published * 100}%, #e8bb73 0)` : undefined }}>
          <strong>{share === null ? "—" : `${share}%`}<small>Telegram</small></strong>
        </div>
        <div className={s.legend}>
          <p>Telegram <b>{fmt(imported)}</b></p>
          <p>BikeTrips <b>{fmt(published - imported)}</b></p>
        </div>
      </div>
      <div className={s.row}>
        <span>Заполняемость групп</span>
        <strong>{report.occupancy === null ? "—" : `${report.occupancy}%`}</strong>
      </div>
      <small>Поездок с лимитом на сайте — {fmt(report.limitedTrips)}</small>
    </section>
  );
}

function value(row: AnalyticsRank, key: Column) {
  if (key === "rate") return row.views ? row.clicks / row.views : null;
  if (key === "growth") return row.applications - row.previousApplications;
  if (key === "clickGrowth") return row.clicks - row.previousClicks;
  return row[key];
}

const percent = new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 1 });

function cell(row: AnalyticsRank, key: Column) {
  const number = value(row, key);
  if (number === null) return "—";
  if (key === "rate") return percent.format(number);
  return key === "growth" || key === "clickGrowth" ? <Delta value={number} /> : fmt(number);
}

function Ranking({ rankings }: Pick<AdminAnalytics, "rankings">) {
  const [group, setGroup] = useState<Dimension>("trips");
  const [sort, setSort] = useState<Column>("views");
  const [ascending, setAscending] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const fields: Column[] = group === "channels" ? ["published", "views", "clicks", "rate", "clickGrowth"]
    : group === "trips" ? ["views", "applications", "clicks"]
    : ["published", "views", "applications", "participants", "clicks"];
  if (group === "cities") fields.push("growth", "clickGrowth");
  const rows = [...rankings[group]].sort((a, b) => {
    const left = value(a, sort);
    const right = value(b, sort);
    if (left === null || right === null) return Number(left === null) - Number(right === null);
    return (right - left) * (ascending ? -1 : 1);
  });
  return (
    <section className={s.panel}>
      <div className={s.row}>
        <h2>Рейтинги</h2>
        <div className={s.tabs}>
          {(Object.keys(dimensions) as Dimension[]).map(key => (
            <button key={key} aria-pressed={group === key} onClick={() => {
              setGroup(key);
              setSort(key === "cities" ? "applications" : "views");
              setAscending(false);
              setExpanded(false);
            }}>{dimensions[key]}</button>
          ))}
        </div>
      </div>
      {rows.length ? <>
        <div className={s.scroll}>
          <table aria-label={dimensions[group]}>
            <thead><tr>
              <th scope="col">{dimensions[group]}</th>
              {fields.map(key => (
                <th scope="col" key={key} aria-sort={sort === key ? ascending ? "ascending" : "descending" : "none"}>
                  <button onClick={() => {
                    setAscending(sort === key && !ascending);
                    setSort(key);
                  }}>{columns[key]} {sort === key ? ascending ? "↑" : "↓" : "↕"}</button>
                </th>
              ))}
            </tr></thead>
            <tbody>{rows.slice(0, expanded ? rows.length : 10).map(row => (
              <tr key={row.id}>
                <th scope="row">{row.name}</th>
                {fields.map(key => <td key={key} data-label={columns[key]}>{cell(row, key)}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
        {rows.length > 10 && <button className={s.more} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Свернуть" : `Показать все строки (${rows.length})`}
        </button>}
        <small>{group === "cities" || group === "channels" ? "Δ — разница с предыдущим периодом."
          : "До 100 лидеров по просмотрам. При равенстве учитываются заявки и клики."}</small>
      </> : <p className={s.empty}>За этот период данных нет</p>}
    </section>
  );
}

export function Dashboard({ report }: { report: AdminAnalytics }) {
  const [metric, setMetric] = useState<Metric>("published");
  const { daily, current, previous } = report;
  const start = daily[0]?.date;
  const end = daily.at(-1)?.date;
  const previousDate = (iso: string) => {
    const day = new Date(iso);
    day.setUTCDate(day.getUTCDate() - daily.length);
    return date(day.toISOString());
  };
  return (
    <>
      <div className={s.row}>
        <p>Всего пользователей <b>{fmt(report.totalUsers)}</b></p>
        {start && end && <small>
          {date(start)}{end !== start && ` — ${date(end)}`} · МСК · Сравнение с периодом {previousDate(start)}
          {end !== start && ` — ${previousDate(end)}`}
        </small>}
      </div>
      <div className={s.cards}>
        {keys.map(key => (
          <button key={key} aria-pressed={metric === key} onClick={() => setMetric(key)}>
            {metrics[key]}
            <span className={s.row}>
              <strong>{fmt(current[key])}</strong>
              <Delta value={current[key] - previous[key]} />
            </span>
          </button>
        ))}
      </div>
      <div className={s.charts}>
        <Trend key={daily.length} daily={daily} metric={metric} />
        <Sources report={report} />
      </div>
      <p className={s.note}>Просмотры и клики по внешней записи учитываются только для клубных поездок.
        Клик не подтверждает запись. Сегодняшний день ещё не завершён.</p>
      <Ranking key={daily.length} rankings={report.rankings} />
      <details className={s.panel}>
        <summary>Как считаются показатели</summary>
        <p>Пользователи — аккаунты с подтверждённой почтой или Telegram. Новые считаются по дате создания.
          Активные — уникальные авторы публикаций на сайте и заявители. Один человек за период считается один раз.</p>
        <p>Публикации считаются по сохранённой дате первого выхода в афишу. Старые поездки без этой даты не включены.
          Заполняемость — средняя доля подтверждённых мест в опубликованных за период поездках BikeTrips с лимитом, кроме отменённых.</p>
        <p>Заявка — первая запись человека на поездку, включая очередь, ожидание подтверждения и позднее отменённые записи.
          Отмены считаются по последнему изменению записей в статусе «Отменена». Повторная запись заменяет прежний статус.</p>
        <p>Город и организатор определяются по текущим данным поездки. Участники — уникальные люди с подтверждёнными сейчас заявками, поданными в этот период.
          Переходы по ссылке и просмотры клубных поездок считаются с повторами. Источник Telegram — основной канал импорта. Для канала без просмотров доля кликов не рассчитывается.</p>
      </details>
    </>
  );
}
