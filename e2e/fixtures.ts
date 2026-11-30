import jwt from "jsonwebtoken";
import { expect, type BrowserContext, type Page } from "@playwright/test";

export const apiUrl = process.env.E2E_API_URL ?? "http://localhost:4100";
const jwtSecret = "local-e2e-secret";

export const accounts = {
  owner: { id: "00000000-0000-4000-8000-000000000101", name: "E2E Owner", email: "owner@e2e.test", telegram: "owner" },
  admin: { id: "00000000-0000-4000-8000-000000000102", name: "E2E Admin", email: "admin@e2e.test", telegram: "admin" },
  organizer: { id: "00000000-0000-4000-8000-000000000103", name: "E2E Organizer", email: "organizer@e2e.test", telegram: "organizer" },
  leader: { id: "00000000-0000-4000-8000-000000000104", name: "E2E Leader", email: "leader@e2e.test", telegram: "leader" },
  platform: { id: "00000000-0000-4000-8000-000000000105", name: "E2E Platform", email: "platform@e2e.test", telegram: "platform" },
  participant: { id: "00000000-0000-4000-8000-000000000106", name: "E2E Participant", email: "participant@e2e.test", telegram: "participant" },
  claimant: { id: "00000000-0000-4000-8000-000000000107", name: "E2E Claimant", email: "claimant@e2e.test", telegram: "claimant" },
} as const;

export type Account = (typeof accounts)[keyof typeof accounts];

export function accessToken(account: Account, reauth = false): string {
  return jwt.sign({
    sub: account.id,
    name: account.name,
    role: account === accounts.platform ? "admin" : "user",
    email: account.email,
    emailVerified: true,
    telegram: account.telegram,
    telegramVerified: true,
    phoneVerified: false,
    ...(reauth ? { purpose: "sensitive_action" } : {}),
  }, jwtSecret, { expiresIn: reauth ? "10m" : "1h", ...(reauth ? { jwtid: crypto.randomUUID() } : {}) });
}

export async function signIn(context: BrowserContext, account: Account): Promise<void> {
  await context.clearCookies();
  await context.addCookies([{
    name: "biketrips_session",
    value: accessToken(account),
    domain: "localhost",
    path: "/",
    httpOnly: true,
    sameSite: "Lax",
  }]);
}

export async function api<T>(account: Account, path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${apiUrl}${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${accessToken(account)}`, ...init.headers },
  });
  const body = await response.json() as T & { message?: string };
  if (!response.ok) throw new Error(`${response.status}: ${body.message ?? path}`);
  return body;
}

export async function mockLocation(page: Page): Promise<void> {
  await page.route("**/api/geocode/suggest?**", (route) => route.fulfill({
    status: 200,
    contentType: "application/json",
    body: JSON.stringify({ results: [{ id: "e2e-place", name: "Парк E2E", point: { lat: 55.755864, lng: 37.617698 } }] }),
  }));
}

export async function createTrip(page: Page, title: string, organizerName?: string): Promise<string> {
  await mockLocation(page);
  await page.goto("/trips/new");
  const organizerSelect = page.getByLabel("Кто организует поездку");
  if (organizerName && await organizerSelect.count()) await organizerSelect.selectOption({ label: organizerName });
  await page.getByLabel("Название").fill(title);
  await page.getByLabel("Дата").fill("2099-08-16");
  await page.getByLabel("Время старта").fill("10:00");
  const location = page.getByLabel(/Место старта/);
  await location.fill("Парк");
  await expect(page.getByRole("option", { name: "Парк E2E" })).toBeVisible();
  await location.press("Enter");
  await page.getByLabel("Дистанция, км").fill("42");
  await page.getByLabel("Средняя скорость, км/ч").fill("21");
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByRole("button", { name: "Продолжить" }).click();
  await page.getByLabel("Краткое описание").fill("Тестовая поездка с маршрутом и понятными условиями для участников.");
  await page.getByRole("button", { name: "Отправить на модерацию" }).click();
  await expect(page).toHaveURL(/\/profile\?submitted=1|\/trips\//, { timeout: 15_000 });
  return page.url();
}
