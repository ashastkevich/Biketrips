# Runbook: проверка Telegram claim на тестовом канале

## Границы

Проверка выполняется только на локальном окружении с отдельным тестовым ботом и тестовым каналом. Production Bot token, production БД и боевой канал не используются. Автоматические `npm test` не обращаются к Telegram и не требуют этих секретов.

Нужны:

- локальные PostgreSQL, API и web с применёнными миграциями;
- отдельный Telegram-бот с `TELEGRAM_BOT_TOKEN` и `NEXT_PUBLIC_TELEGRAM_BOT_USERNAME` в локальном `.env`;
- тестовый канал с публичным username, связанный с unclaimed клубом через `import_sources`;
- два тестовых пользователя BikeTrips, каждый подтвердил личный Telegram через существующий deep-link login;
- тестовый пользователь с глобальной ролью `admin` для ручной модерации.

Токены не записываются в отчёты, issue, audit или screenshots. Для claim боту достаточно административного статуса без прав публикации, удаления сообщений и управления участниками.

## Основной успешный сценарий (TG-001/002)

1. Войти заявителем и подтвердить личный Telegram.
2. Назначить заявителя `creator`, затем повторить сценарий с `administrator` тестового канала.
3. Добавить тестового бота администратором канала с минимальными правами.
4. Вызвать:

```bash
curl -X POST "$API_URL/organizers/$ORGANIZER_ID/claim-requests/telegram/verify" \
  -H "Authorization: Bearer $ACCESS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"handle":"test_club_channel"}'
```

Ожидание: `outcome=approved`, один active owner, approved claim request, verified `telegram_channel` identity со stable negative chat ID и события `claim.approved` / `external_identity.verified`. Клиент не передаёт `telegramUserId`, chat ID или membership status.

## Отказы и повторная попытка

| Сценарий | Действие | Ожидание |
| --- | --- | --- |
| TG-003 | Назначить заявителя member или исключить из канала | `403`; нет owner и verified identity |
| TG-004/011 | Подставить username другого канала либо изменить username при другом stable chat ID | Отказ; старый владелец и identity не переносятся |
| TG-005 | Убрать бота из администраторов | Безопасная инструкция; нет частичного claim |
| TG-006 | Добавить в JSON поддельные `telegramUserId`, `chatId`, `status` | Поля не используются как доказательство; при whitelist validation отклоняются |
| TG-008 | Временно разорвать сеть до Bot API | `502`; pending заявка остаётся; можно повторить verify |
| TG-014 | Использовать супергруппу без `metadata.allowSupergroup=true` | Отказ; супергруппа допускается только для явно поддерживаемого источника |

После восстановления сети и прав повторить тот же verify. Не создавать второй клуб или вручную править membership.

## Уже подтверждённый клуб и гонка

- TG-007: второй администратор канала вызывает verify для уже claimed клуба. Ожидание `outcome=access_requested`, pending request, прежний единственный owner.
- TG-009: два ранее независимых заявителя одновременно подтверждают unclaimed клуб. Один получает approved, другой `409`; в БД один active owner и один approved request.
- `POST /organizers/:id/access-requests` создаёт запрос доступа только для уже claimed клуба. Он не меняет владельца.

## Смена username и потеря прав

1. После успешного claim изменить username тестового канала.
2. Владелец вызывает `POST /organizers/:id/telegram/reverify`.
3. Проверка выполняется по stable chat ID. Новый handle сохраняется, старый alias получает `valid_to`, новый alias добавляется; поездки не меняются.
4. Забрать административные права у текущего владельца и повторить reverify. Identity получает `is_verified=false` и `metadata.needs_reverification=true`; профиль, поездки, memberships, claim history и audit сохраняются.

## Ручная модерация

1. Создать pending через `POST /organizers/:id/claim-requests` с комментарием заявителя.
2. Проверить собственную очередь `GET /me/claim-requests`; отзыв — `POST /me/claim-requests/:id/cancel`.
3. Платформенный администратор читает `GET /admin/claim-requests?status=pending`.
4. Approve требует комментарий и свежий `reauthToken`: `POST /admin/claim-requests/:id/approve`. Reject требует причину: `POST /admin/claim-requests/:id/reject`.
5. Повторное противоположное решение возвращает `409`. Claimed клуб нельзя передать через manual approve: требуется отдельный dispute/ownership flow.

## Завершение

Сохранить только обезличенный результат: дату, версию commit, TG IDs, HTTP/domain outcomes и количество owners/requests. Удалить тестовые credentials из shell history и не переносить их в production. Любое расхождение сначала воспроизвести typed fake и добавить regression test.
