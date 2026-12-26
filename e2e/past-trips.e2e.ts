import { expect, test } from "@playwright/test";

for (const [kind, suffix, width] of [["club", "219", 1280], ["person", "202", 390]] as const) {
  test(`guests can open past trips from a ${kind} profile`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.goto(`/organizers/00000000-0000-4000-8000-000000000${suffix}`);
    const title = `Архивная поездка ${kind}`;
    const card = page.getByRole("region", { name: "Прошедшие поездки" }).getByRole("link", { name: title });
    await expect(card).toHaveAttribute("href", `/trips/archive-${kind}`);
    await card.click({ position: { x: 30, y: 30 } });
    await expect(page).toHaveURL(new RegExp(`/trips/archive-${kind}$`));
    await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    await expect(page.getByText("Поездка завершена")).toBeVisible();
    await expect(page.getByRole("button", { name: "Записаться" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
