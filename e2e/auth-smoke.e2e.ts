import { expect, test } from "@playwright/test";

test("email authentication page renders in a browser", async ({ page }) => {
  await page.goto("/auth/email");

  await expect(page.getByRole("heading", { name: "Вход по email" })).toBeVisible();
  await expect(page.locator('input[type="email"]')).toBeVisible();
});

test("leading cabinet requires authentication", async ({ page }) => {
  await page.goto("/leading");
  await expect(page).toHaveURL(/\/auth\/telegram\?returnTo=(?:%2F|\/)leading/);
});

test("invalid invitation has a safe not-found state", async ({ page }) => {
  const response = await page.goto("/invitations/invalid-token");
  expect(response?.status()).toBe(404);
  await expect(page.getByText(/404|не найден/i).first()).toBeVisible();
});

test("reauthentication preserves its return path through mobile login", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/auth/reauthenticate?returnTo=/admin/claims");
  await expect(page).toHaveURL(/\/auth\/email\?returnTo=/);
  await expect(page.getByRole("heading", { name: "Вход по email" })).toBeVisible();
  await expect(page.locator('input[type="email"]')).toBeVisible();
});
