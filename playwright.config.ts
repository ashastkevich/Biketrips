import { defineConfig } from "@playwright/test";

const webPort = process.env.WEB_PORT ?? "3100";
const apiPort = process.env.E2E_API_PORT ?? "4100";
const telegramMockPort = process.env.TELEGRAM_MOCK_PORT ?? "4191";
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${webPort}`;
const databaseUrl = process.env.E2E_DATABASE_URL ?? "postgres://biketrips:biketrips@localhost:5432/biketrips_e2e";
const jwtSecret = "local-e2e-secret";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  use: {
    baseURL,
    browserName: "chromium",
    channel: "chromium",
    headless: true,
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: `node e2e/telegram-mock.mjs`,
      url: `http://127.0.0.1:${telegramMockPort}/getChat`,
      reuseExistingServer: false,
      env: { TELEGRAM_MOCK_PORT: telegramMockPort },
    },
    {
      command: "node e2e/environment.mjs prepare && npm run migration:run -w @biketrips/api && node e2e/environment.mjs seed && npm run build -w @biketrips/api && npm run start -w @biketrips/api",
      url: `http://localhost:${apiPort}/cities`,
      env: {
        ...process.env,
        API_PORT: apiPort,
        DATABASE_URL: databaseUrl,
        JWT_SECRET: jwtSecret,
        // Force local devCode delivery even if apps/api/.env configures real email.
        UNISENDER_API_KEY: "",
        SMTP_PASSWORD: "",
        TRIP_IMPORT_ENABLED: "false",
        TELEGRAM_BOT_TOKEN: "999999:e2e",
        TELEGRAM_BOT_API_BASE_URL: `http://127.0.0.1:${telegramMockPort}`,
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: "npm run dev:web",
      url: `${baseURL}/auth/email`,
      env: {
        ...process.env,
        WEB_PORT: webPort,
        API_INTERNAL_URL: `http://localhost:${apiPort}`,
        NEXT_PUBLIC_API_URL: `http://localhost:${apiPort}`,
        JWT_SECRET: jwtSecret,
      },
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
