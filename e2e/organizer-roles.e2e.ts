import { expect, test, type Page } from "@playwright/test";
import { accessToken, accounts, api, createTrip, signIn, type Account } from "./fixtures";

test.describe.configure({ mode: "serial" });

let clubId = "";
let tripPath = "";
let tripId = "";
const clubName = "E2E Gravel Club";
const clubTripTitle = "E2E Club Ride";

async function as(page: Page, account: Account) {
  await signIn(page.context(), account);
}

const responsiveCaptures = [
  ["E2E-003", "club-team-mobile", 390, 844],
  ["E2E-003", "club-team-desktop", 1440, 1000],
  ["E2E-004", "trip-editor-tablet", 768, 1024],
  ["E2E-006", "leading-mobile-wide", 430, 932],
  ["Registry search", "registry-mobile", 390, 844],
  ["Registry search", "registry-desktop", 1440, 1000],
  ["E2E-009", "claim-mobile", 360, 800],
  ["E2E-010", "import-takeover-desktop", 1440, 1000],
  ["E2E-011", "public-trip-mobile", 390, 844],
  ["E2E-012", "clubs-after-revoke-mobile", 390, 844],
] as const;

test.afterEach(async ({ page }, testInfo) => {
  const captures = responsiveCaptures.filter(([prefix]) => testInfo.title.startsWith(prefix));
  if (testInfo.status !== testInfo.expectedStatus) return;
  for (const [prefix, name, width, height] of captures) {
    await page.setViewportSize({ width, height });
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const cookieButton = page.getByRole("button", { name: "Только необходимые" });
    if (await cookieButton.isVisible()) await cookieButton.click();
    if (prefix === "E2E-003") await page.getByRole("heading", { name: "Команда" }).scrollIntoViewIfNeeded();
    if (prefix === "E2E-011") await page.getByRole("link", { name: "Организатор E2E Imported Club ✓" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `docs/assets/organizer-access/${name}.png`, animations: "disabled" });
  }
});

