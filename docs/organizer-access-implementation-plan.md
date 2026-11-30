# План реализации: частные организаторы, клубы и четыре роли

## 1. Назначение

Документ превращает [PRD](organizer-access-prd.md), [техническую спецификацию](organizer-access-technical-spec.md) и [тест-план](organizer-access-test-plan.md) в последовательность задач для локальной разработки BikeTrips.

План рассчитан на существующий монорепозиторий и сохранение текущих поездок, импорта, участников, файлов, модерации и уведомлений. Это не план одношагового переписывания: схема и поведение переводятся через expand → backfill → switch → contract.

## 2. Допущения и границы оценки

- Оценка дана в **идеальных инженерных днях**, без ожидания согласований, доступа к production-like данным, внешних сбоев и контекст-свитчинга.
- Базовое допущение — один full-stack разработчик, знакомый с TypeScript, NestJS, TypeORM и Next.js.
- Ориентировочный объём полного первого switch release: **32–43 идеальных дня**, то есть примерно **7–9 календарных недель одного разработчика** при устойчивой полной загрузке. Это плановый диапазон, а не обещание срока.
- Даты не назначаются: доступная команда, скорость review и сроки пользователем не заданы.
- Объёмы production-данных, время миграций, фактическая версия/обёртка Telegram Bot API и окончательный E2E stack должны быть установлены в A0, а не предполагаться.
- Код разрабатывается непосредственно на локальном `main`. После завершения реализации пользователь получает готовность к локальному тестированию; push в `origin/main` и production deploy выполняются только по отдельному явному запросу.
- Contract-миграция с удалением legacy полей не входит автоматически в первый switch release и требует отдельного подтверждения.

## 3. Состав и зависимости пакетов

| ID | Пакет | Основные зависимости | Оценка, дней | Deployable результат |
| --- | --- | --- | ---: | --- |
| A0 | Baseline, окружение и preflight | Готовые документы | 1 | Воспроизводимая среда, baseline и отчёт исходных данных |
| A1 | Domain, сущности и expand-миграция | A0 | 2–3 | Новые таблицы/поля без изменения поведения |
| A2 | Централизованная access policy | A1 | 3–4 | Единая авторизация поездок, участников и файлов |
| A3 | Клубы, memberships и invitations | A1, A2 | 3–4 | Backend командного доступа и передачи владения |
| A4 | Ведущие и контекст создания поездки | A2, базовые memberships из A3 | 3–4 | Backend четырёх ролей и корректный `organizerId` |
| A5 | Backfill, reconciliation и switch compatibility | A1–A4 | 2–3 | Существующие данные переведены на новую модель без destructive изменений |
| A6 | Новый import attribution и takeover | A2, A4, A5 | 4–5 | Клуб, люди, контакты и источник сохраняются раздельно |
| A7 | Claim person/club и Telegram verification | A1, A3, A5 | 3–4 | Безопасное получение управления профилем |
| A8 | Web-кабинеты и интерфейсы четырёх ролей | A2–A4; для claim/takeover также A6–A7 | 5–7 | Полный desktop/mobile пользовательский сценарий |
| A9 | Audit, уведомления и admin operations | A2–A7 по мере появления событий | 3–4 | Журнал, уведомления, споры и служебные операции |
| A10 | Hardening, dry run и полный regression | A1–A9 | 3–4 | Кандидат на локальное приёмочное тестирование и switch |
|  | **Итого до отдельной contract-миграции** |  | **32–43** |  |

A9 начинается как сквозная работа одновременно с ранними mutations: нельзя отложить весь audit до конца и затем пытаться восстановить события. Отдельный пакет A9 завершает журнал, уведомления, просмотр и служебные операции.

A8 также можно разбивать на вертикальные части раньше, но полный web regression выполняется после стабилизации API A6–A7.

## 4. Детализация задач

### A0. Baseline, окружение и preflight — 1 день

