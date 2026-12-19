# Тест-план: частные организаторы, клубы и четыре роли

## 1. Назначение и статус

Документ определяет проверку реализации [PRD](organizer-access-prd.md) и [технической спецификации](organizer-access-technical-spec.md). Порядок работ описан в [плане реализации](organizer-access-implementation-plan.md).

Тест-план обязателен для backend, миграций, импорта и web. Он содержит входные и выходные критерии задач; фактически выполненные проверки и оставшиеся ограничения фиксируются в статусах соответствующих пакетов, прежде всего в разделе 14.

## 2. Блокирующие инварианты релиза

Релиз нельзя считать готовым, если нарушен хотя бы один пункт:

1. Четыре роли работают одновременно: `owner`, `admin`, `trip_organizer`, `trip_leader`.
2. `trip_leader` ограничен назначенной поездкой и не становится членом клуба.
3. У claimed организатора ровно один активный `owner`; у unclaimed — ни одного.
4. Все object-level проверки выполняются на backend для конкретных `organizerId`, `tripId` и идентификаторов вложенных объектов.
5. Отозванная роль или отозванное назначение перестаёт работать на следующем API-запросе даже при старом JWT.
6. `pending`, `revoked`, публичный `trip_leader` с `can_manage=false` не дают управляющего доступа.
7. Для `management_mode=platform` клубные роли не разрешают mutations до takeover.
8. Импорт не создаёт активные membership, владельцев или управляющие назначения.
9. Claim профиля и takeover поездки являются независимыми операциями.
10. Публичные serializers не раскрывают внутренние user IDs, состав команды, claim evidence, токены и права.
11. Миграция не теряет поездки, источники, публичные ссылки, участников и историческую атрибуцию.
12. Ни одна клубная роль не обходит платформенную модерацию.

## 3. Уровни и инфраструктура проверки

### 3.1. Автоматические уровни

| Уровень | Что проверяется | Инструмент и среда |
| --- | --- | --- |
| Unit | Чистые правила policy, переходы статусов, нормализация handles, правила resolver | Существующий Vitest, изолированные зависимости |
| Service integration | Membership, invitations, claims, leaders, audit, транзакции и блокировки | NestJS services, реальный временный PostgreSQL; внешние API заменены контролируемыми адаптерами |
| API integration | HTTP status, DTO validation, JWT, object-level authorization, serializers | Тестовое NestJS-приложение и реальная тестовая БД |
| Migration | Expand, backfill, switch compatibility, reconciliation, contract | Отдельные копии БД на каждом сценарии; никаких проверок на production |
| Web component | Состояния, capabilities, формы, ошибки и мобильное представление | Vitest и существующий web test setup; недостающие test utilities добавляются в A0 |
| Browser E2E | Критические сквозные сценарии всех ролей | Playwright, Chromium, изолированные web/API/PostgreSQL и Telegram mock; команда `npm run test:e2e` |
| Non-functional | N+1, параллельные операции, время и блокировки миграций | PostgreSQL query logs/EXPLAIN, параллельные API calls, production-like объём |

E2E использует отдельную БД `biketrips_e2e`, production-сборку API, deterministic seed и mock внешних сервисов. CI runner и проверка реальных внешних интеграций остаются отдельными эксплуатационными задачами.

### 3.2. Ручные и полуавтоматические проверки

- Telegram claim в тестовом канале с отдельным тестовым ботом;
- desktop и mobile UI на реальных страницах;
- production-like migration dry run на обезличенной копии;
- визуальная сверка публичных карточек до и после switch;
- восстановление из резервной копии по отдельному runbook.

Внешние сервисы в обычном `npm test` не вызываются. Telegram Bot API тестируется через typed fake для deterministic tests и через отдельный помеченный suite для реальной проверки.

## 4. Тестовые данные

### 4.1. Пользователи

| Обозначение | Назначение |
| --- | --- |
| `U_OWNER` | Активный владелец клуба A |
| `U_ADMIN` | Активный администратор клуба A |
| `U_ORGANIZER` | Активный `trip_organizer` клуба A |
| `U_LEADER` | Пользователь без membership, активный управляющий ведущий поездки T2 |
| `U_PUBLIC_LEADER` | Публичный ведущий с `can_manage=false` |
| `U_PENDING_LEADER` | Получил, но не принял приглашение ведущего |
| `U_REVOKED` | Бывший admin/organizer/leader в разных наборах |
| `U_PLATFORM_ADMIN` | Глобальный `users.role=admin`, без клубного membership |
| `U_OUTSIDER` | Обычный пользователь без отношения к клубу A |
| `U_CLAIMANT` | Претендент на unclaimed profile |
| `U_OWNER_B` | Владелец клуба B для cross-tenant проверок |

Каждый тест создаёт независимый набор данных. Нельзя полагаться на порядок тестов, общего случайного пользователя или изменённые предыдущим тестом права.

### 4.2. Организаторы и поездки

