# Runbook: backfill и совместимость organizer access

## Границы

A5 использует expand/backfill/switch. Legacy `organizers.user_id`, `is_claimed`, `trips.imported_organizer_id` и остальные старые поля не удаляются. Contract-миграция в этот сценарий не входит.

Неизвестный организатор сохраняется как `trips.organizer_id = null`. Канал не становится клубом автоматически. При нескольких разных источниках одной поездки `import_source_id` остаётся пустым, а посты получают `needs_review`.

## Локальная последовательность

```bash
npm run preflight:organizer-access
# снимок «до» сохраняется в storage/organizer-access-preflight-<время>.json
npm run migration:run -w @biketrips/api
ORGANIZER_ACCESS_BASELINE=storage/organizer-access-preflight-<время>.json npm run reconcile:organizer-access
npm run test:migration:organizer-access
TEST_DATABASE_ADMIN_URL='postgres://biketrips:biketrips@localhost:5432/biketrips' npx vitest run apps/api/src/infrastructure/database/organizer-backfill.integration.test.ts
```

Preflight и reconciliation пишут JSON в `storage/`. Оба выполняются в read-only transaction.

`migration:run` и `migration:revert` работают с `lock_timeout=5s` и `statement_timeout=5min` (переменные `MIGRATION_LOCK_TIMEOUT` и `MIGRATION_STATEMENT_TIMEOUT`). Короткий lock_timeout не даёт `ALTER TABLE` встать в очередь за длинным запросом и заблокировать всех читателей; если миграция не взяла блокировку, она падает и её повторяют, а не подвешивает базу.

Preflight — гейт, а не только отчёт: он возвращает ненулевой код и перечисляет ID по блокерам. Блокеры: профили с одинаковым Telegram-handle без учёта регистра, native-поездка без существующего пользователя-создателя, placeholder-пользователь с участниками или Telegram-аккаунтом. Их нужно разобрать до миграции, а не после.

Reconciliation сравнивает себя со снимком preflight, переданным в `ORGANIZER_ACCESS_BASELINE`: контрольная сумма идентификаторов, слагов и source URL, а также счётчики поездок, участников, листа ожидания, файлов маршрутов и импортированных постов. Уменьшение любого счётчика или изменение суммы — блокер. Без baseline отчёт помечает `baseline_not_compared` со severity `review`: сохранность в этом прогоне не проверялась.

Reconciliation возвращает ненулевой код при блокерах; записи `review` не считаются ошибкой переноса, но требуют последующей ручной атрибуции. Неоднозначный источник поездки (несколько разных источников или ни одного) — `review`; единственный известный источник, не попавший в поездку, — блокер.

## A6: новый импорт и takeover

Новые посты обрабатываются extraction schema v2. Старые сохранённые результаты читаются через `adaptPostExtraction()`. Contact/registration не становятся организатором без явной роли; канал не подставляется вместо unknown. Resolver не создаёт memberships и не подтверждает владение.

Перед controlled backfill выполнить:

```bash
npm run shadow:organizer-resolution
npm run reconcile:organizer-access
```

Shadow-отчёт сохраняется в `storage/import-reports/`. Каждый пост выполняется в отдельном savepoint, а внешняя транзакция откатывается: временные профили resolver не сохраняются. Поля `changed` и `errors` обязательны к разбору; shadow-расхождения не применяются автоматически.

Admin подтверждает атрибуцию через `POST /admin/imported-posts/:id/attribution`. Owner/admin клуба вызывает `POST /trips/:id/take-over`. После takeover `source_sync_mode=compare`; изменения и отмены источника сохраняются в `imported_posts.source_revision`, но не перезаписывают поездку. Применение или отклонение выполняется через `POST /trips/:id/source-sync/review`; внешняя регистрация и source URL сохраняются.

## Критерии перед switch

- Все `blocker` расхождения разрешены по ID, а не только по aggregate count.
- Повторный backfill не меняет количество leaders, aliases и identities и не снимает уже выполненные takeover.
- `rollbackCompatibility.appRollbackSafe` прочитан; если он `false`, зафиксировано, какая сборка считается допустимой целью отката.
- `publicTripIdentityChecksum` и счётчики сохранности сравнены с baseline через `ORGANIZER_ACCESS_BASELINE`, а не прочитаны глазами.
- Проверены карточки native person, imported person, club + leader, channel, unknown.
- Сохранены slug, source URL, participants и файлы — подтверждено сравнением счётчиков, а не выборкой.
- Коллизии Telegram-handle без учёта регистра разобраны: preflight проходит без блокеров, а неоднозначные посты ушли в `needs_review`.
- На production-like копии измерены длительность и locks; backup restore выполнен отдельно.

## Rollback до contract

Backfill migration `1739900000000` намеренно имеет неразрушающий `down()`: перенесённые связи и nullable organizer сохраняются. Legacy колонки не изменяются.

**Откат приложения на сборку, задеплоенную до этой миграции, небезопасен.** Миграция снимает `NOT NULL` с `trips.organizer_id` и оставляет `NULL` у импортированных поездок без известного организатора — это корректные данные, а не потеря. Но прежняя сборка читает связь безусловно: `trips.serializer.ts` вызывает `serializeTripOrganizer(trip.organizer)` и берёт `organizer.id`, а `trips.service.ts` обращается к `trip.organizer.userId` в проверках владельца. На таких строках публичная страница поездки и мутации отвечают 500, а `innerJoin("trip.organizer")` в выборке «мои поездки» молча теряет поездку. Лента не падает: `serializeTripSummary` использует только `organizerId`.

Поэтому порядок обязателен:

1. Сначала выпустить сборку, терпимую к `organizer_id IS NULL` (текущий код уже терпим), и только потом применять миграцию.
2. Перед переключением прочитать `rollbackCompatibility` в отчёте reconciliation. При `appRollbackSafe: false` откат приложения допустим только на NULL-терпимую сборку либо через восстановление backup.
3. Не считать «вернуть предыдущую версию кода» безопасным действием по умолчанию.

При откате приложения:

1. Остановить несовместимые writers, если они появятся в следующих релизах.
2. Вернуть предыдущую версию кода штатным способом, только если она терпима к `NULL` organizer.
3. Не удалять memberships, leaders, aliases, identities, audit и новые trip links.
4. Повторить reconciliation и выборочную проверку карточек, включая поездки без организатора.
5. Зафиксировать расхождения и не запускать contract.

Автоматический `down()` не заменяет backup/restore. Contract и удаление legacy-полей требуют отдельного явного подтверждения пользователя.