**Зависимости:** утверждённые PRD/spec/test plan.\
**Файлы:** `package.json`, `vitest.config.ts`, database/test config, `apps/api/package.json`, docs/runbook при необходимости.\
**Результат:** известна исходная работоспособность, воспроизводимо создаётся тестовая PostgreSQL, выбран E2E подход, зафиксированы production-like риски.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A0.1 | Проверить локальный `main`, `git status`, актуальные миграции и отсутствие чужих незакоммиченных изменений | Короткая baseline-запись; новые изменения не смешаны с неожиданными файлами | Повторный `git status` |
| A0.2 | Запустить текущие lint/typecheck/test/build до изменений | Baseline результатов и список уже существующих сбоев | Четыре команды, сбои не приписываются новой работе |
| A0.3 | Настроить изолированную integration test БД и deterministic seed fixtures | Test setup/teardown, независимые transactions/schema, безопасный env guard | Тест дважды создаёт и очищает данные без дублей |
| A0.4 | Проверить browser test capabilities и выбрать E2E runner | Явное решение и минимальный smoke test; не считать lockfile наличием runner | Browser smoke открывает локальный web |
| A0.5 | Подготовить read-only preflight SQL/скрипт по существующей схеме | Counts по organizers/trips/imported posts/placeholders/duplicates | Отчёт не меняет БД |
| A0.6 | Получить обезличенную production-like копию либо реалистичный generated dataset | Dataset, сопоставимый по форме и связям; фактический production объём отмечен как известный/неизвестный | Preflight и план последующего dry run |

**Выход:** baseline сохранён; тестовая БД и E2E smoke работают; неизвестные объёмы явно записаны.\
**Не делать:** production mutations, contract-миграции, установку нового стека без необходимости.

### A1. Domain, сущности и expand-миграция — 2–3 дня

**Зависимости:** A0.\
**Файлы:** `packages/domain/src/index.ts`, `apps/api/src/infrastructure/database/entities/`, `data-source.ts`, новая `*-AddOrganizerAccessFoundation.ts`.\
**Результат:** создаются новые таблицы, nullable поля и индексы; текущее приложение продолжает работать на legacy reads.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A1.1 | Добавить общие enums/types для organizer kinds, membership roles, leaders, claims, invitations, management/source sync | Единый источник доменных строк; `trip_leader` отделён от membership | Typecheck и unit tests типов/констант |
| A1.2 | Добавить `OrganizerMembership`, `OrganizerInvitation`, `TripLeader` entities | Relations, statuses, timestamps и partial unique indexes | POL-DB constraints прямым save/SQL |
| A1.3 | Добавить external identities, aliases, claim requests и audit event entities | Схема доказательств и аудита без секретов | Entity/migration integration tests |
| A1.4 | Расширить organizers, trips, import sources и imported posts nullable полями | `created_by`, `import_source`, modes, resolution JSON и остальные поля spec | Expand на старой копии; legacy API остаётся работоспособным |
| A1.5 | Зарегистрировать entities и миграцию, проверить повторный запуск на чистой БД | Полный data source без ручного schema drift | Миграция вверх на пустой и старой БД |
| A1.6 | Добавить минимальные repository fixtures для всех четырёх ролей | Повторно используемые builders без общего mutable state | Seed tests, отсутствие cross-test зависимостей |

**Выход:** MIG-002 и POL-DB пройдены; legacy reads/writes не изменились; `npm run typecheck` успешен.\
**Rollback:** удалить deploy expand-кода/вернуть приложение; destructive rollback новых пустых структур не требуется для продолжения старого read path.

### A2. Централизованная access policy — 3–4 дня

**Статус 2026-11-26:** backend policy, owner backfill, trip/participant/file authorization, batch feed/listMine, viewer capabilities и recipient resolution реализованы. Управление командой и leaders остаётся в A3/A4; takeover импортированных поездок — в A6.

**Зависимости:** A1.\
**Файлы:** `organizer-access.service.ts`, trips service/controller/serializer, participants, route files, covers, pending revisions, feed/list methods.\
**Результат:** все owner-like решения используют одну policy; JWT не содержит клубные роли.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A2.1 | Реализовать загрузку active membership/leader и вычисление `TripAccess` | Чистая матрица owner/admin/organizer/leader/platform admin | POL-001…022 |
| A2.2 | Реализовать assert-методы для create, trip, participants, club и team | Единые безопасные ошибки и отсутствие доверия DTO role | Unit + API forbidden cases |
| A2.3 | Перевести trip detail/update/status/review/pending revisions на policy | Нет решений через `organizer.userId` | API/IDOR и moderation regression |
| A2.4 | Перевести participants, waitlist, GPX, cover и pending cover | Одинаковые права на вложенных ресурсах | IDOR каждого endpoint и прямого файла |
| A2.5 | Перевести listMine/feed/canManage/serializers и организаторские списки | Серверная область видимости без клиентской фильтрации по user ID | Список не раскрывает чужие IDs; N+1 query tests |
| A2.6 | Добавить `management_mode=platform` guard и archived club behavior | До takeover клубные mutations запрещены | POL-012…018 |
| A2.7 | Найти и удалить рабочие legacy authorization-условия | Поисковый отчёт; legacy поле только в migrations/fixtures | Grep + полный trips/participants regression |

