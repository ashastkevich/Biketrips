import { createMigrationDataSource } from "./migration-timeouts.js";

const dataSource = createMigrationDataSource();

await dataSource.initialize();
await dataSource.undoLastMigration();
await dataSource.destroy();