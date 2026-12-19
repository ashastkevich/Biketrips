import { randomUUID } from "node:crypto";

import { NestFactory } from "@nestjs/core";
import pg from "pg";
import { DataSource, type DataSourceOptions } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { appDataSource } from "./infrastructure/database/data-source.js";
import { ImportedOrganizerResolverService } from "./modules/organizers/imported-organizer-resolver.service.js";
import { TripImportsService } from "./modules/trip-imports/trip-imports.service.js";
import { TripsService } from "./modules/trips/trips.service.js";

const adminUrlValue = process.env.TEST_DATABASE_ADMIN_URL;
const describeDatabase = describe.skipIf(!adminUrlValue);
let adminClient: pg.Client;
let databaseName = "";
let testUrl = "";

/**
 * Service tests construct their services by hand, so they never see Nest's dependency
 * injection. A repository injected without being registered in its module's forFeature
 * compiles, passes every unit test and only fails when the API boots. This boots the real
 * application context against a real database to catch exactly that.
 */
describeDatabase("API bootstrap", () => {
  beforeAll(async () => {
    const adminUrl = new URL(adminUrlValue!);
    if (!new Set(["localhost", "127.0.0.1", "::1"]).has(adminUrl.hostname)) {
      throw new Error("Bootstrap integration test requires a local database");
    }
    databaseName = `biketrips_bootstrap_${randomUUID().replaceAll("-", "")}`;
    adminClient = new pg.Client({ connectionString: adminUrlValue });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${databaseName}"`);
    const databaseUrl = new URL(adminUrlValue!);
    databaseUrl.pathname = `/${databaseName}`;
    testUrl = databaseUrl.toString();
  }, 60_000);

  afterAll(async () => {
    await adminClient?.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    await adminClient?.end();
  });

  it("resolves every module's providers, including injected repositories", async () => {
    const migrationSource = new DataSource({
      ...appDataSource.options,
      url: testUrl,
    } as unknown as DataSourceOptions);
    await migrationSource.initialize();
    await migrationSource.runMigrations();
    await migrationSource.destroy();

    process.env.DATABASE_URL = testUrl;
    process.env.TRIP_IMPORT_ENABLED = "false";
    const { AppModule } = await import("./app.module.js");
    // abortOnError: false keeps a wiring error a thrown exception instead of process.exit,
    // which would take the whole test runner down with it.
    const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
      abortOnError: false,
    });
    try {
      expect(app.get(TripsService)).toBeInstanceOf(TripsService);
      expect(app.get(TripImportsService)).toBeInstanceOf(TripImportsService);
      expect(app.get(ImportedOrganizerResolverService)).toBeInstanceOf(ImportedOrganizerResolverService);
    } finally {
      await app.close();
    }
  }, 60_000);
});