**Выход:** POL и соответствующие API/IDOR suites зелёные; platform moderation не ослаблена; serializers не раскрывают внутренние user IDs.\
**Особое внимание:** не ограничиваться controllers; проверка должна выполняться в service layer и для вызовов из других модулей.

### A3. Клубы, memberships и invitations — 3–4 дня

**Статус 2026-11-26:** реализованы backend создания клуба, контексты `/me/organizers`, клубный профиль и scoped trips, команда и audit allowlist, персональные приглашения с HMAC и 7-дневным сроком, accept/revoke/expiry с `FOR UPDATE`, membership revoke с явной обработкой будущих leaderships, 10-минутная email/Telegram reauthentication, транзакционная ownership transfer и архивация. Raw invitation tokens и контакты invitee отсутствуют в preview и audit. Web UI этих сценариев входит в A8; полноценные уведомления и операционный UI журнала завершаются в A9.

**Зависимости:** A1, A2.\
**Файлы:** organizers services/controllers/DTO, memberships, invitations, auth reauthentication, domain/API client.\
**Результат:** клуб создаётся с одним owner; роли выдаются персональными приглашениями; передача владения транзакционна.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A3.1 | Реализовать создание клуба, контексты `/me/organizers` и профильные endpoints | Owner при создании, отсутствие verified, корректные capabilities | API create/context/public-private tests |
| A3.2 | Реализовать клубные приглашения и хеширование токенов | Owner/admin ограничения, 7 дней, безопасный preview | INV-001…008, INV-018 |
| A3.3 | Реализовать accept/revoke/expiry с `FOR UPDATE` | Одноразовое принятие, invitee matching, отсутствие дублей | INV-009…017 и параллельный accept |
| A3.4 | Реализовать список команды и revoke membership | Немедленный отзыв, защита owner, обработка остаточных leaders | REV suite со старым JWT |
| A3.5 | Реализовать recent reauthentication | Отдельный 10-минутный sensitive-action token без клубных ролей | Purpose/subject/expiry API tests |
| A3.6 | Реализовать ownership transfer transaction | Accept, остаточная роль, один active owner, race protection | OWN-001…011 на реальном PostgreSQL |
| A3.7 | Реализовать архивацию клуба и базовые клубные ограничения | История сохраняется; новые поездки запрещены | Archive matrix и FK/data preservation |

**Выход:** INV/REV/OWN пройдены; один owner гарантирован БД и транзакциями; нет общих аккаунтов/паролей.\
**Audit hook:** каждая mutation уже вызывает транзакционный `AuditService`, даже если полный UI журнала появится в A9.

### A4. Ведущие и контекст создания поездки — 3–4 дня

**Статус 2026-11-26:** реализованы назначение и персональные приглашения ведущих, accept/update/revoke с транзакциями и защитой от гонок, один active primary, раздельные public/can_manage flags, управляющий и публичный списки, `/me/leading`, доменные типы и typed API client. Приглашение создаёт личный профиль без клубного membership. Публичные trip serializers скрывают внутренние user IDs и управляющие права. Создание, изменение и отмена native trip сохраняют клубный контекст, исполнителя и транзакционный audit. Web UI этих сценариев входит в A8; уведомления о leader invitations завершаются в A9.

**Зависимости:** A2; активные memberships из A3.\
**Файлы:** `trip-leaders.*`, trips create/update services, DTO/serializers, domain/API client.\
**Результат:** чистый `trip_leader` управляет только назначенной поездкой; создание от клуба больше не подменяется личным профилем.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A4.1 | Реализовать leader invitation/assignment с primary/public/can_manage | Разделение публичной атрибуции и управления | Pending/public/revoked policy tests |
| A4.2 | Реализовать accept, update и revoke leader | Одно active assignment, один primary, немедленный отзыв | API/IDOR и race tests |
| A4.3 | Реализовать `/me/leading` и управляющий список leaders | Только собственные назначения и разрешённый список | Serializer и scoped list tests |
| A4.4 | Исправить `TripsService.create()` и multipart create для `dto.organizerId` | Backend проверяет контекст, сохраняет клуб и `created_by` | Owner/admin/organizer успех; leader/outsider запрет |
| A4.5 | Обеспечить organizer scope для созданных и дополнительно назначенных поездок | Корректное объединение membership и leader доступа без расширения чистого leader | POL-003…007 |
| A4.6 | Обновить trip public/manage serializers | `organizer + leaders`, compatibility `importedOrganizer` только временно | Public JSON snapshot/contract tests |
| A4.7 | Добавить actor/club контекст в trip updates и уведомления | Исполнитель отличается от публичного организатора | Service tests существующих статусов |

