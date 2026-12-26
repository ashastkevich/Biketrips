import { expect, test } from "@playwright/test";
import { accessToken, accounts, apiUrl, signIn } from "./fixtures";

test("analytics is restricted to platform administrators", async ({ request, page }) => {
  const url = apiUrl + "/admin/analytics";
  expect((await request.get(url)).status()).toBe(401);
  const headers = { Authorization: "Bearer " + accessToken(accounts.admin) };
  expect((await request.get(url, { headers })).status()).toBe(403);
  await signIn(page.context(), accounts.admin);
  expect((await page.goto("/admin/analytics"))?.status()).toBe(404);
  headers.Authorization = "Bearer " + accessToken(accounts.platform);
  expect((await request.get(url + "?days=999", { headers })).status()).toBe(400);
  const response = await request.get(url + "?days=7", { headers });
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect((await response.json()).daily).toHaveLength(7);
});

test("admin can change the reporting period, chart and ranking on mobile and desktop", async ({ page }) => {
  await signIn(page.context(), accounts.platform);
  await page.goto("/admin/moderation");
  await page.getByRole("button", { name: "Только необходимые" }).click();
  await page.getByRole("link", { name: "Аналитика", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Аналитика" })).toBeVisible();
  await page.getByRole("button", { name: /^Новые пользователи/ }).click();
  const chart = page.getByRole("region", { name: "Динамика по дням" });
  await expect(chart.getByRole("button")).toHaveCount(30);
  await page.getByRole("link", { name: "7 дней" }).click();
  await expect(chart.getByRole("button")).toHaveCount(7);
  await page.getByRole("button", { name: "Города" }).click();
  await expect(page.getByRole("button", { name: "Города" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Telegram", exact: true }).click();
  const channels = page.getByRole("table", { name: "Telegram" });
  await expect(channels).toContainText("E2E Source");
  await channels.getByRole("button", { name: /Клики \/ просмотры/ }).click();
  await expect(channels.getByRole("columnheader", { name: /Клики \/ просмотры/ })).toHaveAttribute("aria-sort", "descending");
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 960 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
});
