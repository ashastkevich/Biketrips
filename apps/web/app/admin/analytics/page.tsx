import { analyticsPeriods } from "@biketrips/domain";
import Link from "next/link";
import { notFound } from "next/navigation";

import { getAdminAnalytics, getCurrentUser } from "../../lib/api";
import { AppTopbar } from "../../lib/app-topbar";
import { noIndexMetadata } from "../../lib/site";
import { Dashboard } from "./dashboard";
import s from "./analytics.module.css";

export const metadata = { title: "Аналитика", ...noIndexMetadata };

export default async function AnalyticsPage({ searchParams }: {
  searchParams: Promise<{ days?: string | string[] }>;
}) {
  if ((await getCurrentUser())?.role !== "admin") notFound();
  const { days } = await searchParams;
  const period = analyticsPeriods.find(value => String(value) === days) ?? 30;
  const report = await getAdminAnalytics(period).catch(() => null);
  return (
    <>
      <AppTopbar showCreateAction={false} />
      <main className={`shell app-content-shell ${s.page}`}>
        <header className={s.header}>
          <div>
            <Link href="/admin/moderation">← Модерация поездок</Link>
            <h1>Аналитика</h1>
          </div>
          <nav aria-label="Период отчёта" className={s.period}>
            {analyticsPeriods.map(value => (
              <Link key={value} href={`/admin/analytics?days=${value}`} scroll={false}
                aria-current={value === period ? "page" : undefined}>
                {value === 1 ? "Сегодня" : `${value} дней`}
              </Link>
            ))}
          </nav>
        </header>
        {report ? <Dashboard report={report} /> : (
          <p role="alert">Не удалось загрузить аналитику. <a href={`?days=${period}`}>Попробовать снова</a></p>
        )}
      </main>
    </>
  );
}