**Выход:** backend четырёх ролей работает end-to-end на native trips; создание личной поездки не регрессирует; moderation сохраняется.

### A5. Backfill, reconciliation и switch compatibility — 2–3 дня

**Статус 2026-11-26:** реализованы native/imported backfill, nullable organizer для явного unknown, source через `imported_posts`, исторические public non-managing leaders, identities/aliases без fuzzy merge, attribution status/resolution и неразрушающий rollback. Добавлены legacy-schema integration test и read-only reconciliation с IDs, severity и checksum публичных идентификаторов. Public trip contract и web поддерживают `organizer: null`; compatibility `importedOrganizer` и legacy DB columns сохранены. Production-like dry run, backup restore и окончательная нулевая сверка production данных не выполнялись и остаются обязательными перед switch на production.

**Зависимости:** A1–A4.\
**Файлы:** новые backfill migrations/scripts, reconciliation report, serializers/web compatibility.\
**Результат:** существующие memberships и поездки перенесены, а приложение переключено на новые reads без удаления legacy полей.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A5.1 | Реализовать backfill owner memberships | Только реальные claimed users; claimed_at; нет owner у unclaimed | MIG-003 и повторный запуск |
| A5.2 | Реализовать native trips backfill | Creator, organizer, `management_mode=organizer` | MIG-004 |
| A5.3 | Реализовать imported trips backfill через `imported_posts.trip_id → source_id` | Source, organizer, public non-managing leaders, modes и statuses | MIG-005…008 |
| A5.4 | Реализовать identities/aliases backfill без нечётких слияний | Stable IDs/URLs, username history и конфликтная очередь | Duplicate/case/city tests |
| A5.5 | Реализовать reconciliation по IDs и aggregates | Повторяемый отчёт расхождений с severity и списком IDs | MIG-009…012; нет скрытых discrepancies |
| A5.6 | Включить новые reads/writes с compatibility для старых clients | Switch code path без contract; web использует organizer/leaders | Full API/web regression до удаления полей |
| A5.7 | Проверить rollback до contract | Задокументированный и выполненный возврат на legacy read path | MIG-013 |

**Выход:** нулевые нерешённые расхождения; MIG-001…013 пройдены на production-like копии; исходные source URLs и публичные IDs сохранены.\
**Блокер:** неизвестные зависимости placeholder users или imported trips без разрешимого source останавливают switch до ручного решения.

### A6. Новый import attribution и takeover — 4–5 дней

**Статус 2026-11-27:** реализованы extraction v2 и legacy adapter, deterministic resolver, external identity/alias matching, создание nullable-organizer поездок и non-managing leaders, admin attribution review, takeover и compare-only source revisions. Shadow comparison выполняется в rollback transaction и сохраняет отчёт; изменения shadow не применяются автоматически.

**Зависимости:** A2, A4, A5.\
**Файлы:** `trip-post-extraction.ts`, trip imports service, новый resolver, imported post entities, admin attribution, takeover/source sync.\
**Результат:** импорт сохраняет клуб, людей, контакты и источник независимо; unknown допустим; права не создаются.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A6.1 | Ввести версионированную extraction schema и adapter старых сохранённых данных | Organizations, people, contacts, sourceUsage и evidence | Schema contract и IMP-023 |
| A6.2 | Обновить prompt с запретом contact/registration → organizer без evidence | Версия prompt и набор evaluation fixtures | Ручной evaluation + schema tests |
| A6.3 | Реализовать deterministic `ImportedOrganizerResolver` | `OrganizerResolution` с organizer/leaders/candidates/reasons/status | Golden IMP-001…018 |
| A6.4 | Реализовать external identity/alias matching и очередь неоднозначности | Stable ID сначала; имя+город только candidate; нет fuzzy auto-merge | IMP-009…016 |
| A6.5 | Перевести `createImported()` и update path на новые связи | Source, nullable organizer, non-managing leaders, platform mode | IMP-017…024 и повторный импорт |
| A6.6 | Реализовать admin attribution review | Подтверждение/изменение/unknown, reviewer/time/evidence | Admin IDOR, audit и serializer tests |
| A6.7 | Реализовать takeover и compare/locked source sync | Клуб получает управление без перезаписи ручных полей и регистрации | Takeover matrix, IMP-019…021 |
| A6.8 | Сравнить shadow resolution со старым поведением на сохранённых posts | Отчёт расхождений до включения нового resolver | Нет автоматических memberships в обоих путях |

**Выход:** все golden import cases пройдены; канал не подставляется вместо unknown; claim не является побочным эффектом импорта.\
**Rollout:** сначала shadow/dry comparison на сохранённых extraction, затем новый path для новых posts, затем controlled backfill только после review.

