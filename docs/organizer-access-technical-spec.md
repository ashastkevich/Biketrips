# Техническая спецификация: организаторы, клубы и четыре роли

## 1. Назначение

Документ описывает реализацию `docs/organizer-access-prd.md` в существующем TypeScript-монорепозитории: NestJS, TypeORM, PostgreSQL, Next.js, общий пакет `@biketrips/domain`, Telegram-бот и текущий импорт анонсов.

Основные ограничения исходного кода, которые необходимо устранить:

- `organizers.user_id` обязателен и используется как единственный механизм владения;
- `organizers.kind` включает `channel`;
- `trips.organizer_id` у импортированной поездки указывает на канал, а публичный организатор вынесен в `imported_organizer_id`;
- `TripsService.create()` игнорирует переданный `dto.organizerId` и подставляет личный профиль актора;
- проверки `trip.organizer.userId` распределены по trips, participants, route files, cover images, pending revisions и serializers;
- `ImportSourceEntity.organizerId` связывает источник с профилем канала;
- импорт выбирает клуб вместо ведущего и может превращать контакт записи в организатора.

## 2. Архитектурное решение

### 2.1. Основные компоненты

| Компонент | Ответственность |
| --- | --- |
| `OrganizerAccessService` | Единая object-level authorization для клубов и поездок |
| `OrganizersService` | Публичные профили, создание клуба, настройки и контексты пользователя |
| `OrganizerMembershipsService` | Членства, приглашения, удаление ролей и передача владения |
| `OrganizerClaimsService` | Claim person/club, заявки, споры и повторная проверка |
| `ExternalIdentitiesService` | Внешние ID, алиасы и дедупликация |
| `TripLeadersService` | Назначения ведущих, принятие и отзыв доступа |
| `TripImportsService` | Извлечение и сохранение независимых кандидатов атрибуции |
| `ImportedOrganizerResolver` | Детерминированное разрешение кандидатов в существующие профили |
| `AuditService` | Журналирование чувствительных действий в той же транзакции |
| `TelegramClubVerificationService` | Проверка канала и пользователя через Telegram Bot API |
| Web organizer contexts | Переключение личного/клубного контекста и интерфейсы ролей |

### 2.2. Почему централизованная policy обязательна

Нельзя последовательно заменять `trip.organizer.userId` локальными условиями в каждом controller. Это почти гарантированно создаст разные права для редактирования поездки, просмотра участников и скачивания файлов. Все операции должны получать единый `TripAccess` либо вызывать конкретный `assert...` метод одного сервиса.

Контроллеры продолжают проверять JWT и глобальную роль платформенного администратора там, где это необходимо, но клубные права проверяются в service layer. Скрытие кнопок и guards сами по себе не являются достаточной авторизацией.

## 3. Общие доменные типы

В `packages/domain/src/index.ts` добавить:

```ts
export const organizerKinds = ["person", "club"] as const;
export type OrganizerKind = (typeof organizerKinds)[number];

export const organizerMembershipRoles = ["owner", "admin", "trip_organizer"] as const;
export type OrganizerMembershipRole = (typeof organizerMembershipRoles)[number];

export const tripLeaderRole = "trip_leader" as const;
export type OrganizerAccessRole = OrganizerMembershipRole | typeof tripLeaderRole;

export const membershipStatuses = ["active", "revoked"] as const;
export const invitationKinds = ["club_membership", "trip_leader", "ownership_transfer"] as const;
export const invitationStatuses = ["pending", "accepted", "revoked", "expired"] as const;
export const claimStatuses = ["pending", "approved", "rejected", "cancelled"] as const;
export const attributionStatuses = ["resolved", "needs_review", "unknown"] as const;
export const tripManagementModes = ["platform", "organizer"] as const;
export const sourceSyncModes = ["automatic", "compare", "locked"] as const;
```

`users.role = user | admin` остаётся глобальной ролью. Не добавлять клубные роли в `UserRole` и не помещать их в JWT как источник авторизации.

### 3.1. Публичные и управляющие DTO

`TripOrganizer` больше не должен требовать публичный `userId`. Минимальный публичный контракт:

```ts
interface TripOrganizer {
  id: string;
  kind: "person" | "club";
  displayName: string;
  avatarUrl: string | null;
  isVerified: boolean;
  contactUrl: string | null;
}

interface TripLeaderView {
  id: string;
  personOrganizer: TripOrganizer;
  isPrimary: boolean;
  canManage?: boolean; // только в управляющем ответе, не в публичном
}

interface TripDetail {
  organizer: TripOrganizer | null;
  leaders: TripLeaderView[];
  importSource: { kind: string; handle: string | null; url: string | null } | null;
  // Остальные существующие поля сохраняются.
}
```

`importedOrganizer` удаляется после перевода web и admin serializers. До завершения миграции допустим временный compatibility field, но новый UI использует только `organizer` и `leaders`.

Для управляющих ответов добавить `viewerCapabilities`, например:

```ts
interface ViewerCapabilities {
  canEditTrip: boolean;
  canManageParticipants: boolean;
  canManageLeaders: boolean;
  canManageTeam: boolean;
  canManageClub: boolean;
  canExportParticipants: boolean;
}
```

Capabilities вычисляются backend и упрощают UI, но повторная проверка на каждом mutation обязательна.

## 4. Схема PostgreSQL

Проект использует текстовые enum-значения и миграции TypeORM; сохранить этот подход. Ниже целевая логическая схема. Фактические имена TypeORM relations должны соответствовать существующему стилю.

### 4.1. `organizers`

Целевые поля:

| Поле | Тип | Правило |
| --- | --- | --- |
| `id` | uuid PK | Без изменений |
| `kind` | text | `person` или `club` после contract-миграции |
| `display_name` | text | Обязательно |
| `bio` | text null | Существующее ограничение длины |
| `contact_url` | text null | Публичная ссылка |
| `avatar_url` | text null | Логотип клуба или avatar person |
| `city_id` | uuid FK null | Основной город клуба; для person можно заполнять из пользователя |
| `is_verified` | boolean | Verified badge, не claimed |
| `verified_at` | timestamptz null | Время первой/последней успешной проверки |
| `claimed_at` | timestamptz null | Время появления первого owner |
| `archived_at` | timestamptz null | Архивные профили не принимают новые поездки |
| `created_at`, `updated_at` | timestamptz | Без изменений |

`user_id`, `telegram_username` и `is_claimed` сохраняются только на переходный период. Claimed вычисляется по активному owner membership; `claimed_at` является исторической отметкой, а не самостоятельным источником права.

### 4.2. `organizer_memberships`

| Поле | Тип | Правило |
| --- | --- | --- |
| `id` | uuid PK | |
| `organizer_id` | uuid FK | `ON DELETE CASCADE` только для технической очистки; рабочее удаление клуба — архивация |
| `user_id` | uuid FK | Пользователь |
| `role` | text | `owner`, `admin`, `trip_organizer` |
| `status` | text | `active`, `revoked` |
| `created_by_user_id` | uuid FK null | Кто выдал доступ; для первичного claim может быть сам пользователь |
| `created_at` | timestamptz | |
| `revoked_at` | timestamptz null | |
| `revoked_by_user_id` | uuid FK null | |

Индексы и ограничения:

```sql
CREATE UNIQUE INDEX organizer_memberships_one_active_owner
  ON organizer_memberships (organizer_id)
  WHERE role = 'owner' AND status = 'active';

CREATE UNIQUE INDEX organizer_memberships_one_active_user
  ON organizer_memberships (organizer_id, user_id)
  WHERE status = 'active';

CREATE INDEX organizer_memberships_user_active
  ON organizer_memberships (user_id, organizer_id)
  WHERE status = 'active';
```

Дополнительные правила приложения:

- person допускает только одну active owner membership;
- club допускает owner, admin и trip_organizer;
- последний active owner не может быть revoked;
- membership изменяется в транзакции с audit event.

### 4.3. `organizer_invitations`

Единая таблица для клубных, событийных приглашений и передачи владения:

| Поле | Назначение |
| --- | --- |
| `id` | UUID |
| `kind` | `club_membership`, `trip_leader`, `ownership_transfer` |
| `organizer_id` | Клуб |
| `trip_id` | Обязателен для `trip_leader`, иначе null |
| `role` | `admin`, `trip_organizer`, `trip_leader`, `owner` |
| `invitee_user_id` | Известный пользователь, nullable |
| `invitee_email` | Нормализованный email, nullable |
| `invitee_telegram_username` | Нормализованный username, nullable |
| `token_hash` | Уникальный хеш случайного токена |
| `is_primary` | Для ведущего |
| `is_public` | Публичная атрибуция ведущего |
| `can_manage` | Управляющий доступ ведущего |
| `invited_by_user_id` | Инициатор |
| `status` | `pending`, `accepted`, `revoked`, `expired` |
| `expires_at` | Обычно 7 дней |
| `accepted_at`, `accepted_by_user_id` | Принятие |
| `revoked_at`, `revoked_by_user_id` | Отзыв |
| `created_at` | Время создания |

Правила:

- токен — не менее 32 случайных байт, base64url; в базе только cryptographic hash;
- принятие выполняется в транзакции с блокировкой приглашения `FOR UPDATE`;
- invitee должен соответствовать привязанному user/email/Telegram;
- `ownership_transfer` доступен только owner и требует recent reauthentication;
- `admin` может создавать только `trip_organizer` club invitation;
- `trip_organizer` может создавать только `trip_leader` invitation для доступной поездки.

### 4.4. `trip_leaders`

| Поле | Тип | Правило |
| --- | --- | --- |
| `id` | uuid PK | |
| `trip_id` | uuid FK | Поездка |
| `person_organizer_id` | uuid FK | Профиль `person`; backend проверяет kind |
| `status` | text | `pending`, `active`, `revoked` |
| `is_primary` | boolean | Не более одного active primary на поездку |
| `is_public` | boolean | Публичная атрибуция |
| `can_manage` | boolean | Право управления |
| `source` | text | `native`, `telegram_import`, `manual` |
| `invited_by_user_id` | uuid null | Кто назначил |
| `accepted_at` | timestamptz null | Для нативного приглашения |
| `revoked_at`, `revoked_by_user_id` | История отзыва |
| `created_at`, `updated_at` | |

Индексы:

```sql
CREATE UNIQUE INDEX trip_leaders_one_active_person
  ON trip_leaders (trip_id, person_organizer_id)
  WHERE status = 'active';

CREATE UNIQUE INDEX trip_leaders_one_active_primary
  ON trip_leaders (trip_id)
  WHERE status = 'active' AND is_primary = true;

CREATE INDEX trip_leaders_person_active
  ON trip_leaders (person_organizer_id, trip_id)
  WHERE status = 'active' AND can_manage = true;
```

Импортированный человек может иметь `active + is_public=true + can_manage=false` до claim. Нативное pending приглашение публично не отображается и доступа не даёт.

### 4.5. `organizer_external_identities`