| Объект | Состояние |
| --- | --- |
| Club A | Claimed club, один owner, admin и trip_organizer |
| Club B | Claimed club другого владельца, одноимённый с A в другом городе |
| Person P | Личный профиль с owner membership |
| Unclaimed club | Профиль без owner, с внешним источником |
| Unclaimed person | Профиль с подтверждаемой Telegram identity |
| Archived club | Архивный клуб с историческими поездками |
| T0 | Нативный черновик Club A, создан `U_ORGANIZER` |
| T1 | Нативная опубликованная поездка Club A, создана `U_ADMIN` |
| T2 | Нативная поездка Club A, где `U_LEADER` активный `can_manage=true` |
| T3 | Импортированная поездка Club A, `management_mode=platform` |
| T4 | Импортированная поездка Club A после takeover, `source_sync_mode=compare` |
| T5 | Импортированная поездка с клубом-кандидатом канала по цепочке §13.5, `attribution_status=unknown` |
| T6 | Поездка Club B для проверки подмены идентификаторов |
| T7 | Личная поездка Person P |

Для каждой поездки, где применимо, создаются участник с контактами, waitlist entry, GPX, cover, pending cover и pending revision. Это позволяет проверять не только основной endpoint, но и вложенные ресурсы.

## 5. Матрица доступа

Обозначения:

- **A** — разрешено для всех поездок клуба;
- **O** — разрешено только для поездок, созданных этим `trip_organizer`, или дополнительно назначенных ему с управляющим доступом;
- **L** — разрешено только для назначенной поездки с `active + can_manage=true`;
- **S** — служебный доступ платформенного администратора, не создающий membership;
- **—** — запрещено;
- **M** — mutation разрешена только после соответствующей платформенной модерации по существующим правилам.

### 5.1. Основная матрица ожиданий

| Операция | `owner` | `admin` | `trip_organizer` | `trip_leader` | Platform admin | Outsider |
| --- | --- | --- | --- | --- | --- | --- |
| Просмотр непубличной поездки | A | A | O | L | S | — |
| Создание поездки клуба | Да | Да | Да | — | Только через явный служебный сценарий | — |
| Редактирование поездки | A | A | O | L | S | — |
| Submit/withdraw review | A/M | A/M | O/M | L/M | S | — |
| Отмена/завершение | A | A | O | L | S | — |
| Просмотр участников и необходимых контактов | A | A | O | L | S | — |
| Изменение участника/waitlist | A | A | O | L | S | — |
| Назначение ведущих | A | A | O | — | S | — |
| GPX/cover/pending cover непубличной поездки | A | A | O | L | S | — |
| Pending revision | A | A | O | L | S | — |
| Экспорт контактов участников | A, audit/reauth | A, audit/reauth | — | — | Только служебный сценарий, audit | — |
| Просмотр состава команды | Да | Да | — | — | Через admin API | — |
| Приглашение `trip_organizer` | Да | Да | — | — | Не через обычный club API | — |
| Приглашение/удаление `admin` | Да | — | — | — | Только отдельный dispute flow | — |
| Удаление `trip_organizer` | Да | Да | — | — | Только отдельный dispute flow | — |
| Редактирование профиля клуба | Да | Да | — | — | Только служебный сценарий | — |
| Привязка/подтверждение каналов | Да | — | — | — | Через claim/dispute | — |
| Передача владения | Да, reauth | — | — | — | Только отдельный dispute flow | — |
| Архивация клуба | Да, reauth | — | — | — | Только служебный сценарий | — |
| Полный журнал клуба | Да | Только operational allowlist | — | — | Служебный аудит | — |
| Approve/publish модерации | — | — | — | — | Да | — |

Если `trip_organizer` управляет поездкой только через дополнительное назначение, его клубная роль сохраняет право назначать ведущих в этой доступной поездке. Чистый `trip_leader` такого права не получает. Этот случай выделяется отдельным тестом, чтобы объединение двух ролей не расширило права пользователя без `trip_organizer`.

### 5.2. Генерация pairwise-тестов

Для каждой строки матрицы автоматически создаются:

- минимум один разрешённый случай;
- минимум один запрещённый случай для каждой другой роли;
- доступ к объекту Club B/T6 при валидных правах в Club A;
- повтор после `revoked`;
- повтор со старым JWT;
- прямой API call независимо от наличия кнопки в UI.

Для списков недостаточно проверить `403` на detail endpoint: ответ списка не должен содержать чужие IDs даже в `meta`, aggregates или счётчиках.

## 6. Unit и service integration: access policy

### POL — вычисление прав

| ID | Сценарий | Ожидание |
| --- | --- | --- |
| POL-001 | Owner клуба запрашивает T0/T1/T2 | Полный доступ ко всем поездкам клуба |
| POL-002 | Admin запрашивает чужой по созданию черновик клуба | Доступ есть |
| POL-003 | Organizer открывает созданную им T0 | `canEdit`, `canManageParticipants`, `canManageLeaders=true` |
| POL-004 | Organizer открывает T1, созданную admin | Приватный доступ отсутствует |
| POL-005 | Organizer имеет дополнительное active leader assignment на T1 | Доступ к T1 и назначению ведущих есть |
| POL-006 | Чистый leader открывает T2 | Доступ только к T2; `canManageLeaders=false` |
| POL-007 | Leader пытается открыть T0/T1 и команду клуба | Доступ отсутствует |
| POL-008 | Public leader с `can_manage=false` | Публичная атрибуция есть, приватного доступа нет |
| POL-009 | Pending leader | Ни приватного доступа, ни публичного отображения native invitation |
| POL-010 | Revoked leader | Доступ отсутствует |
| POL-011 | Revoked membership со старым JWT | Следующий запрос отклонён |
| POL-012 | Owner/admin/organizer/leader вызывает mutation T3 в platform mode | Отклонено до takeover |
| POL-013 | Те же роли после takeover T4 | Доступ определяется обычной областью роли |
| POL-014 | Platform admin управляет T3 без membership | Служебный доступ есть, membership не создан |
| POL-015 | Пользователь имеет роль в Club A, но запрашивает T6 Club B | Отклонено |
| POL-016 | Несколько membership в разных клубах | Права не смешиваются |
| POL-017 | Несколько активных leader assignments | Область ограничена перечнем trip IDs |
| POL-018 | Archived club | Создание запрещено; доступ к истории соответствует PRD |
| POL-019 | Person profile | Owner работает; admin/trip_organizer membership отклоняются |
| POL-020 | Клубная роль пытается approve/publish | Модерация не обходится |
| POL-021 | Несуществующий/удалённый organizer или trip | Нет fallback на личный профиль или другой объект |
| POL-022 | `organizerId` отсутствует/имеет неверный формат | Validation error без раскрытия данных |