### A7. Claim person/club и Telegram verification — 3–4 дня

**Зависимости:** A1, A3, A5.\
**Файлы:** claims service/controller, external identities, Telegram verification adapter, auth Telegram flow, admin claims.\
**Результат:** управление существующим профилем выдаётся по доказательству, а не по имени или контакту.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A7.1 | Реализовать claim request lifecycle и собственные заявки пользователя | Pending/approved/rejected/cancelled и безопасные errors | Lifecycle/API authorization tests |
| A7.2 | Реализовать автоматический person claim по подтверждённому Telegram user ID | Однозначный unclaimed match, атомарный owner/identity/request/audit | Person claim и race tests |
| A7.3 | Реализовать Telegram adapter с server-side `getChat/getChatMember` | Stable chat/user IDs, никаких клиентских доказательств | Typed fake TG-001…014 |
| A7.4 | Реализовать атомарный club claim и verified external identity | Creator/administrator, bot admin, один owner | TG success/failure/parallel cases |
| A7.5 | Реализовать access request для claimed club и повторную проверку | Нет захвата; `needs_reverification` без удаления истории | Claimed/username change tests |
| A7.6 | Реализовать manual review и dispute operations | Только platform admin, comments, audit и конфликт состояния | Manual claim/dispute tests |
| A7.7 | Добавить отдельный Telegram test-channel runbook | Воспроизводимая реальная проверка без production dependency в npm test | TG-001…005 вручную на тестовом канале |

**Выход:** TG и person claim suites пройдены; bot token/evidence не утекают; claimed club нельзя захватить автоматически.

**Статус A7 на локальном `main`:** реализованы claim lifecycle, person/club Telegram verification, access requests, manual approve/reject, reauthentication, reverify и audit. Старый захват person по username при Telegram login отключён: теперь вход подтверждает только Telegram account, а claim выполняется отдельной транзакцией. Автоматические проверки используют typed fake и временную PostgreSQL. Реальный тестовый канал не проверялся; порядок ручной проверки описан в [Telegram claim runbook](organizer-access-telegram-claim-runbook.md). UI остаётся задачей A8, merge дублей — A9.

### A8. Web-кабинеты и интерфейсы четырёх ролей — 5–7 дней

**Статус реализации 2026-11-29:** добавлены список и создание клубов, dashboard по capabilities, настройки, команда, приглашения, передача владения с reauth, архивация и audit; claim/access request, кабинет `/leading`, accept клубных и leader-приглашений; выбор organizer context в trip wizard с защитой от stale local draft; управление ведущими в редакторе поездки; admin claim review и attribution; публичные organizer/leaders и отдельный источник импорта. Полный локальный regression: 68 файлов и 413 unit/integration tests, 16 Playwright tests (все E2E-001…012 и 4 smoke), lint, typecheck включая E2E, build и migration apply/revert успешны. Сохранены и визуально проверены 8 screenshots на ширинах 360, 390, 430, 768 и 1440 px; автоматические проверки не обнаружили горизонтального overflow. Исправлены runtime metadata TypeORM, перехват `NEXT_REDIRECT`, список pending leaders, Telegram gateway и UI группировки revoke-контролов. Реальный Telegram-канал, физические мобильные устройства, email reauth delivery и реальные notification flows не проверялись. Это не production switch; production dry run, backup restore и пользовательская локальная приёмка остаются обязательными перед выпуском.

**Зависимости:** A2–A4; страницы claim/takeover также A6–A7.\
**Файлы:** `apps/web/app/profile`, `clubs`, `leading`, `invitations`, `organizers/[id]/claim`, `trips/new`, `lib/api.ts`, общие components; `packages/api-client`.\
**Результат:** пользователь выполняет все ключевые сценарии без прямых API calls, на desktop и mobile.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A8.1 | Добавить typed API client и серверные контексты профиля | Личный профиль, клубы, `/leading`; без фильтрации по public userId | API client contract/profile tests |
| A8.2 | Добавить выбор контекста в trip wizard | Сохранение полей при переключении и обработка `403` | E2E-001, E2E-005 |
| A8.3 | Реализовать создание клуба, dashboard и настройки по capabilities | Разные экраны owner/admin/organizer; archived/error/empty | Role component/E2E tests |
| A8.4 | Реализовать team, приглашения и объяснения ролей | Owner/admin ограничения, invite states, revoke confirmation | E2E-003…004, mobile team cards |
| A8.5 | Реализовать назначение ведущих и `/leading` | Pending/accept/revoke, только scoped действия | E2E-006…007 |
| A8.6 | Реализовать ownership transfer, reauth и архивацию UI | Явные последствия, получатель и остаточная роль | E2E-008 и ошибки reauth |
| A8.7 | Реализовать claim/access request и takeover/source review | Unclaimed/claimed/conflict; источник остаётся видимым | E2E-009…010 |
| A8.8 | Обновить публичные organizer/trip cards | «Клуб + ведущие», отдельный contact, unknown без channel substitution | Serializer/UI contract и визуальная проверка |
| A8.9 | Реализовать admin attribution/claim/dispute интерфейсы | Evidence, candidates, reviewer actions и безопасные ошибки | E2E-011 и admin permissions |
| A8.10 | Довести responsive/accessibility и потерю доступа | Все loading/empty/error/forbidden states, mobile cards, focus | E2E-012 и ручная desktop/mobile проверка |