| Поле | Назначение |
| --- | --- |
| `id`, `organizer_id` | Профиль |
| `provider` | `telegram_user`, `telegram_channel`, `website`, `vk` |
| `external_id` | Стабильный ID либо нормализованный canonical URL |
| `handle` | Текущий username/handle, nullable |
| `normalized_url` | URL, nullable |
| `is_verified`, `verified_at` | Статус подтверждения |
| `metadata` | Ограниченный JSON без секретов |
| `created_at`, `updated_at` | |

Уникальность: `(provider, external_id)`. Handle индексируется, но не является глобально уникальным доказательством. Для истории username и названий добавить `organizer_aliases`:

```text
id
organizer_id
kind: telegram_username | display_name | url
value_normalized
source_id nullable
valid_from
valid_to nullable
created_at
```

Один alias может встречаться у нескольких кандидатов до модерации; автоматический выбор допустим только при уникальном подтверждённом совпадении.

### 4.6. `organizer_claim_requests`

```text
id
organizer_id
requester_user_id
method: telegram_chat_member | verification_code | manual
status: pending | approved | rejected | cancelled
provider
external_id
evidence jsonb
reviewed_by_user_id nullable
reviewed_at nullable
decision_comment nullable
created_at
updated_at
```

`evidence` содержит только необходимые идентификаторы, ссылки и результаты проверки, но не bot token, одноразовый код или лишние персональные данные. Успешный автоматический claim создаёт approved request для истории.

### 4.7. `import_sources`

Добавить:

```text
external_id text null                 -- Telegram chat ID после подтверждения
attribution_mode text default 'mixed' -- own_club | mixed | aggregator
default_organizer_id uuid null        -- только проверенное правило по умолчанию
```

Существующий `organizer_id` сохраняется как legacy до contract-миграции. `default_organizer_id` не заполняется автоматически из старого `organizer_id`. Для `aggregator` наследование организатора запрещено. Для `own_club` оно разрешено только при verified external identity и явном подтверждении модератором/владельцем.

### 4.8. `trips`

Добавить:

| Поле | Правило |
| --- | --- |
| `created_by_user_id` | Обязателен для native после миграции; nullable для импорта |
| `import_source_id` | Обязателен для `telegram_import` после миграции |
| `management_mode` | `organizer` для native, `platform` для существующего импорта |
| `source_sync_mode` | `automatic`, `compare`, `locked`; null для native |

Изменить `organizer_id` на nullable для импортированных поездок с неизвестным организатором. Нативная поездка всегда имеет organizer.

Финальные ограничения добавить только после backfill:

```sql
CHECK (
  (source = 'native' AND organizer_id IS NOT NULL AND created_by_user_id IS NOT NULL)
  OR
  (source <> 'native' AND import_source_id IS NOT NULL)
)
```

`imported_organizer_id` удаляется на contract-этапе после переноса и сверки. `source_url` и уникальный индекс сохраняются.

### 4.9. `imported_posts`

Добавить:

```text
organizer_resolution jsonb null
attribution_status text null -- resolved | needs_review | unknown
attribution_reviewed_by_user_id uuid null
attribution_reviewed_at timestamptz null
```

`organizer_resolution` хранит кандидатов, выбранные IDs, evidence, причины совпадения и версию алгоритма. Исходный `extraction` сохраняется для аудита и повторного разрешения.

### 4.10. `audit_events`

```text
id
actor_user_id null
organizer_id null
trip_id null
action text
target_type text
target_id text null
request_id text null
metadata jsonb
created_at
```

Индексы: `(organizer_id, created_at DESC)`, `(trip_id, created_at DESC)`, `(actor_user_id, created_at DESC)`. `metadata` содержит allowlist изменённых полей и безопасные старые/новые значения. Не записывать токены, коды, полные контакты участников и содержимое файлов.

## 5. Централизованная авторизация

### 5.1. Контракт сервиса

```ts
type AccessActor = {
  id: string;
  globalRole: "user" | "admin";
};

type TripAccess = {
  tripId: string;
  organizerId: string | null;
  isPlatformAdmin: boolean;
  membershipRole: OrganizerMembershipRole | null;
  isTripLeader: boolean;
  canViewPrivate: boolean;
  canEdit: boolean;
  canManageParticipants: boolean;
  canManageLeaders: boolean;
  canExportParticipants: boolean;
};

interface OrganizerAccessService {
  assertCanCreateTrip(actor: AccessActor, organizerId: string): Promise<void>;
  getTripAccess(actor: AccessActor | null, trip: TripEntity): Promise<TripAccess>;
  assertCanManageTrip(actor: AccessActor, tripId: string): Promise<TripAccess>;
  assertCanManageParticipants(actor: AccessActor, tripId: string): Promise<TripAccess>;
  assertCanManageClub(actor: AccessActor, organizerId: string): Promise<void>;
  assertCanManageTeam(actor: AccessActor, organizerId: string, targetRole?: string): Promise<void>;
}
```

Сервис не должен доверять заранее переданной роли из DTO. Он загружает active membership и active trip leader из базы. Для списков использовать отдельные query builder методы без N+1.

### 5.2. Вычисление доступа к поездке

1. Платформенный администратор получает служебный доступ без создания membership.
2. Если поездка imported и `management_mode = platform`, клубные членства не дают mutation; платформенный администратор продолжает управление.
3. Owner/admin клуба получают доступ ко всем поездкам клуба.
4. `trip_organizer` получает доступ, если `trip.created_by_user_id = actor.id`, либо если у него есть активное управляющее `trip_leader` назначение.
5. Пользователь без клубной membership получает доступ только через активное `trip_leader can_manage=true` и `management_mode=organizer`.
6. Публичная атрибуция `is_public=true` без `can_manage` не даёт приватного доступа.
7. `pending` и `revoked` назначения не дают доступа.
8. Для личной поездки действует owner membership личного профиля и отдельные trip leaders, если они разрешены продуктом.
9. Архивный клуб не позволяет создавать новые поездки, но не отменяет автоматически доступ к истории.

