import { test, expect } from "@playwright/test";
import { accounts, signIn } from "./fixtures";

test("admin configures a club channel and pauses its schedule", async ({ page }) => {
  await signIn(page.context(), accounts.platform);
  await page.goto("/admin/imports");
  const cookie = page.getByRole("button", { name: "Только необходимые" });
  if (await cookie.isVisible()) await cookie.click();
  await page.getByRole("button", { name: "+ Добавить канал" }).click();
  await page.getByLabel("Публичный канал").fill("https://t.me/invalid/999");
  await page.getByRole("button", { name: "Проверить доступность" }).click();
  await expect(page.getByText(/Укажите @имя/)).toBeVisible();
  await page.getByRole("button", { name: "Отмена" }).click();
  const channel = page.getByRole("region", { name: /@e2e_source/ });
  await channel.getByRole("button", { name: "Настроить канал" }).click();
  await channel.getByLabel("Тип источника").selectOption("own_club");
  await channel.getByLabel("Поиск клуба").fill("Imported Club");
  await channel.getByLabel("Клуб-организатор").selectOption("00000000-0000-4000-8000-000000000201");
  await channel.getByLabel(/Подтверждаю/).check();
  await channel.getByLabel("Интервал в минутах").fill("30");
  await channel.getByLabel("Импортировать по расписанию").check();
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 960 });
    if (await cookie.isVisible()) await cookie.click();
    await channel.evaluate((el) => window.scrollTo(0, el.getBoundingClientRect().top + scrollY - 80));
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await channel.getByRole("button", { name: "Сохранить настройки" }).click();
  await expect(channel).toContainText("Канал клуба · E2E Imported Club");
  await expect(channel).toContainText("каждые 30 мин");
  await channel.getByRole("button", { name: "Настроить канал" }).click();
  await channel.getByLabel("Тип источника").selectOption("mixed");
  await channel.getByLabel("Импортировать по расписанию").uncheck();
  await channel.getByLabel("Интервал в минутах").fill("");
  await channel.getByRole("button", { name: "Сохранить настройки" }).click();
  await expect(channel).toContainText("Вручную");
  await expect(channel).toContainText("Смешанный канал");
});