**Выход:** E2E-001…012 пройдены; нет dead controls, overflow или доступных только визуально запрещённых действий; screenshots сохранены.\
**Примечание:** capabilities улучшают UI, но не заменяют backend tests.

### A9. Audit, уведомления и admin operations — 3–4 дня

**Статус 2026-11-29:** реализованы глобальный request context и `x-request-id`, централизованный транзакционный `AuditService` с allowlist и повторной очисткой legacy metadata, журнал клуба с русскими подписями и owner/admin scope, атомарный source revision review, durable post-commit уведомления для invitations/membership/ownership/leaders/claims/takeover/import review, безопасный admin merge дублей с reauthentication и сохранением публичного resolve исходного профиля. Merge запрещает неявный перенос memberships, требует снять активные leader assignments и останавливается при конфликтах identities/aliases. Добавлены безопасные structured logs для denials, duplicate invitations, ambiguous attribution, merge и notification enqueue failures. Экспорт контактов A9.7 не входит в релиз и не реализовывался. Физическая доставка Telegram/email и внешние alerting/metrics backend не проверялись; используются существующие durable retry и логи приложения.\

**Зависимости:** события A2–A7; сквозной audit начинается раньше.\
**Файлы:** audit module/service, notifications/email/Telegram queue, `apps/bot/src/notification-text.ts`, admin organizer moderation/merge.\
**Результат:** чувствительные действия объяснимы и расследуемы без раскрытия секретов.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A9.1 | Завершить транзакционный AuditService и allowlist metadata | Все действия spec, actor/organizer/trip/request ID, без секретов | AUD suite и rollback tests |
| A9.2 | Реализовать журнал клуба и служебный аудит | Owner полный, admin operational, остальные без доступа | API/IDOR/UI журнала |
| A9.3 | Добавить события приглашений, ролей, ownership, leaders и claim в уведомления | Правильные получатели, actor и клубный контекст | NOT suite |
| A9.4 | Добавить trip update/takeover/import review уведомления | Post-commit enqueue, существующие retries | Failure/retry integration tests |
| A9.5 | Реализовать безопасный merge дублей | Transactional перенос связей, конфликт identities/owner, история | Merge integration и rollback |
| A9.6 | Добавить structured logs, metrics и alerts | Policy denials, owner conflicts, claim/import/backfill discrepancies | OBS suite; log scan на секреты |
| A9.7 | Добавить reauth/audit для экспорта, если экспорт включается в релиз | Owner/admin only, нет массового доступа organizer/leader | Export security tests |

**Выход:** AUD/NOT/OBS пройдены; ошибка уведомления не откатывает права; admin operations не создают скрытые membership.

### A10. Hardening, dry run и полный regression — 3–4 дня

**Зависимости:** A1–A9.\
**Файлы:** весь затронутый код, migration/reconciliation/rollback runbooks, E2E config, тестовые отчёты.\
**Результат:** готовый к локальному приёмочному тестированию switch release; решение о production и contract ещё не принято.

| ID | Атомарная задача | Deliverable | Проверка |
| --- | --- | --- | --- |
| A10.1 | Повторить полный security matrix и IDOR на всех новых/старых endpoints | Нет пропущенных service paths и cross-tenant ссылок | Все POL/API/INV/REV/OWN/TG suites |
| A10.2 | Провести production-like migration dry run с замерами | Время, locks, disk/index growth, counts и discrepancies | MIG-001…018, кроме незапрошенного contract apply |
| A10.3 | Проверить backup restore и rollback switch release | Реально восстановленная БД и выполненный rollback runbook | Отдельная среда, зафиксированные результаты |
| A10.4 | Проверить N+1 и concurrency под реалистичным объёмом | Query counts, EXPLAIN при необходимости, параллельные mutations | PERF suite и baseline comparison |
| A10.5 | Прогнать golden import и повторные imports на сохранённых posts | Нет дублей, memberships, потери источников или ручных правок | Полный IMP suite |
| A10.6 | Прогнать desktop/mobile E2E и существующий product regression | Все четыре роли, claim, import, модерация и файлы | E2E-001…012 + regression checklist |
| A10.7 | Выполнить финальные команды и проверить diff/status | Воспроизводимый отчёт и чистый от неожиданных изменений working tree | `lint`, `typecheck`, `test`, `build`, `git diff --check` |
| A10.8 | Подготовить локальную приёмку для пользователя | Короткий сценарий проверки, известные ограничения и список изменений | Пользователь может проверить локальный `main`; без push |