### 5.3. Обязательные места замены

Все текущие проверки `trip.organizer.userId` и эквивалентные serializer conditions должны быть найдены и переведены на policy, включая:

- `getVisibleBySlugOrId`;
- `getManagedTrip`;
- `create` и `createWithRouteFile`;
- `applyUpdate`;
- `transition`;
- `submitForReview`, `withdrawReview`;
- `getRouteFileForDownload`;
- `getCoverImageForDownload`;
- `getPendingCoverImageForDownload`;
- `listMine` и фильтрацию created trips в web;
- `listFeed` и `TripsController.get` при вычислении `canManage`;
- `listParticipants` и `updateParticipant`;
- любые операции waitlist, pending revision и moderation, где определяется владелец;
- уведомления, которым нужен фактический организатор или получатели клуба.

Глобальный поиск после реализации не должен находить рабочих authorization-условий через `organizer.userId`; legacy поле допустимо только в миграциях.

## 6. Создание и изменение поездок

### 6.1. Создание

`CreateTripDto.organizerId` уже существует. Новый алгоритм:

1. Проверить глобальное право создания поездок по существующему `TripCreatorGuard`.
2. Вызвать `assertCanCreateTrip(actor, dto.organizerId)`.
3. Загрузить организатор и проверить `archived_at`.
4. Создать поездку с `organizerId = dto.organizerId` и `createdByUserId = actor.id`.
5. Установить `managementMode = organizer`.
6. Не создавать `TripLeader` неявно. UI может отдельным полем попросить назначить создателя ведущим.
7. Сохранить audit event с контекстом клуба.
8. Применить существующие статусы модерации без bypass для клубных ролей.

Личный профиль создаётся лениво при первом личном контексте; клуб создаётся отдельным endpoint. `getOrCreateOrganizer(actor)` больше не должен заменять выбранный клуб.

### 6.2. Изменение и модерация

Сохранить текущие правила pending revision, но заменить владельца на `TripAccess`. Любой пользователь с `canEdit` может предложить изменения; платформенный администратор сохраняет существующие права approve/publish. В `TripUpdate` и уведомлениях передавать актора и контекст, чтобы текст мог быть «Михаил изменил поездку от имени клуба».

### 6.3. Участники и персональные данные

`listParticipants` и `updateParticipant` используют `assertCanManageParticipants`. Serializer больше не получает `participantContacts.all` на основании `organizer.userId`; он получает результат policy. В публичной ленте не выполнять отдельный запрос на каждую карточку ради контактов: контакты участников не нужны в общем feed, а управляющие endpoints загружают их отдельно.

Экспорт участников, если добавляется, доступен только owner/admin, требует audit и recent reauthentication. `trip_organizer` и `trip_leader` получают только просмотр необходимых полей.

## 7. API

### 7.1. Контексты и клубы

| Метод | Endpoint | Доступ и назначение |
| --- | --- | --- |
| `GET` | `/me/organizers` | Личный профиль и клубы с активными membership roles |
| `POST` | `/organizers/clubs` | Создать клуб; актор становится owner |
| `GET` | `/organizers/:slug` | Публичный профиль без служебных данных |
| `PATCH` | `/organizers/:id` | Owner/admin; обновление разрешённых полей профиля |
| `POST` | `/organizers/:id/archive` | Owner, recent reauthentication |
| `GET` | `/organizers/:id/trips` | Поездки в области роли; owner/admin все, trip_organizer свои |
| `GET` | `/organizers/:id/audit` | Owner полный, admin операционный allowlist |

Существующие `/organizers/me` и `/organizers/me` PATCH временно сохранить как alias личного профиля до перевода web. Ответы не должны раскрывать `userId` публично.

Пример `GET /me/organizers`:

```json
{
  "data": [
    {
      "organizer": {
        "id": "uuid",
        "kind": "club",
        "displayName": "Велоклуб Поток",
        "isVerified": true,
        "archivedAt": null
      },
      "membershipRole": "trip_organizer",
      "capabilities": {
        "canCreateTrip": true,
        "canManageClub": false,
        "canManageTeam": false
      }
    }
  ]
}
```

### 7.2. Команда и приглашения

| Метод | Endpoint | Правило |
| --- | --- | --- |
| `GET` | `/organizers/:id/members` | Owner/admin; список активных членств и истории в разрешённом объёме |
| `POST` | `/organizers/:id/invitations` | Создание club invitation с учётом роли инициатора |
| `POST` | `/organizers/:id/members/:membershipId/revoke` | Owner или admin в пределах матрицы |
| `POST` | `/organizers/:id/ownership-transfers` | Owner, создаёт приглашение `owner` |
| `POST` | `/invitations/accept` | Body: token; принять собственное приглашение |
| `POST` | `/invitations/:id/revoke` | Инициатор или пользователь с достаточной ролью |
| `GET` | `/invitations/:token` | Безопасное описание приглашения без раскрытия лишних данных |

Ошибки:

- `403` — недостаточно прав;
- `404` — объект скрыт или не существует там, где не раскрываем существование;
- `409` — уже есть активная роль, клуб уже имеет owner, конфликт claim;
- `410` — приглашение истекло, отозвано или уже использовано;
- `422` — нарушение доменного инварианта с безопасным сообщением.

### 7.3. Ведущие поездки