### POL-DB — ограничения базы

- частичный unique index не допускает двух active owner;
- один пользователь не имеет двух active membership в одном клубе;
- один person не имеет двух active leader assignment на одну поездку;
- два active primary leader невозможны;
- revoked история не мешает новому приглашению;
- person не может быть сохранён с клубной ролью admin/trip_organizer;
- `trip_leaders.person_organizer_id` не может указывать на club;
- native trip после contract требует organizer и creator;
- imported trip после contract требует и import source, и организатора: пустой `organizer_id` не допускается, неподтверждённая атрибуция выражается статусом, а не пустым полем.

Каждое ограничение проверяется прямым SQL/TypeORM save, а не только через DTO.

## 7. API и IDOR-проверки

### 7.1. Общий алгоритм для каждого endpoint

1. Выполнить запрос каждой ролью из матрицы.
2. Подставить валидный ID ресурса другого клуба.
3. Подставить ID поездки в path и несовпадающий `organizerId`/ID вложенного объекта в body.
4. Подставить чужой `membershipId`, `leaderId`, `invitationId`, `claimRequestId`, `sourceId` и `postId`.
5. Повторить без JWT, с невалидным JWT и со старым JWT после отзыва.
6. Проверить отсутствие утечки в status code, теле ответа, заголовках и timing там, где существование объекта должно скрываться.
7. Проверить, что mutation не произошла даже при ошибке после части операции.

### 7.2. Обязательная карта endpoint-проверок

| Область | Endpoints/операции | Специфические атаки и ожидания |
| --- | --- | --- |
| Контексты | `GET /me/organizers` | Нет revoked/archived как доступных для создания; нет чужих клубов и лишних user IDs |
| Клуб | `POST /organizers/clubs` | Один owner, отсутствие verified по умолчанию, audit |
| Профиль | `GET/PATCH /organizers/:id` | Public/private serializers различны; organizer B запрещён; запрещённые поля игнорируются/отклоняются |
| Архивация | `POST /organizers/:id/archive` | Только owner + recent reauth; нет каскадного удаления поездок |
| Поездки клуба | `GET /organizers/:id/trips` | Owner/admin все; organizer только O; leader и outsider не получают клубный список |
| Аудит | `GET /organizers/:id/audit` | Admin видит только allowlist; нет evidence, токенов и персональных данных |
| Команда | `GET /organizers/:id/members` | Чужой club ID и leader без membership запрещены |
| Приглашения | `POST /organizers/:id/invitations` | Admin не создаёт admin/owner; organizer не создаёт club invitation |
| Revoke membership | `POST .../members/:membershipId/revoke` | Membership другого клуба запрещён; admin не удаляет admin/owner; последний owner защищён |
| Ownership | `POST .../ownership-transfers` | Только owner, reauth, невозможность подмены получателя |
| Accept invite | `POST /invitations/accept` | Чужой invitee, replay, expiry, revoked, race; нет дублирования membership/leader |
| Revoke invite | `POST /invitations/:id/revoke` | Нельзя отозвать приглашение другого клуба или с более высокой ролью |
| Invite preview | `GET /invitations/:token` | Минимум данных; raw token не попадает в БД/логи; невалидный token не раскрывает профиль |
| Leaders | `GET/POST/PATCH /trips/:id/leaders...` | Leader не назначает других; club B, чужой leaderId и club вместо person запрещены |
| Leading list | `GET /me/leading` | Только собственные назначения; revoked исключены из управляющих |
| Создание поездки | `POST /trips`, multipart route variant | Выбранный club не заменяется `getOrCreateOrganizer`; несанкционированный organizerId запрещён |
| Trip detail/update | `getVisibleBySlugOrId`, `applyUpdate` | IDOR по slug/ID; pending и platform mode; organizerId нельзя сменить обычным PATCH |
| Trip status | `transition`, submit, withdraw | Нет moderation bypass; actor и club сохраняются |
| Takeover | `POST /trips/:id/take-over` | Только owner/admin соответствующего клуба; повтор идемпотентен/безопасен; регистрация не переключается |
| Source sync | `POST /trips/:id/source-sync/review` | Нельзя применить revision другой поездки; ручные поля не затираются |
| Participants | `listParticipants`, `updateParticipant` | Чужой trip/participant ID; ограничение контактов; revoked leader теряет доступ |
| Waitlist | Все существующие owner-like operations | Те же права, что participants; нет побочного доступа через другой service |
| Route file | Создание, скачивание GPX | Непубличный файл нельзя получить по прямому URL/ID без policy |
| Cover | Cover, pending cover, загрузка | Pending cover другой поездки и старая revision не дают обход |
| Pending revision | Просмотр/создание/применение | Owner-like чтение через policy; approve/publish только platform admin |
| Feed/serializers | `listFeed`, `listMine`, `TripsController.get` | Нет N+1 и утечки `organizer.userId`; `canManage` не вычисляется по legacy полю |
| Claim | Все `/claim-requests`, Telegram verify, access request | Нельзя захватить claimed club, подменить user/chat ID, передать чужой request |
| Admin claims | Очередь, approve/reject, merge | Только global admin; нельзя одобрить уже изменённый request без конфликта; audit обязателен |
| Import attribution | Admin source/post endpoints | Нельзя подменить source/post; решение не создаёт membership |
| Reauth | `POST /auth/reauthenticate` | Purpose, subject, expiry; обычный access token не заменяет recent reauth |