**Выход:** релиз готов к локальному тестированию пользователем. Это не означает разрешение на push или production deploy.

## 5. Последовательность развёртывания

### Increment 0 — подготовка, без изменения поведения

**Состав:** A0–A1.\
**Результат:** test infrastructure, preflight и expand-схема.\
**Развёртывание:** допустимо как независимый нерискованный релиз после миграционных проверок; старое приложение продолжает читать legacy поля.

### Increment 1 — безопасное backend-ядро

**Состав:** A2–A4.\
**Результат:** единая policy, клубные роли, приглашения, leaders и правильный контекст создания.\
**Развёртывание:** за feature flag или вместе с совместимым web; без switch существующих данных до A5.

### Increment 2 — backfill и switch

**Состав:** A5.\
**Результат:** новые reads/writes для всех существующих поездок, compatibility responses.\
**Обязательные условия:** dry run, нулевые нерешённые discrepancies, backup restore и rollback.\
**Запрещено:** одновременный DROP `organizers.user_id`, `imported_organizer_id`, `channel` или legacy source links.

### Increment 3 — корректный импорт

**Состав:** A6.\
**Результат:** новая атрибуция, moderation и takeover.\
**Развёртывание:** shadow resolution → controlled enable → наблюдение за `needs_review/unknown` и ошибками.

### Increment 4 — claim и пользовательский запуск

**Состав:** A7–A9.\
**Результат:** claim, полный web, журнал, уведомления и admin operations.\
**Развёртывание:** сначала внутреннее/локальное тестирование, затем production только по запросу пользователя.

### Increment 5 — стабилизация

**Состав:** A10.\
**Результат:** доказанная готовность switch release.\
**Наблюдение:** технические и продуктовые метрики, 403/5xx, claim queue, attribution errors, обращения владельцев.

### Отдельный Increment 6 — contract

**Состав:** отдельно спроектированная миграция после стабильного switch.\
**Условия:** повторный preflight, отсутствие legacy reads/FK, резервная копия, отдельный бэкап/rollback runbook и явное подтверждение пользователя.\
**Объём:** удаление `imported_organizer_id`, legacy ownership/claimed fields, неиспользуемого `channel`, безопасная очистка placeholder users и финальные CHECK constraints.

Оценка 32–43 дня относится к полному switch release и не включает неопределённый период наблюдения перед contract. Сам contract оценивается после фактической сверки оставшихся зависимостей.

## 6. Definition of Ready для каждого пакета

Перед началом пакета:

- его входные зависимости завершены и проверены;
- соответствующие разделы PRD/spec не противоречат друг другу;
- API и DB изменения имеют обратную совместимость на текущем increment;
- определены test IDs из тест-плана;
- определён rollback и влияние на существующие данные;
- для миграции известен target dataset и способ reconciliation;
- для UI имеются capabilities, ошибки и mobile states;
- для внешнего сервиса есть fake и безопасный тестовый сценарий;
- нет необходимости использовать production secrets для локальной разработки.

Если пакет обнаруживает новое продуктовое противоречие, оно сначала записывается и разрешается в PRD/spec; нельзя молча выбирать другое поведение в коде.

## 7. Definition of Done каждой атомарной задачи

- код и миграции соответствуют PRD/spec;
- добавлены или обновлены автоматические проверки, указанные в таблице;
- нет обхода централизованной policy;
- публичные и управляющие serializers разделены;
- audit добавлен к каждой чувствительной mutation сразу, а не отложен;
- ошибки не раскрывают существование скрытых объектов или секреты;
- миграции проверены на чистой и старой схеме;
- списки проверены на N+1;
- UI проверен на mobile и при потере доступа;
- связанные тесты, lint/typecheck затронутых workspaces и build при необходимости успешны;
- `git status` просмотрен, чужие изменения не перезаписаны;
- документация/runbook обновлена, если поведение или команды изменились;
- задача оставлена на локальном `main`; push не выполняется без запроса.