| Метод | Endpoint | Доступ |
| --- | --- | --- |
| `GET` | `/trips/:id/leaders` | Публичные leaders для опубликованной поездки; управляющий список по policy |
| `POST` | `/trips/:id/leaders` | Owner/admin любой поездки; trip_organizer доступной поездки |
| `PATCH` | `/trips/:id/leaders/:leaderId` | Те же права; primary/public/can_manage |
| `POST` | `/trips/:id/leaders/:leaderId/revoke` | Отзыв назначения |
| `GET` | `/me/leading` | Активные управляющие и публичные назначения пользователя |

Назначение по user ID доступно зарегистрированному пользователю. Для Telegram username сначала ищется подтверждённая identity; неоднозначный username не создаёт управляющий доступ.

### 7.4. Claim

| Метод | Endpoint | Назначение |
| --- | --- | --- |
| `POST` | `/organizers/:id/claim-requests` | Создать заявку на unclaimed profile |
| `POST` | `/organizers/:id/claim-requests/code` | Получить или повторно показать действующий код клуба |
| `POST` | `/organizers/:id/claim-requests/code/verify` | Проверить код на стороне сервера |
| `POST` | `/organizers/:id/claim-requests/telegram/verify` | Личный Telegram и совместимость со старым клиентом |
| `POST` | `/organizers/:id/access-requests` | Запрос текущему owner для claimed club |
| `GET` | `/me/claim-requests` | Собственные заявки |
| `POST` | `/me/claim-requests/:id/cancel` | Отмена собственной pending заявки |
| `POST` | `/organizers/:id/telegram/reverify` | Повторная проверка владельцем по stable chat ID |
| `GET` | `/admin/claim-requests` | Очередь платформенного администратора |
| `POST` | `/admin/claim-requests/:id/approve` | Ручное одобрение с комментарием и audit |
| `POST` | `/admin/claim-requests/:id/reject` | Отклонение с причиной |
| `POST` | `/admin/organizers/merge` | Транзакционное слияние дублей |

### 7.5. Импорт и takeover

| Метод | Endpoint | Назначение |
| --- | --- | --- |
| `POST` | `/trips/:id/take-over` | Owner/admin клуба; `platform → organizer` |
| `POST` | `/trips/:id/source-sync/review` | Просмотр/применение новой версии источника |
| `GET` | `/admin/imports/:sourceId/attributions` | Кандидаты и статусы разрешения |
| `POST` | `/admin/imported-posts/:id/attribution` | Подтвердить/изменить/оставить unknown |

Takeover не меняет `source`, `source_url`, `external_registration_url` и регистрационный режим автоматически.

## 8. Telegram claim

### 8.1. Последовательность

1. Для свободного клуба сервер определяет единственный связанный публичный канал по `organizer_external_identities` или официальному источнику `own_club` с сохранённым Telegram ID. Если подтверждённой привязки нет, предлагается ручная заявка.
2. `club_claim_codes` хранит отдельный код для каждой пары клуба и пользователя на 30 минут. Обновление страницы не продлевает срок. Неудачная попытка не создаёт заявку модератору.
3. Сервер вызывает `getChat` по сохранённому адресу и сверяет тип канала, username и постоянный ID. Проверяет код в описании, затем в собственных публикациях доступной страницы `t.me/s`. После чтения поста повторяет сверку ID. Административный доступ бота не запрашивается.
4. После блокировки клуба сервер повторно проверяет связь, отсутствие владельца, срок и принадлежность кода. Одна транзакция сохраняет владельца, подтверждённую связь, заявку `verification_code` и аудит, удаляет коды клуба. Затем выполняется сверка поездок.
5. Старый метод проверки статуса участника сохранён для совместимости. Новая форма клуба его не использует.

### 8.2. Безопасность

- Bot token остаётся только в server environment.
- Не логировать токены приглашений, login nonce и полные ответы Telegram с лишними данными.
- Не запрашивать у бота права публикации/удаления сообщений для claim.
- Ошибка Telegram не должна создавать частично подтверждённый профиль.
- Повторная проверка помечает identity `needs_reverification` либо снимает verified badge по правилу продукта, но не удаляет поездки и журнал.
- Для занятого клуба код не выдаётся. Запрос доступа обрабатывается отдельно.

## 9. Импорт и разрешение организаторов

### 9.1. Новая схема извлечения

Сохранить существующие поля поездки, заменив организаторские `clubName`, `leaderUsernames`, `leaderName` на версионированную структуру:

```ts
const extractedAttributionSchema = z.object({
  organizations: z.array(z.object({
    name: z.string(),
    role: z.enum(["organizer", "co_organizer", "partner", "mentioned"]),
    telegram: z.string().nullable(),
    url: z.string().nullable(),
    evidence: z.string(),
    confidence: z.enum(["low", "medium", "high"]),
  })),
  people: z.array(z.object({
    name: z.string().nullable(),
    telegram: z.string().nullable(),
    role: z.enum(["organizer", "leader", "co_leader", "contact", "registration"]),
    evidence: z.string(),
    confidence: z.enum(["low", "medium", "high"]),
  })),
  contacts: z.array(z.object({
    label: z.string().nullable(),
    telegram: z.string().nullable(),
    url: z.string().nullable(),
    role: z.enum(["questions", "registration", "other"]),
    evidence: z.string(),
  })),
  sourceUsage: z.enum(["own_announcement", "repost", "third_party_announcement", "unknown"]),
});
```

На один релиз оставить adapter от старого результата для сохранённых `imported_posts.extraction`, но новые запросы LLM выполняются только с новой схемой. В prompt явно запретить считать registration/contact организатором без отдельной фразы об ответственности.