Если в реализации появляется новый endpoint с club/trip ID, добавление строки в эту карту и параметризованного authorization test является обязательной частью Definition of Done.

## 8. Приглашения и удаление доступа

### INV — клубные приглашения

| ID | Сценарий | Ожидание |
| --- | --- | --- |
| INV-001 | Owner приглашает admin | Pending invitation, роли ещё нет |
| INV-002 | Owner приглашает organizer | После принятия active `trip_organizer` |
| INV-003 | Admin приглашает organizer | Разрешено |
| INV-004 | Admin приглашает admin/owner | `403` |
| INV-005 | Organizer/leader/outsider приглашает в клуб | `403` |
| INV-006 | Приглашение существующего пользователя | Только этот пользователь принимает |
| INV-007 | Приглашение по email | Нормализация case/whitespace; входящий пользователь должен соответствовать email |
| INV-008 | Приглашение по Telegram | Нужна подтверждённая identity, один username не доказывает владение |
| INV-009 | Другой invitee пытается принять | Отказ, invitation остаётся pending |
| INV-010 | Истёкший токен | `410`, membership нет |
| INV-011 | Отозванный токен | `410`, membership нет |
| INV-012 | Повторное принятие | Нет дубля; результат соответствует API contract |
| INV-013 | Два параллельных accept одного токена | Только одна транзакция изменяет состояние |
| INV-014 | Повторное приглашение при active membership | `409` либо идемпотентный результат без дубля |
| INV-015 | Отзыв после принятия | Не удаляет membership автоматически; требуется revoke membership |
| INV-016 | Истечение по scheduler и при чтении | Одинаковый доменный результат |
| INV-017 | Уведомление не доставлено | Права не откатываются; ошибка обрабатывается retry-механизмом |
| INV-018 | Токен в хранилище и логах | В БД только hash; raw token отсутствует в audit/log metadata |

### REV — отзыв

- удаление admin/organizer немедленно закрывает клубные endpoints;
- созданные organizer поездки остаются у клуба;
- organizer теряет созданные им поездки после revoke membership, если нет отдельного active leader assignment;
- отдельные leader assignments не исчезают неявно;
- полное удаление с `revokeFutureLeaderships=true` отзывает только будущие/разрешённые назначения и сохраняет историю;
- admin не может удалить admin или owner;
- последний owner не может быть revoked;
- уже открытая страница после `403` обновляет контексты и скрывает недоступные действия;
- кэшированный ответ участников не остаётся доступным после revoke;
- audit содержит actor, target, organizer и время, но не лишние персональные данные.

## 9. Передача владения

| ID | Сценарий | Ожидание |
| --- | --- | --- |
| OWN-001 | Успешная передача | Ровно один новый active owner в одной транзакции |
| OWN-002 | Без recent reauth | Отказ |
| OWN-003 | Reauth другого пользователя/истёк/неверный purpose | Отказ |
| OWN-004 | Новый владелец не принял | Старый owner остаётся |
| OWN-005 | Прежний owner выбрал admin/organizer/no access | Только выбранная остаточная роль |
| OWN-006 | Ошибка после revoke старого owner | Rollback, клуб не остаётся без owner |
| OWN-007 | Две параллельные передачи разным людям | Только одна успешна; второй конфликт; один owner |
| OWN-008 | Повторное принятие transfer invitation | Нет второго владельца и повторной смены роли |
| OWN-009 | Admin/organizer/leader инициирует передачу | Отказ |
| OWN-010 | Transfer на пользователя с active membership | Старая роль корректно заменяется без duplicate active membership |
| OWN-011 | Уведомления/audit | Обе стороны уведомлены после commit; событие содержит обе стороны безопасно |

Для OWN-007 использовать реальный PostgreSQL и параллельные независимые transactions, а не последовательные вызовы с mocked repository.

## 10. Telegram claim и ручные заявки

### 10.1. Claim частного организатора

- подтверждённый Telegram user ID однозначно соответствует одному unclaimed person — создаётся owner;
- совпадение только по display name/email/contact не даёт автоматический claim;
- несколько одинаковых кандидатов — manual review;
- username уже привязан к другому подтверждённому профилю — конфликт;
- профиль уже claimed — автоматический захват запрещён;
- два параллельных claim одного person — только один owner;
- owner membership, identity, approved claim и audit создаются атомарно;
- ошибка на любом шаге не оставляет частично подтверждённый профиль.