async function invitationHref(page: Page): Promise<string> {
  const href = await page.getByRole("link", { name: "Открыть приглашение" }).getAttribute("href");
  expect(href).toMatch(/^\/invitations\//);
  return href!;
}

test("E2E-001 creates a personal trip with a person owner", async ({ page }) => {
  await as(page, accounts.owner);
  await createTrip(page, "E2E Personal Ride");
  await expect(page.getByText("E2E Personal Ride")).toBeVisible();
  await expect.poll(async () => (await api<{ data: unknown[] }>(accounts.owner, "/me/organizers")).data.length).toBeGreaterThan(0);
  const response = await api<{ data: Array<{ organizer: { kind: string }; membershipRole: string }> }>(accounts.owner, "/me/organizers");
  expect(response.data).toContainEqual(expect.objectContaining({ organizer: expect.objectContaining({ kind: "person" }), membershipRole: "owner" }));
});

test("E2E-002 creates a club with one unverified owner", async ({ page }) => {
  await as(page, accounts.owner);
  await page.goto("/clubs/new");
  await page.getByLabel("Название клуба").fill(clubName);
  await page.getByLabel("Описание").fill("Клуб для сквозной проверки ролей");
  await page.getByRole("button", { name: "Создать клуб" }).click();
  await expect(page.getByRole("heading", { name: clubName })).toBeVisible();
  clubId = page.url().split("/clubs/")[1]!.split(/[?#]/)[0]!;
  await expect(page.getByText("Владелец", { exact: true }).first()).toBeVisible();
  const members = await api<Array<{ role: string; status: string }>>(accounts.owner, `/organizers/${clubId}/members`);
  expect(members.filter((member) => member.role === "owner" && member.status === "active")).toHaveLength(1);
  const response = await api<{ data: Array<{ organizer: { id: string; isVerified: boolean } }> }>(accounts.owner, "/me/organizers");
  expect(response.data.find((item) => item.organizer.id === clubId)?.organizer.isVerified).toBe(false);
});

test("E2E-003 invites and accepts admin and trip organizer", async ({ page }) => {
  for (const [account, role] of [[accounts.admin, "admin"], [accounts.organizer, "trip_organizer"]] as const) {
    await as(page, accounts.owner);
    await page.goto(`/clubs/${clubId}`);
    const form = page.locator('form:has(input[name="telegramUsername"])').first();
    await form.getByLabel("Telegram username").fill(account.telegram);
    await form.locator('select[name="role"]').selectOption(role);
    await page.getByRole("button", { name: "Создать приглашение" }).click();
    const href = await invitationHref(page);
    await as(page, account);
    await page.goto(href);
    await page.getByRole("button", { name: "Принять приглашение" }).click();
    await expect(page).toHaveURL(new RegExp(`/clubs/${clubId}`));
  }
  await as(page, accounts.owner);
  await page.goto(`/clubs/${clubId}`);
  await expect(page.getByText("E2E Admin", { exact: true })).toBeVisible();
  await expect(page.getByText("E2E Organizer", { exact: true })).toBeVisible();
});

test("owner can cancel a pending promotion without changing the member role", async ({ page }) => {
  await as(page, accounts.owner);
  await page.goto(`/clubs/${clubId}`);
  await page.getByRole("button", { name: "Пригласить администратором" }).click();
  await page.getByRole("button", { name: "Отменить приглашение" }).click();
  await expect(page.getByText("Изменения сохранены.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Ожидают принятия" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Пригласить администратором" })).toBeVisible();
});

test("E2E-005 organizer creates a club trip without losing the club context", async ({ page }) => {
  await as(page, accounts.organizer);
  await createTrip(page, clubTripTitle, `Клуб · ${clubName}`);
  await as(page, accounts.owner);
  await page.goto(`/clubs/${clubId}`);
  const link = page.getByRole("link", { name: clubTripTitle, exact: true });
  await expect(link).toBeVisible();
  tripPath = await link.getAttribute("href") ?? "";
  tripId = (await api<Array<{ id: string; title: string }>>(accounts.owner, `/organizers/${clubId}/trips`)).find((trip) => trip.title === clubTripTitle)!.id;
  await as(page, accounts.platform);
  await page.goto("/#rides");
  const feedTrip = page.locator("#rides").getByText(clubTripTitle, { exact: true });
  await expect(page.locator("#rides")).toBeVisible();
  await expect(feedTrip).toHaveCount(0);
  await page.goto("/admin/moderation");
  const card = page.locator("article").filter({ hasText: clubTripTitle });
  await card.getByRole("button", { name: "Опубликовать" }).click();
  await expect(page.getByText("Решение сохранено")).toBeVisible();
  await page.getByRole("link", { name: "Найти поездку" }).click();
  await expect(feedTrip).toBeVisible();
});

test("E2E-004 admin manages club trips but not ownership", async ({ page }) => {
  await as(page, accounts.admin);
  await page.goto(`/clubs/${clubId}`);
  await expect(page.getByRole("heading", { name: "Настройки клуба" })).toBeVisible();
  await expect(page.getByRole("link", { name: clubTripTitle })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Передать владение" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Архивировать клуб" })).toHaveCount(0);
  await page.goto(`${tripPath}/edit`);
  await expect(page.getByRole("heading", { name: "Когда и где встречаемся?" })).toBeVisible();
});

test("E2E-006 assigns a leader whose access starts only after accept", async ({ page }) => {
  await as(page, accounts.organizer);
  await page.goto(`${tripPath}/edit`);
  await expect(page.getByRole("heading", { name: "Ведущие поездки" })).toBeVisible();
  await page.getByLabel("Telegram нового ведущего").fill(accounts.leader.telegram);
  await page.getByLabel("Показывать на странице поездки").check();
  await page.getByLabel("Разрешить управление поездкой и участниками").check();
  await page.getByRole("button", { name: "Создать приглашение" }).click();
  const href = await page.getByRole("link", { name: "Открыть приглашение" }).getAttribute("href");
  await as(page, accounts.leader);
  await page.goto("/leading");
  await expect(page.getByText(clubTripTitle)).toBeVisible();
  await page.goto(href!);
  await page.getByRole("button", { name: "Принять приглашение" }).click();
  await expect(page).toHaveURL(/\/leading$/);
  await expect(page.getByRole("link", { name: clubTripTitle })).toBeVisible();
});

test("E2E-007 leader sees only the assigned trip participants", async ({ page }) => {
  await api(accounts.participant, `/trips/${tripId}/participants`, { method: "POST", body: JSON.stringify({ comment: "E2E participation" }) });
  await as(page, accounts.leader);
  await page.goto(tripPath);
  await expect(page.getByText("E2E Participant")).toBeVisible();
  await expect(page.getByText(accounts.participant.email)).toBeVisible();
  const contexts = await api<{ data: Array<{ organizer: { id: string } }> }>(accounts.leader, "/me/organizers");
  expect(contexts.data.some((context) => context.organizer.id === clubId)).toBe(false);
  const response = await fetch(`http://localhost:4100/organizers/${clubId}/members`, { headers: { Authorization: `Bearer ${accessToken(accounts.leader)}` } });
  expect(response.status).toBe(403);
});

test("E2E-008 transfers ownership with reauthentication and preserves the previous owner as admin", async ({ page }) => {
  await as(page, accounts.owner);
  await page.goto(`/clubs/${clubId}`);
  let deliveredCode = "";
  await page.route("**/api/auth/email/request", async route => {
    const response = await route.fetch();
    deliveredCode = (await response.json()).devCode;
    await route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("link", { name: "Подтвердить личность по email" }).first().click();
  await page.getByRole("button", { name: "Получить код" }).click();
  await expect(page.getByLabel("Код из письма")).toBeVisible();
  await page.getByLabel("Код из письма").fill(deliveredCode);
  await page.getByRole("button", { name: "Подтвердить", exact: true }).click();
  await page.getByLabel("Telegram нового владельца").fill(accounts.organizer.telegram);
  await page.getByLabel("Ваша роль после передачи").selectOption("admin");
  await page.getByRole("button", { name: "Создать передачу владения" }).click();
  const href = await invitationHref(page);
  await as(page, accounts.organizer);
  await page.goto(href);
  await page.getByRole("button", { name: "Принять приглашение" }).click();
  await expect(page).toHaveURL(new RegExp(`/clubs/${clubId}`));
  await expect(page.getByRole("heading", { name: "Передать владение" })).toBeVisible();
  const members = await api<Array<{ role: string; status: string; user: { name: string } }>>(accounts.organizer, `/organizers/${clubId}/members`);
  expect(members.find((member) => member.user.name === accounts.organizer.name)?.role).toBe("owner");
  expect(members.find((member) => member.user.name === accounts.owner.name)?.role).toBe("admin");
  expect(members.filter((member) => member.role === "owner" && member.status === "active")).toHaveLength(1);
});


test("Registry search and manual assignment keep the imported ride on the platform", async ({ page }) => {
  await as(page, accounts.platform);
  await page.goto("/admin/registry?tab=clubs");
  await expect(page.getByRole("link", { name: /E2E Imported Club/ })).toBeVisible();
  await page.getByRole("link", { name: /Поездки ·/ }).click();
  await expect(page.getByRole("heading", { name: "Все импортированные поездки" })).toBeVisible();
  await page.getByLabel("Причина").selectOption("legacy_unmatched_leader");
  await page.getByLabel("Поиск").fill("E2E Source Ride");
  await page.getByRole("button", { name: "Найти" }).click();
  await expect(page.getByText("Найдено · 1", { exact: true })).toBeVisible();
  await page.getByRole("link", { name: "E2E Source Ride" }).click();
  await expect(page.getByText("Исходный анонс")).toBeVisible();
  await page.getByRole("combobox", { name: "Организатор" }).selectOption("organization:0");
  await page.getByRole("button", { name: "Сохранить действующих лиц" }).click();
  await expect(page.getByText("Назначения сохранены")).toBeVisible();
});

test("Registry merge requires reauthentication and archives only the duplicate", async ({ page }) => {
  await as(page, accounts.platform);
  await page.goto("/admin/registry?tab=profiles&q=Duplicate");
  await page.getByRole("link", { name: "Проверить дубль" }).click();
  await page.getByLabel("Какой профиль оставить").selectOption("00000000-0000-4000-8000-000000000201");
  await page.getByRole("button", { name: "Проверить выбор" }).click();
  await expect(page.getByRole("button", { name: "Объединить профили" })).toHaveCount(0);
  let code = "";
  await page.route("**/api/auth/email/request", async route => {
    const response = await route.fetch();
    code = (await response.json()).devCode;
    await route.fulfill({ json: { ok: true } });
  });
  await page.getByRole("link", { name: "Подтвердить личность для объединения" }).click();
  await page.getByRole("button", { name: "Получить код" }).click();
  await expect(page.getByLabel("Код из письма")).toBeVisible();
  await page.getByLabel("Код из письма").fill(code);
  await page.getByRole("button", { name: "Подтвердить", exact: true }).click();
  await page.getByLabel("Проверил совпадение и направление объединения").check();
  await page.getByRole("button", { name: "Объединить профили" }).click();
  await expect(page.getByText("Профили объединены")).toBeVisible();
  await expect(page.getByRole("link", { name: /E2E Duplicate/ })).toHaveCount(0);
  await expect(page.getByRole("link", { name: /E2E Imported Club/ })).toBeVisible();
});

test("E2E-009 claims an imported club through verified Telegram ownership", async ({ page }) => {
  const importedClubId = "00000000-0000-4000-8000-000000000201";
  await as(page, accounts.claimant);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/organizers/e2e-imported-club");
  const offer = page.getByRole("link", { name: "Это мой клуб — получить управление" });
  await expect(offer).toHaveAttribute("href", "/organizers/e2e-imported-club/claim");
  await expect(offer).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await offer.click();
  await expect(page.getByText("@e2e_imported_club", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Username официального канала")).toHaveCount(0);
  const code = await page.locator("main code").innerText();
  expect(code).toMatch(/^BT-[A-F0-9]{12}$/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.request.post(`http://127.0.0.1:${process.env.TELEGRAM_MOCK_PORT ?? "4191"}/`, {
    form: { description: "Клуб в Москве " + code },
  });
  await page.getByRole("button", { name: "Проверить код" }).click();
  await expect(page.getByText("Профиль подтверждён", { exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Перейти в кабинет клуба" })).toHaveAttribute("href", `/clubs/${importedClubId}`);
  await expect(page.getByRole("button", { name: "Запросить доступ" })).toHaveCount(0);
  const contexts = await api<{ data: Array<{ organizer: { id: string; isVerified: boolean }; membershipRole: string }> }>(accounts.claimant, "/me/organizers");
  expect(contexts.data).toContainEqual(expect.objectContaining({
    organizer: expect.objectContaining({ id: importedClubId, isVerified: true }),
    membershipRole: "owner",
  }));
  const profile = await api<{ isVerified: boolean; isClaimable: boolean }>(accounts.claimant, "/organizers/e2e-imported-club");
  expect(profile).toMatchObject({ isVerified: true, isClaimable: false });
});

test("owner approves a request for trip organizer access", async ({ page }) => {
  const id = "00000000-0000-4000-8000-000000000201";
  await as(page, accounts.participant);
  await page.goto("/organizers/e2e-imported-club/claim");
  await page.getByLabel("Сообщение владельцу").fill("Хочу проводить поездки");
  await page.getByRole("button", { name: "Запросить доступ" }).click();
  await expect(page.getByText("Запрос доступа сохранён")).toBeVisible();
  await as(page, accounts.claimant);
  await page.goto(`/clubs/${id}`);
  await expect(page.getByText("Хочу проводить поездки")).toBeVisible();
  await page.getByRole("button", { name: "Назначить организатором" }).click();
  await expect(page.getByText("Изменения сохранены.")).toBeVisible();
  await expect(page.getByText(accounts.participant.name, { exact: true })).toBeVisible();
});

test("moderation links a duplicate without publishing another trip", async ({ page }) => {
  await as(page, accounts.platform);
  await page.goto("/admin/moderation");
  const pair = page.locator("form").filter({ hasText: "E2E repost" });
  await expect(pair).toContainText("E2E Club Leader Ride");
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(pair.getByRole("button", { name: "Связать как репост" })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await pair.getByRole("button", { name: "Связать как репост" }).click();
  await expect(page).toHaveURL(/compared=1/);
  await expect(pair).toHaveCount(0);
  await page.getByText("Дополнительные публикации · 1").click();
  await expect(page.getByRole("link", { name: "https://t.me/MskVelo/990" })).toBeVisible();
});

test("moderation edits leaders inline and cancels unsaved changes", async ({ page }) => {
  await as(page, accounts.platform);
  await page.goto("/admin/moderation");
  const card = page.locator("article").filter({ hasText: "E2E Club Leader Ride" });
  await expect(card.getByText("Действующие лица из поста")).toHaveCount(0);
  await expect(card.getByRole("combobox", { name: "Организатор" })).toHaveCount(1);
  await expect(card.getByRole("combobox", { name: "Запись" })).toBeVisible();
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(card.getByRole("button", { name: /Снять роль основного/ })).toBeVisible();
    const cookieButton = page.getByRole("button", { name: "Только необходимые" });
    if (await cookieButton.isVisible()) await cookieButton.click();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await card.getByRole("button", { name: /Убрать ведущего/ }).click();
  await expect(card.locator('[name="primaryLeaderRef"]')).toHaveValue("");
  await expect(card.locator('form:has([value="approve"]) button')).toBeDisabled();
  await card.getByLabel("Добавить ведущего").selectOption({ index: 1 });
  await card.getByRole("button", { name: /Сделать основным/ }).click();
  await card.getByLabel("Организатор").selectOption("organization:0");
  await card.getByRole("button", { name: "Отменить изменения" }).click();
  await expect(card.getByRole("button", { name: /Снять роль основного/ })).toBeVisible();
  await expect(card.getByRole("button", { name: "Опубликовать" })).toBeVisible();
});

test("E2E-010 attributes, takes over and reviews an imported trip", async ({ page }) => {
  await as(page, accounts.platform);
  await attributeImportedPost(page, "E2E Source Ride");
  await page.goto("/trips/e2e-source-ride");
  await expect(page.getByText("Управление поездкой", { exact: true })).toHaveCount(0);
  await as(page, accounts.claimant);
  await page.goto("/trips/e2e-source-ride");
  await page.getByText("Управление поездкой", { exact: true }).click();
  await page.getByRole("button", { name: "Управлять поездкой в BikeTrips" }).click();
  await expect(page.getByText("Управление передано клубу", { exact: true })).toBeVisible();
  await expect(page.locator("details").filter({ has: page.locator(":scope > summary", { hasText: "место старта" }) })).toContainText("Новый старт E2E");
  await expect(page.locator("details").filter({ has: page.locator(":scope > summary", { hasText: "название" }) })).toContainText("E2E Source Ride Updated");
  await page.getByRole("checkbox", { name: "дистанция" }).uncheck();
  await page.getByRole("button", { name: "Применить изменения" }).click();
  await expect(page.getByText("Версия источника обработана", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "E2E Source Ride Updated" })).toBeVisible();
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto("/trips/e2e-source-ride");
  await page.getByText("Снова обновлять из Telegram", { exact: true }).click();
  await page.getByRole("checkbox", { name: "дистанция" }).check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Применить изменения" }).click();
  await expect(page.getByText("Версия источника обработана", { exact: true })).toBeVisible();
  await expect(page.getByText("Снова обновлять из Telegram", { exact: true })).toHaveCount(0);
  const trip = await api<{ managementMode: string; sourceSyncMode: string; hasSourceRevision: boolean }>(accounts.claimant, "/trips/00000000-0000-4000-8000-000000000501");
  expect(trip).toMatchObject({ managementMode: "organizer", sourceSyncMode: "compare", hasSourceRevision: false });
});

test("E2E-011 publishes club and leader attribution without granting membership", async ({ page }) => {
  await as(page, accounts.platform);
  await attributeImportedPost(page, "E2E Club Leader Ride");
  await page.context().clearCookies();
  await page.goto("/trips/e2e-club-leader-ride");
  await expect(page.getByRole("heading", { name: "E2E Club Leader Ride" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Организатор E2E Imported Club ✓" })).toBeVisible();
  await expect(page.getByRole("link", { name: accounts.leader.name, exact: true })).toBeVisible();
  const members = await api<Array<{ user: { name: string } }>>(accounts.claimant, "/organizers/00000000-0000-4000-8000-000000000201/members");
  expect(members.some((member) => member.user.name === accounts.leader.name)).toBe(false);
});

test("platform can dismiss a cancellation before handing over the ride", async ({ page }) => {
  await as(page, accounts.claimant);
  await page.goto("/trips/e2e-club-leader-ride");
  await expect(page.getByRole("button", { name: "Подтвердить отмену поездки" })).toHaveCount(0);
  await as(page, accounts.platform);
  await page.goto("/trips/e2e-club-leader-ride");
  await expect(page.getByText("В источнике поездку отменили", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Подтвердить отмену поездки" })).toBeVisible();
  await page.getByRole("button", { name: "Оставить текущую версию" }).click();
  await expect(page.getByText("Версия источника обработана", { exact: true })).toBeVisible();
  const trip = await api<{ status: string; hasSourceRevision: boolean }>(accounts.platform, "/trips/00000000-0000-4000-8000-000000000502");
  expect(trip).toMatchObject({ status: "published", hasSourceRevision: false });
});

test("registry filters published trips and keeps the club-managed ride read-only", async ({ page }) => {
  await as(page, accounts.platform);
  await page.goto("/admin/registry?state=published");
  await page.getByRole("link", { name: "E2E Source Ride Updated" }).click();
  await expect(page.getByText("Назначения меняет команда организатора.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Сохранить действующих лиц" })).toHaveCount(0);
});

test("E2E-012 revokes the previous owner and rejects a stale session mutation", async ({ page }) => {
  await as(page, accounts.owner);
  await page.goto(`/clubs/${clubId}`);
  await expect(page.getByRole("heading", { name: "Настройки клуба" })).toBeVisible();
  const staleToken = accessToken(accounts.owner);
  await as(page, accounts.organizer);
  await page.goto(`/clubs/${clubId}`);
  const member = page.locator("li").filter({ hasText: accounts.owner.name });
  await member.getByRole("button", { name: "Отозвать доступ" }).click();
  await expect(member).toHaveCount(0);
  const mutation = await fetch(`http://localhost:4100/organizers/${clubId}/invitations`, {
    method: "POST",
    headers: { Authorization: `Bearer ${staleToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ telegramUsername: accounts.participant.telegram, role: "trip_organizer" }),
  });
  expect(mutation.status).toBe(403);
  const contexts = await api<{ data: Array<{ organizer: { id: string } }> }>(accounts.owner, "/me/organizers");
  expect(contexts.data.some((context) => context.organizer.id === clubId)).toBe(false);
  await as(page, accounts.owner);
  await page.goto("/clubs");
  await expect(page.getByRole("link", { name: clubName })).toHaveCount(0);
});

async function attributeImportedPost(page: Page, title: string): Promise<void> {
  await page.goto("/admin/moderation");
  const card = page.locator("article").filter({ hasText: title });
  await card.getByRole("combobox", { name: "Организатор" }).selectOption("organization:0");
  await card.getByRole("button", { name: /Сохранить изменения|Подтвердить данные/ }).click();
  await expect(page).toHaveURL(/attributionSaved=1/);
  await card.getByRole("button", { name: "Опубликовать" }).click();
  await expect(page.getByText("Решение сохранено")).toBeVisible();
}

test("claims a public group using only the description", async ({ page }) => {
  const id = "00000000-0000-4000-8000-000000000219";
  await as(page, accounts.participant);
  await page.goto("/organizers/e2e-group-club/claim");
  await expect(page.getByRole("heading", { name: "Подтвердите управление группой" })).toBeVisible();
  await expect(page.getByRole("link", { name: "@e2e_group" })).toHaveAttribute("href", "https://t.me/e2e_group");
  await expect(page.getByText(/свежего анонса/)).toHaveCount(0);
  for (const width of [1280, 360]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.getByText(/Сообщение в чате не подойдёт/)).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }
  const code = await page.locator("main code").innerText();
  await page.request.post(`http://127.0.0.1:${process.env.TELEGRAM_MOCK_PORT ?? "4191"}/`, {
    form: { description: "Группа клуба " + code },
  });
  await page.getByRole("button", { name: "Проверить код" }).click();
  await expect(page.getByRole("link", { name: "Перейти в кабинет клуба" })).toHaveAttribute("href", `/clubs/${id}`);
});