### 9.2. Детерминированный resolver

`ImportedOrganizersService.resolve()` заменяется сервисом, который возвращает не один ID, а результат:

```ts
interface OrganizerResolution {
  status: "resolved" | "needs_review" | "unknown";
  organizerId: string | null;
  leaderPersonOrganizerIds: string[];
  candidates: ResolutionCandidate[];
  reasons: string[];
  algorithmVersion: string;
}
```

Порядок:

1. Разобрать явные роли и sourceUsage.
2. Применить verified source rule только если mode `own_club` и контекст не противоречит.
3. Сопоставить external identities.
4. Найти уникальные aliases.
5. Сформировать кандидатов по имени и городу.
6. Создать unclaimed person/club только для допустимых явных кандидатов.
7. Для club + people сохранить обе связи.
8. Contact/registration не передавать в resolver организаторов.
9. При альтернативах вернуть `needs_review`, не выбирать нечёткое совпадение.
10. Если организатор так и не определён — спуститься по цепочке PRD §13.5: проверенное правило источника → ведущий из поста → unclaimed club-кандидат канала-источника. При явном, но неоднозначном указании клуба/человека правило источника и ведущий пропускаются. `organizerId` не возвращается пустым; статус атрибуции отражает уверенность, а не заполненность поля.

### 9.3. Создание импортированной поездки

`createImported()` получает:

```ts
{
  importSourceId: source.id,
  organizerId: resolution.organizerId,
  leaders: resolution.leaderPersonOrganizerIds,
  managementMode: "platform",
  sourceSyncMode: "automatic",
  attributionStatus: resolution.status,
  // существующие поля поездки
}
```

Если ни один явный шаг не сработал, resolver не возвращает `organizerId = null`, а спускается по цепочке PRD §13.5: проверенное правило источника → ведущий из поста → unclaimed club-кандидат канала-источника (`import_sources.fallback_organizer_id`, один профиль на источник, переиспользуется). Статус атрибуции при этом остаётся `unknown` или `needs_review`, кандидаты и reasons сохраняются. Публичный serializer по-прежнему не подставляет канал вместо организатора: он показывает тот профиль, который выбрала цепочка, с признаком неподтверждённой атрибуции, а источник анонса — отдельно.

Takeover требует `attribution_status = resolved` либо явного решения модератора; заполненного `organizer_id` недостаточно. Автоматическое применение правок источника возможно только пока поездка под управлением платформы.

### 9.5. Ручная правка действующих лиц в модерации

`POST /admin/imported-posts/:id/attribution/manual` принимает ссылки на разбор поста (`organization:N`, `person:N`, `contact:N`) либо на уже назначенный профиль (`profile:<uuid>`). Организатор — клуб или человек, ведущие — только люди, ссылка записи — из контактов поста. Профиль, которого нет, создаётся unclaimed; членства не создаются.

Операция помечает атрибуцию `resolved`, пишет журнал и ставит `source_sync_mode = compare`, поэтому `updateImported` и `cancelImported` возвращают `locked`/`false`, а новая версия поста сохраняется как source revision. Заменяются только назначения с `source` `telegram_import` и `manual`; клубные (`native`) не трогаются.

Список вариантов строится read-only и включает текущие назначения, которые разбор не покрывает, — иначе сохранение формы без изменений потеряло бы ведущего.

### 9.4. Обновления источника

При индивидуальной передаче назначается `organizer + compare`. Для автоматической передачи нужны проверенная связь источника с активным клубом, совпадающий Telegram ID и собственный основной анонс. Проверка выполняется представлениями `club_import_channels`, `club_import_evidence` и `club_import_assessment`. Пакетная передача повторно проверяет условия после блокировки карточек и пропускает ранее переданные поездки.

- `automatic` для управляемой поездки разрешён при достоверной исходной версии. Основой служит `imported_posts.source_snapshot`. Синхронизация сравнивает его с опубликованными значениями и новой версией. Если поле изменено с обеих сторон или новая версия очищает его, решение остаётся команде. Первичный URL, запись, файлы и роли импорт не заменяет.
- `compare` сохраняет предложение в `source_revision`. Решение принимается по версии и выбранным группам. Место и координаты, диапазон темпа и состав покрытия обрабатываются согласованно. При ожидании модерации или ошибке разбора решение откладывается.
- `locked` исключает применение правок. При возвращении к сравнению доступна последняя версия. Для управляемой поездки отмену нужно подтвердить.

Снимок хранит идентификаторы источника и сообщения, хеш текста, версию схемы разбора и модель. Защищённые группы определяются по разнице карточки и снимка. При частичном обновлении спорные группы сохраняют предыдущие значения в снимке. После решения снимок сдвигается к рассмотренной версии, отклонённые поля остаются на сайте. «Снова обновлять из Telegram» позволяет вручную вернуть выбранные группы к значениям последнего обработанного анонса. Смена внешней ссылки требует явного выбора и прав владельца или администратора. Версия сравнения учитывает состояние источника, настройки, пост и карточку.

В кабинете владельца и администратора доступны `GET /organizers/:id/import-overview` и `PATCH /organizers/:id/trips/:tripId/sync`. Публичный профиль показывает только агрегаты активности за доступную часть последних 30 дней. Состояние проверки канала, решения по поездкам и диагностические данные в публичный ответ не входят.

## 10. Передача владения и удаление доступа

### 10.1. Передача владения

Транзакция:

1. Заблокировать клуб и active owner membership.
2. Проверить инициатора и recent reauthentication.
3. Проверить принятое ownership invitation.
4. Отозвать/понизить прежнего owner согласно выбранному результату.
5. Создать или обновить active owner membership нового владельца.
6. Проверить ограничение одного active owner.
7. Записать audit и поставить уведомления после commit.