### 10.2. Claim клуба через Telegram

| ID | Ответ/состояние Telegram | Ожидание |
| --- | --- | --- |
| TG-001 | Заявитель `creator`, бот admin, channel ID совпадает | Успешный claim и verified identity |
| TG-002 | Заявитель `administrator` | Успешный claim |
| TG-003 | Заявитель `member`, `left` или `kicked` | Отказ |
| TG-004 | Канал существует, но chat ID не соответствует заявке | Отказ |
| TG-005 | Бот не admin чата | Безопасная ошибка с инструкцией; claim не подтверждён |
| TG-006 | Клиент подменил `telegramUserId` или status | Backend игнорирует клиентские доказательства |
| TG-007 | Club уже claimed | Только access request; owner не меняется |
| TG-008 | Telegram timeout/5xx/invalid response | Rollback, pending/retryable состояние без verified badge |
| TG-009 | Два параллельных успешных verify | Один owner, второй получает `409` |
| TG-010 | Username канала изменён, stable chat ID прежний | Identity обновляется по chat ID; alias history сохраняется |
| TG-011 | Username перешёл другому каналу | Нет автоматического переноса владения |
| TG-012 | Повторная проверка не подтверждает связь | `needs_reverification` по правилу; поездки и история не удаляются |
| TG-013 | Bot token/Telegram full response | Отсутствуют в client response, audit и обычных логах |
| TG-014 | Supergroup вместо channel | Допускается только при явной поддержке источника |

### 10.3. Ручные споры

- только platform admin видит полную очередь;
- approve требует безопасного комментария и актуального состояния;
- reject сохраняет причину и не создаёт membership;
- заявитель не может одобрить собственную заявку через обычный API;
- одобрение claimed club без отдельного dispute flow отклоняется;
- merge дублей транзакционно переносит trips, identities, sources и aliases без потери истории;
- все служебные вмешательства журналируются.

## 11. Импорт: golden dataset

### 11.1. Формат фикстур

Каждый case хранит:

- исходный текст и минимальный source context;
- ожидаемый `sourceUsage`;
- организации, людей и контакты с ролями;
- ожидаемые `organizerId`, leader person IDs либо `needs_review/unknown`;
- запрещённые связи;
- evidence/citation, по которой модератор может проверить решение;
- `algorithmVersion` при сохранении результата.

LLM extraction и deterministic resolver тестируются раздельно. Для resolver используются заранее записанные structured extractions; golden tests не должны зависеть от недетерминированного ответа модели. Prompt/schema проверяются отдельными contract tests и небольшим ручным evaluation set.

### 11.2. Обязательные cases

| ID | Объявление/контекст | Ожидание |
| --- | --- | --- |
| IMP-001 | «Клуб X, ведёт Анна» | Club X — organizer; Анна — person leader; обе связи сохранены |
| IMP-002 | Несколько ведущих | Все сохранены; primary только при явном признаке |
| IMP-003 | Только «Вопросы @ivan» | Атрибуция `unknown`; организатор — клуб-кандидат канала по §13.5; Ivan contact; membership нет |
| IMP-004 | Только «Запись @bot» | Атрибуция `unknown`; организатор — по §13.5, не bot; bot registration contact |
| IMP-005 | «Ведёт Анна, запись @bot» | Анна leader и person organizer по цепочке §13.5, шаг 4; bot не organizer |
| IMP-006 | Репост клуба X агрегатором | Источник агрегатор; X organizer только при явной атрибуции |
| IMP-007 | Агрегатор пишет «мы едем» | Нет наследования организатора от источника |
| IMP-008 | Verified `own_club`, собственный анонс | Разрешено проверенное default rule |
| IMP-009 | `own_club`, но post явно называет другой клуб | Default не перекрывает явное противоречие; review |
| IMP-010 | Два одноимённых клуба в разных городах | Город/identity различает; неоднозначность идёт в review |
| IMP-011 | Точный verified Telegram chat ID | Однозначное совпадение клуба |
| IMP-012 | Неподтверждённый/сменившийся username | Кандидат или review, не автоматический захват |
| IMP-013 | Channel candidate | Канал остаётся источником; club создаётся только при допустимой явной атрибуции |
| IMP-014 | Несколько клубов | Основной не выбирается нечётко; остальные candidates |
| IMP-015 | Partner/mentioned клуб | Не становится основным organizer автоматически |
| IMP-016 | Контакт совпадает с существующим пользователем | Никакого membership/claim без отдельного claim |
| IMP-017 | Импортированный person leader | `active + public + can_manage=false` до регистрации/claim |
| IMP-018 | Повторный импорт того же post | Нет дублей поездки, person, leaders или identities |
| IMP-019 | Изменение поста до takeover | Сохраняется текущее automatic behavior |
| IMP-020 | Изменение поста после takeover | Compare/locked; ручные поля не перезаписываются |
| IMP-021 | Отмена в источнике после takeover | Предупреждение/задача, нет молчаливой клубной отмены без правила |
| IMP-022 | Организатор в посте не назван | Поездка сохраняется с source и заполненным организатором по цепочке §13.5; статус атрибуции `unknown` |
| IMP-025 | Названы только ведущие | Организатор — первый ведущий (primary при явном признаке), остальные ведущие сохранены |
| IMP-026 | Ничего не названо, источник без правила | Организатор — unclaimed club-кандидат канала; профиль один на источник и переиспользуется |
| IMP-027 | Takeover при неподтверждённой атрибуции | Отказ до подтверждения, несмотря на заполненного организатора |
| IMP-029 | Ручная правка действующих лиц в модерации | Организатор, ведущие и ссылка записи меняются; профиль создаётся при необходимости; атрибуция `resolved`; поездка в `compare`, последующая правка поста не перезаписывает ручное; назначение вне разбора поста не теряется |
| IMP-023 | Старая saved extraction | Adapter сохраняет чтение на переходный релиз |
| IMP-024 | Ошибка resolver после extraction | Поездка/post не теряются; attribution можно повторить |