## 8. Риски и способы снижения

| Риск | Ранний сигнал | Снижение |
| --- | --- | --- |
| Пропущенный owner-like endpoint | Разные ответы на trip/participants/files | Централизованная policy, endpoint inventory, обязательный IDOR параметризованный suite |
| Ошибочная миграция imported source | Поездки без source или несовпадающие counts | Только связь через imported_posts; preflight; отчёт IDs; запрет contract |
| Дубли/неправомерный claim | Два owner, username conflict | Stable IDs, транзакции, partial unique index, manual dispute, race tests |
| Неверная атрибуция импорта | Contact стал organizer, клуб поглотил ведущего | Golden dataset, shadow resolver, evidence и manual review |
| Права сохраняются после отзыва | Старый JWT продолжает работать | DB check на каждый запрос, отсутствие роли в JWT, revoke integration tests |
| Гонка приглашений/владения | Два membership или два owner | `FOR UPDATE`, транзакции и реальные parallel DB tests |
| Старый UI раскрывает внутренние данные | `organizer.userId` в public JSON | Отдельные serializers и contract snapshots |
| Деградация списков | Query count растёт с числом карточек | Индексы, scoped query builders, query count/EXPLAIN |
| Большие locks при миграции | Dry run превышает безопасное окно | Замеры заранее, батчевый backfill при необходимости, отдельный deploy plan |
| Рост объёма из-за полного web/API в одном релизе | Нестабильные контракты и отложенная интеграция | Вертикальные slices внутри пакетов, compatibility и ранние E2E |
| Telegram API отличается от ожиданий | Неподдерживаемый chat/ответ/ошибка | A0/A7 adapter discovery, typed fake, реальный тестовый канал |
| Преждевременный contract | Старые клиенты или FK всё ещё читают legacy | Contract только отдельным подтверждённым increment |

## 9. Rollback и восстановление

### До switch

- expand и новые таблицы не мешают откату приложения;
- feature flags отключают новые club/import paths;
- legacy read path остаётся рабочим и покрытым regression tests;
- backfill повторяем и не должен создавать дубли.

### После switch, до contract

- сохранить совместимость старого кода с новыми записями либо явно описать ограничение rollback;
- перед switch проверить конкретную версию отката на production-like копии;
- вернуть legacy reads только после остановки несовместимых writers, если такие обнаружены;
- не удалять новые audit/membership/leader записи при откате;
- сохранить source of truth и reconciliation после отката.

### После contract

- автоматический `down()` не считается достаточным планом;
- восстановление выполняется из проверенной резервной копии по отдельному runbook;
- contract не запускается без явного подтверждения и доказанного restore.

## 10. Порядок локального тестирования

1. Поднять локальные PostgreSQL/Redis и применить миграции только к локальной БД.
2. Запустить unit/service/API tests, затем golden import и migration fixtures.
3. Запустить API и web, создать личного организатора и клуб.
4. Принять приглашения admin и organizer отдельными тестовыми аккаунтами.
5. Создать клубную поездку organizer, назначить внешнего leader и проверить scoped доступ.
6. Проверить отзыв роли при открытой странице и старом JWT.
7. Проверить передачу владения и гонки в automated DB suite.
8. Выполнить import golden cases и ручную модерацию «клуб + ведущий».
9. Проверить claim на тестовом Telegram-канале и takeover imported trip.
10. Прогнать E2E desktop/mobile, migration dry run, N+1 и rollback.
11. Выполнить финальные команды:

```bash
npm run lint
npm run typecheck
npm test
npm run build
git diff --check
git status --short
```

12. Передать пользователю локальный `main` для приёмки, список сценариев и известные ограничения. Не выполнять push.

## 11. Готовность к старту

Стартовый комплект документов:

- [PRD](organizer-access-prd.md) — продуктовые решения, четыре роли, матрица прав, claim/import/UX;
- [техническая спецификация](organizer-access-technical-spec.md) — PostgreSQL, policy, API, миграции и файловая карта;
- [тест-план](organizer-access-test-plan.md) — приёмочные, security, migration, import и UI проверки;
- настоящий план — задачи A0–A10, зависимости, оценка и deployable increments;
- [исследование модели и конкурентов](organizer-access-model.md) — обоснование и наблюдения по RideHub/Strava/Meetup/Eventbrite.

Открытых продуктовых блокеров для A0/A1 нет. Первая реализационная последовательность: **A0.1 → A0.2 → A0.3/A0.4 → A0.5/A0.6 → A1**. Production-объёмы и существующие сбои выясняются в A0; до этого они не считаются известными фактами.