Нельзя сначала удалить старого owner, а затем отдельно добавить нового: при ошибке клуб останется без владельца. Partial unique index и транзакционный порядок обновления ролей должны быть покрыты тестом на параллельные передачи.

### 10.2. Отзыв

Membership status меняется на `revoked`, сохраняются время и инициатор. JWT не содержит клубную роль, поэтому следующий запрос автоматически теряет доступ. Если у пользователя есть отдельные trip leaders, API revoke membership возвращает их количество и требует явного `revokeFutureLeaderships=true`, если выбрано полное удаление доступа.

## 11. Recent reauthentication

Для передачи владения, архивации клуба, ручного спорного claim и экспорта добавить короткоживущее подтверждение:

- `POST /auth/reauthenticate` использует существующий email code или Telegram login;
- возвращает JWT с `purpose = "sensitive_action"`, `sub`, `jti`, сроком 10 минут;
- mutation получает `reauthToken` в body или отдельном заголовке;
- backend проверяет purpose, subject и срок;
- reauth token не заменяет основной access token и не содержит клубных ролей;
- использованный `jti` для одноразовых операций можно сохранять до истечения, если операция должна быть строго одноразовой.

До появления refresh tokens не переиспользовать `iat` семидневного access token как доказательство недавнего входа.

## 12. Аудит и уведомления

### 12.1. Обязательные действия аудита

```text
club.created
club.updated
club.archived
membership.invited
membership.accepted
membership.revoked
ownership.transfer_requested
ownership.transferred
claim.requested
claim.approved
claim.rejected
external_identity.verified
trip.created
trip.updated
trip.cancelled
trip.taken_over
trip_leader.invited
trip_leader.accepted
trip_leader.revoked
participants.exported
import.attribution_reviewed
organizers.merged
```

### 12.2. Транзакционность

Изменение доменного состояния и audit event записываются в одной DB transaction. Уведомления ставятся после commit через существующий outbox/queue-подход либо с записью pending notification в той же транзакции, если добавляется outbox. Ошибка доставки не откатывает права.

## 13. Миграция существующих данных

### 13.1. Стратегия

Использовать expand/backfill/switch/contract. Никакого одношагового DROP старых полей вместе с первым deploy.

#### Шаг A. Preflight без изменений

Собрать и сохранить отчёт:

- организаторы по `kind`, `is_claimed`, наличию user;
- дубли Telegram username с учётом lower-case;
- импортированные поездки по сочетаниям source/importedOrganizer;
- поездки без связанного `imported_posts` или source;
- placeholder users с неожиданными участиями, токенами или другими зависимостями;
- channel organizers, используемые как `imported_organizer`;
- потенциальные дубли клубов по нормализованному имени;
- количество поездок, для которых невозможно восстановить создателя.

Любые неожиданные зависимости placeholder users разрешаются до удаления пользователей.

#### Шаг B. Expand

Создать новые таблицы, nullable колонки и индексы. Не менять текущее поведение. Добавить сущности в `data-source.ts` и миграции.

#### Шаг C. Backfill memberships

Для каждого claimed person/club с реальным `user_id` создать active owner membership. Для unclaimed профилей membership не создавать. Установить `claimed_at`, где owner существует. Не удалять placeholder users на этом шаге.

#### Шаг D. Backfill native trips

Для native trips:

- `created_by_user_id = organizers.user_id`;
- `import_source_id = null`;
- `management_mode = organizer`;
- organizer остаётся прежним.

Поездки с неожиданным `dto.organizerId` в старой базе не существуют как отдельная история: фактический сохранённый organizer является источником истины.

#### Шаг E. Backfill imported trips

Связь с источником брать из `imported_posts.trip_id → imported_posts.source_id`, а не угадывать по URL.

- `import_source_id = imported_posts.source_id`;
- `created_by_user_id = null`;
- `management_mode = platform`;
- `source_sync_mode = automatic`;
- если `imported_organizer_id` person/club: перенести в `organizer_id`;
- если imported organizer person: создать `trip_leader active/public/can_manage=false`, а organizer оставить person;
- если imported organizer club: создать/оставить club organizer; восстановить ведущих из сохранённого extraction, если данные есть, иначе не выдумывать;
- если imported organizer channel: создать кандидата unclaimed club для этого упоминания либо отправить на модерацию; не считать все каналы клубами массово;
- если imported organizer null: применить цепочку PRD §13.5 — ведущий из сохранённого extraction, затем проверенное правило источника, затем unclaimed club-кандидат канала-источника; `attribution_status` сохранить `unknown`/`needs_review`, ручную атрибуцию и выполненные takeover не перезаписывать;
- `imported_posts.attribution_status` заполнить по результату.

Старый `trips.organizer_id` канала остаётся доступным в legacy column до завершения сверки, поэтому исходная связь не теряется.

#### Шаг F. Switch

Развернуть код, который читает и пишет новые связи. Выполнить сверку counts и выборочную проверку карточек. Web переводится на `organizer` и `leaders`.

#### Шаг G. Contract после отдельного подтверждения

- Удалить `imported_organizer_id`.
- Удалить `organizers.user_id`, `is_claimed`, legacy telegram username после переноса identities/aliases.
- Перевести `import_sources.organizer_id` в nullable legacy или удалить после введения default organizer rules.
- Удалить `channel` из organizer kind только когда ни один FK и serializer его не использует.
- Удалить placeholder users только после доказательства отсутствия других зависимостей.
- Добавить финальные CHECK constraints.

### 13.2. Откат