### 11.3. Инварианты после каждого import case

- `organizer_memberships` не изменился;
- активный owner не появился;
- `can_manage=true` у импортированного person не появился;
- источник и `source_url` сохранены;
- contact/registration не превратились в organizer без отдельной evidence;
- `organizer_id` заполнен у каждой импортированной поездки, при этом fallback-профиль остался unclaimed и без memberships;
- публичный serializer показывает профиль, выбранный цепочкой, с признаком неподтверждённой атрибуции и не выдаёт источник анонса за организатора;
- resolution содержит reasons, candidates и algorithm version;
- manual review сохраняет reviewer и время.

## 12. Миграции и production-like dry run

### 12.1. Обязательные исходные наборы

Создать БД со старой схемой и данными:

- claimed/unclaimed person, club и channel;
- placeholder users без зависимостей и с неожиданными зависимостями;
- native trips с реальным создателем;
- imported trips с person/club/channel/null imported organizer;
- imported post с источником, без источника и с несколькими возможными связями;
- повторяющиеся usernames разными регистрами;
- одноимённые клубы в разных городах;
- participants, waitlist, files, revisions, notifications и существующие уникальные source URLs;
- поездки с сохранённым extraction, содержащим ведущих, и без него.

### 12.2. MIG-проверки

| ID | Этап | Проверка |
| --- | --- | --- |
| MIG-001 | Preflight | Отчёт фиксирует counts и все неоднозначности без изменения БД |
| MIG-002 | Expand | Старые reads/writes продолжают работать; старые поля не удалены |
| MIG-003 | Membership backfill | Каждый реальный claimed owner перенесён один раз; unclaimed не получил owner |
| MIG-004 | Native backfill | `created_by`, organizer и management mode заполнены корректно |
| MIG-005 | Imported backfill | Source восстановлен через `imported_posts.trip_id → source_id`, не угадыванием URL |
| MIG-006 | Person import | Person становится public organizer и non-managing leader |
| MIG-007 | Club import | Club organizer сохранён; ведущие восстановлены только из реальных данных |
| MIG-008 | Channel/null import | Клуб-кандидат канала создаётся один на источник, unclaimed и без членств; подтверждённая атрибуция и takeover не перезаписаны; статус остаётся review/unknown |
| MIG-018 | Пустой организатор | Цепочка: ведущий → правило источника → кандидат канала; поездка без единого источника остаётся пустой; down снимает только свои кандидаты |
| MIG-019 | Организатор — legacy-канал | Поездка уходит на цепочку, клубные поездки не тронуты, кандидат назван по названию канала, сам профиль канала сохраняется как источник |
| MIG-009 | Повторный backfill | Идемпотентность либо безопасная остановка без дублей |
| MIG-010 | Reconciliation | Counts и checksums/выборочные записи совпадают по заранее заданным правилам |
| MIG-011 | Switch | API и web читают новые связи; compatibility field сохраняет старые клиенты |
| MIG-012 | Public regression | Slug, source URL, organizer, leaders, participants и файлы доступны как прежде |
| MIG-013 | Rollback до contract | Код можно вернуть на legacy read path без destructive rollback |
| MIG-014 | Contract | Выполняется только после отдельного разрешения и нулевых нерешённых расхождений |
| MIG-015 | Final constraints | Невалидные native/imported строки отклоняются |
| MIG-016 | Locks/time | На production-like объёме измерены длительность, блокировки, размер индексов и свободное место |
| MIG-017 | Backup restore | Резервная копия реально восстанавливается в отдельной среде |
| MIG-018 | Unexpected dependencies | Contract останавливается, если placeholder user используется вне organizer ownership |

### 12.3. Reconciliation report

До switch и после него сравнить:

- общее количество organizers/trips/imported posts/import sources;
- количество поездок по source, organizer и attribution status;
- native trips без creator — должно быть ноль перед финальным constraint;
- imported trips без source — ноль либо явно зарегистрированный блокер;
- claimed profiles без owner и unclaimed с owner — ноль;
- дубли active owner/membership/leader — ноль;
- исходные `source_url` и public IDs — без изменений;
- выборка карточек «person», «club + leader», «unknown» — визуально и по JSON;
- каждое расхождение имеет список IDs, причину и решение; одних aggregate counts недостаточно.

Фактические объёмы production и длительность миграций заранее не известны. Они должны быть получены в A0/A5/A10, а не приняты на основании оценки.

## 13. Audit, уведомления и наблюдаемость

