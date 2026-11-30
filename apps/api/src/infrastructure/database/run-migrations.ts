import { createMigrationDataSource } from "./migration-timeouts.js";

const dataSource = createMigrationDataSource();

await dataSource.initialize();
await dataSource.runMigrations();
await dataSource.destroy();