Expand и backfill не требуют destructive rollback. До contract откат кода возможен на legacy read path. После contract откат выполняется по заранее проверенной резервной копии и отдельному runbook; автоматический `down()` не должен быть единственным планом восстановления. Миграции сначала прогоняются на локальной production-like копии с замерами блокировок и времени.

## 14. Web-реализация

### 14.1. API client

В `apps/web/app/lib/api.ts` и `packages/api-client` добавить typed методы для контекстов, клубов, членств, приглашений, claims и leaders. Не дублировать ручные типы, если контракт доступен из `@biketrips/domain`.

### 14.2. Профиль

Текущая фильтрация `trip.organizer.userId === user.id` заменяется на серверные группы:

- участие;
- личные организованные поездки;
- клубные контексты;
- поездки, где пользователь ведущий.

Сервер должен возвращать уже ограниченные списки; web не должен восстанавливать права через публичные поля.

### 14.3. Создание поездки

В wizard добавить выбор контекста только при наличии нескольких доступных organizers. `organizerId` передаётся существующим DTO. При смене контекста не сбрасывать остальные поля формы. Если backend возвращает `403` из-за отозванной роли, обновить `/me/organizers` и показать понятное сообщение.

### 14.4. Клубные страницы

Использовать существующие UI-компоненты и стили. Для team и audit предусмотреть mobile cards вместо широких таблиц. Для каждой роли показывать короткое описание перед приглашением. Деструктивные действия содержат явное название клуба/поездки и последствия.

## 15. Производительность и надёжность

- Индексы active memberships и leaders обязательны до переключения чтения.
- Списки клубов пользователя получаются одним запросом с organizers и capabilities вычисляются из роли.
- Списки поездок используют `IN (accessible organizer ids)` и отдельный join для created/leading области, без запроса на каждую карточку.
- Публичный feed не загружает memberships и контакты участников для каждого пользователя.
- Принятие приглашения, claim и передача владения используют транзакции и защищены от параллельного повтора.
- Повторный HTTP request принятия возвращает идемпотентный текущий результат либо безопасный `410/409` согласно контракту, но не создаёт дубли.
- Scheduler импорта сохраняет advisory lock и существующую защиту от дублей.

## 16. Наблюдаемость

Логировать структурно без секретов:

- `request_id`, actor ID, organizer ID, trip ID;
- результат claim и метод, но не evidence с лишними данными;
- отказы policy с action и причиной-кодом;
- конфликт одного owner и duplicate invitation;
- версию attribution algorithm и статус разрешения;
- количество записей backfill и расхождения сверки;
- ошибки Telegram и повторные проверки.

Метрики аналитики перечислены в PRD. Технические alert-условия: рост `5xx` после миграции, неожиданный рост `403`, невозможность загрузить контексты, застрявшие pending claims и массовые attribution errors.

## 17. Файловая карта изменений

Ориентировочная структура без обязательства создавать отдельный файл для каждого небольшого DTO:

```text
packages/domain/src/index.ts
packages/api-client/src/index.ts

apps/api/src/infrastructure/database/entities/
  organizer.entity.ts
  organizer-membership.entity.ts
  organizer-invitation.entity.ts
  organizer-external-identity.entity.ts
  organizer-alias.entity.ts
  organizer-claim-request.entity.ts
  trip-leader.entity.ts
  audit-event.entity.ts
  trip.entity.ts
  import-source.entity.ts
  imported-post.entity.ts

apps/api/src/infrastructure/database/migrations/
  *-AddOrganizerAccessFoundation.ts
  *-BackfillOrganizerMemberships.ts
  *-MoveImportedTripAttribution.ts
  *-EnforceOrganizerAccessInvariants.ts

apps/api/src/modules/organizers/
  organizer-access.service.ts
  organizer-memberships.service.ts
  organizer-invitations.service.ts
  organizer-claims.service.ts
  external-identities.service.ts
  imported-organizer-resolver.service.ts
  organizers.controller.ts
  organizers.service.ts
  dto/

apps/api/src/modules/trips/
  trip-leaders.service.ts
  trip-leaders.controller.ts
  trips.service.ts
  trips.controller.ts
  trips.serializer.ts

apps/api/src/modules/trip-imports/
  trip-post-extraction.ts
  trip-imports.service.ts

apps/api/src/modules/admin/
  admin.controller.ts
  organizer-moderation.service.ts

apps/api/src/modules/audit/
  audit.service.ts
  audit.module.ts

apps/api/src/modules/auth/
  auth.service.ts
  auth.controller.ts

apps/web/app/
  clubs/
  invitations/
  leading/
  organizers/[id]/claim/
  profile/
  trips/new/
  lib/api.ts
  lib/components.tsx

apps/bot/src/
  notification-text.ts
```

## 18. Definition of Done для технической реализации

- Схема и миграции соответствуют PRD и проходят production-like dry run.
- Все четыре роли реализованы на backend, включая scoped trip leader.
- Старые права через `organizer.userId` удалены из рабочего кода.
- Ни один публичный serializer не раскрывает внутренние данные команды.
- Импорт сохраняет клуб, людей и контакты раздельно и не создаёт членства.
- Claim и передача владения транзакционны и защищены от гонок.
- Отзыв роли действует немедленно.
- Web охватывает все четыре роли и мобильные состояния.
- Выполнены проверки из `docs/organizer-access-test-plan.md`.
- `npm run lint`, `npm run typecheck`, `npm test` и `npm run build` завершаются успешно.
- Изменения сначала оставлены на локальном `main` для пользовательского тестирования; push и production deploy выполняются только по отдельному запросу пользователя.