### AUD

- каждое событие из технической спецификации создаётся с правильным actor/organizer/trip/target;
- доменная mutation и audit находятся в одной transaction;
- rollback удаляет обе записи;
- platform admin не становится membership после служебного действия;
- owner видит полный журнал, admin — только operational allowlist;
- organizer/leader не получают журнал клуба;
- metadata не содержит invitation tokens, reauth tokens, bot token, полные контакты и содержимое файлов;
- request ID позволяет связать лог и audit без раскрытия секретов.

### NOT

- обязательные события ставятся после commit;
- ошибка email/Telegram delivery не откатывает права;
- retry не дублирует доменную операцию;
- тексты содержат фактического исполнителя и клубный контекст;
- revoke/ownership/claim уведомления отправляются правильным сторонам;
- публичная историческая атрибуция не исчезает после отзыва доступа.

### OBS

Проверить structured logs и metrics на успех, отказ policy, конфликт owner, duplicate invitation, ошибку Telegram, attribution status и backfill discrepancy. В логах не должно быть raw tokens и лишних персональных данных.

**Фактический статус A9 на 2026-11-29:** реализованы атомарный audit с безопасной allowlist-metadata и request ID, post-commit durable notifications для ролей/claims/лидеров/import review, а также транзакционный merge дублей с reauth, переносом связей, отзывом pending invitations и аудитом обеих сторон. При подтверждении cancellation после takeover участники получают стандартное уведомление об отмене после commit.

Пройдены 70 файлов и 423 автоматических теста, включая PostgreSQL integration для транзакций, параллельных операций, журнала, merge, дедупликации и retry уведомлений. Отдельно подтверждено, что ошибка enqueue не откатывает принятие приглашения и membership. Полный Playwright regression — 16 tests; `lint`, `typecheck`, production build API/bot/web и migration apply/revert — успешны. Проверка выполнена на uncommitted локальных изменениях `main`; production не изменялся.

Ограничения: реальные Telegram/email delivery, внешние metrics/alerts backend и production-like нагрузочная наблюдаемость не проверялись. Экспорт контактов участников в объём A9 не входил.

## 14. Web и E2E-сценарии

**Фактический статус A8 на 2026-11-29:** настроен изолированный Playwright-стек с отдельными PostgreSQL БД, production-сборкой API и deterministic Telegram mock. Пройдены все E2E-001…012 и 4 browser smoke — 16 tests. Проверены реальные UI-переходы и API-эффекты для личной/клубной поездки, приглашений, четырёх ролей, ownership transfer, claim, takeover/source review, публичной атрибуции и немедленного отзыва доступа со старым JWT.

Responsive-проверки выполнены на 360, 390, 430, 768 и 1440 px; горизонтального overflow нет. Сохранены и визуально проверены 8 успешных screenshots в `docs/assets/organizer-access/`: команда клуба desktop/mobile, tablet-редактор, `/leading`, claim, takeover, публичная поездка и empty state после revoke. Физические мобильные устройства и полная ручная accessibility-приёмка не выполнялись. Telegram проверен через mock, а не реальный Bot API; email reauth delivery и реальные уведомления также не проверялись.

### 14.1. Сквозные сценарии

| ID | Сценарий | Критичные проверки |
| --- | --- | --- |
| E2E-001 | Пользователь создаёт личную поездку | Без клуба; person + owner; созданная поездка в личном контексте |
| E2E-002 | Пользователь создаёт клуб | Становится единственным owner; verified отсутствует |
| E2E-003 | Owner приглашает admin и organizer | Два личных аккаунта принимают приглашения; права соответствуют ролям |
| E2E-004 | Admin управляет чужой поездкой клуба | Видит все поездки, но не управляет admins/channels/ownership |
| E2E-005 | Organizer создаёт поездку клуба | Выбранный клуб сохраняется; поездка не уходит в person |
| E2E-006 | Organizer назначает ведущего | Pending не даёт доступа; после accept только назначенная поездка |
| E2E-007 | Leader управляет участниками T2 | Контакты только T2; остальные поездки и клуб недоступны |
| E2E-008 | Owner передаёт владение | Reauth, accept, один owner, корректная остаточная роль |
| E2E-009 | Представитель делает claim unclaimed club | Telegram verification, owner, verified channel |
| E2E-010 | Owner выполняет takeover imported trip | Источник и внешняя регистрация сохраняются |
| E2E-011 | Moderator разрешает клуб + ведущего | Обе атрибуции видны публично; membership не создан |
| E2E-012 | Owner отзывает роль при открытой странице | Следующий mutation `403`; контексты обновляются; действие не повторяется |

### 14.2. UI-состояния

Для `/profile`, клубного dashboard, team, settings, audit, `/leading`, invitation, claim и trip wizard проверить:

- loading, empty, error, forbidden и archived;
- expired/revoked/accepted invitation;
- конфликт владельца и уже claimed club;
- неоднозначный username и ручную проверку;
- отсутствие доступных клубов и единственный контекст;
- смену контекста без сброса остальных полей формы;
- `viewerCapabilities` скрывает недоступные действия, но backend остаётся источником авторизации;
- деструктивные подтверждения содержат название и последствия;
- объяснение четырёх ролей видно до приглашения;
- team/audit/таблицы участников превращаются в читаемые mobile cards;
- нет горизонтального overflow, перекрытий и недоступных действий клавиатурой;
- видимый focus, labels, понятные ошибки и достаточный контраст;
- публичная карточка показывает organizer/leaders/contact без внутренних IDs.

