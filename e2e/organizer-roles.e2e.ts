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
    const cookieButton = page.getByRole("button", { name: "Понятно" });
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
  await page.goto("/admin/moderation");
  const card = page.locator("article").filter({ hasText: clubTripTitle });
  await card.getByRole("button", { name: "Опубликовать" }).click();
  await expect(page.getByText("Решение сохранено")).toBeVisible();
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
  await page.getByLabel("Telegram нового владельца").fill(accounts.organizer.telegram);
  await page.getByLabel("Ваша роль после передачи").selectOption("admin");
  await page.locator('section:has(h2:text("Передать владение"))').getByLabel("Токен повторного подтверждения").fill(accessToken(accounts.owner, true));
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


test("E2E-009 claims an imported club through verified Telegram ownership", async ({ page }) => {
  const importedClubId = "00000000-0000-4000-8000-000000000201";
  await as(page, accounts.claimant);
  await page.goto(`/organizers/${importedClubId}/claim`);
  await page.getByLabel("Username официального канала").fill("e2e_imported_club");
  await page.getByRole("button", { name: "Проверить права" }).click();
  await expect(page.getByText("Профиль подтверждён", { exact: true })).toBeVisible();
  const contexts = await api<{ data: Array<{ organizer: { id: string; isVerified: boolean }; membershipRole: string }> }>(accounts.claimant, "/me/organizers");
  expect(contexts.data).toContainEqual(expect.objectContaining({
    organizer: expect.objectContaining({ id: importedClubId, isVerified: true }),
    membershipRole: "owner",
  }));
  const profile = await api<{ isVerified: boolean; isClaimable: boolean }>(accounts.claimant, `/organizers/${importedClubId}`);
  expect(profile).toMatchObject({ isVerified: true, isClaimable: false });
});

test("E2E-010 attributes, takes over and reviews an imported trip", async ({ page }) => {
  await as(page, accounts.platform);
  await attributeImportedPost(page, "E2E Source Ride");
  await as(page, accounts.claimant);
  await page.goto("/trips/e2e-source-ride");
  await page.getByRole("button", { name: "Взять управление поездкой" }).click();
  await expect(page.getByText("Управление передано клубу", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Применить версию источника" }).click();
  await expect(page.getByText("Версия источника обработана", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "E2E Source Ride Updated" })).toBeVisible();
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
  await page.goto("/admin/imports");
  const post = page.locator("li").filter({ hasText: title }).first();
  await post.getByLabel("Атрибуция организатора").selectOption("00000000-0000-4000-8000-000000000201");
  await post.getByRole("button", { name: "Сохранить атрибуцию" }).click();
  await expect(page.getByText("Атрибуция сохранена", { exact: true })).toBeVisible();
}
