import { expect, test } from "@playwright/test";

for (const [kind, slug, width] of [["club", "e2e-group-club", 1280], ["person", "e2e-imported-leader", 390]] as const) {
  test(`guests can open past trips from a ${kind} profile`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    const path = `/organizers/${slug}`;
    await page.goto(path);
    const profile = await page.request.get(`http://localhost:4100${path}`);
    const { id } = await profile.json();
    for (const suffix of ["", "/claim"]) {
      const legacy = await page.request.get(`/organizers/${id}${suffix}`, { maxRedirects: 0 });
      expect(legacy.status()).toBe(404);
    }
    const title = `Архивная поездка ${kind}`;
    const card = page.getByRole("region", { name: "Прошедшие поездки" }).getByRole("link", { name: title });
    await expect(card).toHaveAttribute("href", `/trips/archive-${kind}`);
    await card.click({ position: { x: 30, y: 30 } });
    await expect(page).toHaveURL(new RegExp(`/trips/archive-${kind}$`));
    await expect(page.getByRole("heading", { name: title, level: 1 })).toBeVisible();
    await expect(page.getByText("Поездка завершена")).toBeVisible();
    await expect(page.locator(`main a[href="${path}"]`)).toBeVisible();
    await expect(page.getByRole("button", { name: "Записаться" })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