Минимальные viewport-наборы: узкий mobile, широкий mobile, tablet и desktop. В A8 автоматически проверены 360×800, 390×844, 430×932, 768×1024 и 1440×1000 в `e2e/organizer-roles.e2e.ts`. Остаётся обязательной ручная проверка хотя бы одного сценария на физическом мобильном устройстве; эмуляция viewport её не заменяет.

## 15. Производительность и параллельность

### PERF

- `/me/organizers` получает контексты без запроса на каждую membership;
- клубные списки используют ограничение по organizer IDs и joins, без N+1;
- `/me/leading` ограничен индексированными активными назначениями;
- public feed не загружает memberships или participant contacts на каждую карточку;
- `viewerCapabilities` не добавляет отдельные одинаковые запросы в каждом serializer;
- query count сравнивается при 1, 10 и 50 карточках: рост числа карточек не должен линейно добавлять одинаковые auth queries;
- индексы active owner, active user membership и active managing leader реально используются; при необходимости выполняется `EXPLAIN` на production-like объёме;
- invitation accept, claim, ownership transfer и revoke тестируются параллельными запросами;
- importer сохраняет advisory lock и защиту от дублей.

Численные performance budgets устанавливаются после baseline в A0. До baseline нельзя выдумывать допустимое время миграции или p95 API.

## 16. Регрессия существующего продукта

Обязательно проверить, что изменения не ломают:

- вход через Telegram/email и существующий JWT;
- создание личной поездки и `TripCreatorGuard`;
- черновики, pending revisions, submit/withdraw, publish/moderation;
- публичную ленту, фильтры, slug и карточку поездки;
- запись, отмену участия, contacts и waitlist;
- GPX, cover и pending cover;
- Telegram import scheduler, уникальность source URL и admin moderation;
- bot/email notifications;
- существующие platform admin endpoints;
- прежние public API clients на compatibility этапе.

После замены авторизации глобальный поиск не должен находить рабочих проверок через `trip.organizer.userId` или `organizer.userId`. Совпадения допустимы только в миграциях, тестовых fixtures legacy схемы и явно помеченном compatibility коде без authorization-решений.

## 17. Финальные команды и доказательства

Из корня репозитория:

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

Дополнительно для реализации:

```bash
npm run test:coverage
npm run migration:run -w @biketrips/api
```

`migration:run` выполняется только против явно выбранной локальной/test БД. Перед запуском проверяется environment; production credentials не используются для обычных тестов. В финальный checklist включены `npm run test:migration:organizer-access` и `npm run test:e2e`; обе команды используют только изолированные локальные БД и не обращаются к production.

Для каждого deployable increment сохранить:

- commit SHA или явно указать, что проверка выполнена на uncommitted local changes;
- окружение и версию схемы;
- вывод четырёх обязательных команд;
- список пройденных POL/API/INV/OWN/TG/IMP/MIG/E2E suites;
- migration reconciliation report;
- список известных ограничений и открытых дефектов;
- screenshots для desktop/mobile UI;
- подтверждение, что production не менялся без отдельного запроса пользователя.

## 18. Критерии входа и выхода

### Вход в полный regression

- PRD, technical spec и API contracts не имеют нерешённых противоречий;
- тестовая БД и deterministic fixtures воспроизводимо создаются;
- все задачи соответствующего increment завершены;
- external fakes покрывают Telegram ошибки и параллельные ответы;
- production-like копия обезличена и доступна для migration dry run;
- выбран browser E2E runner.

### Выход из релиза переключения новой модели

- все блокирующие инварианты раздела 2 подтверждены;
- нет открытых critical/high security или data-loss дефектов;
- все authorization и migration tests пройдены;
- нулевые нерешённые migration discrepancies;
- UI critical paths пройдены на desktop и mobile;
- performance/N+1 проверки не показывают недопустимой регрессии относительно baseline;
- `lint`, `typecheck`, `test`, `build` успешны;
- rollback и backup restore проверены;
- локальное пользовательское тестирование выполнено.

### Отдельный выход для contract-миграции

Contract не входит автоматически в первый switch release. Он требует отдельного подтверждения после стабильного наблюдения, повторной сверки и доказательства, что legacy reads и FK больше не нужны. Наличие зелёных unit tests само по себе не является разрешением на удаление старых полей.

## 19. Трассируемость к задачам

| Пакет реализации | Минимальные suites для завершения |
| --- | --- |
| A0 | Baseline commands, test DB, выбранный E2E approach, preflight report |
| A1 | POL-DB, MIG-002, schema/entity tests |
| A2 | POL, API/IDOR trips, participants, files, serializers, regression |
| A3 | INV, REV, OWN, club/team API |
| A4 | Leaders, create context, corresponding POL/API/E2E component tests |
| A5 | MIG-001…013, reconciliation, rollback до contract |
| A6 | IMP, import API, source sync, repeat import |
| A7 | Person claim, TG, manual disputes, race tests |
| A8 | UI states, E2E-001…012, mobile/desktop |
| A9 | AUD, NOT, OBS, ownership/security regression |
| A10 | Полный regression, MIG-016…018, N+1, финальные команды; contract только отдельно |
