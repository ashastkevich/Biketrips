import { DataSource } from "typeorm";

import { appDataSource } from "./data-source.js";

const durationPattern = /^\d+(ms|s|min|h)?$/;

function readTimeout(name: string, fallback: string): string {
  const value = process.env[name]?.trim();
  if (!value) return fallback;
  if (!durationPattern.test(value)) {
    throw new Error(`${name} must be a duration like 5s or 5min`);
  }
  return value;
}

/**
 * A migration that takes ACCESS EXCLUSIVE (ALTER TABLE on trips, for example) must not
 * queue behind a long query: while it waits, every reader queues behind it in turn.
 * The timeouts are sent in the startup packet so they apply to the connection that
 * actually runs the migrations, not to whichever connection the pool hands out first.
 */
export function createMigrationDataSource(): DataSource {
  const lockTimeout = readTimeout("MIGRATION_LOCK_TIMEOUT", "5s");
  const statementTimeout = readTimeout("MIGRATION_STATEMENT_TIMEOUT", "5min");
  const options = appDataSource.options as typeof appDataSource.options & { extra?: Record<string, unknown> };
  return new DataSource({
    ...options,
    extra: {
      ...options.extra,
      options: `-c lock_timeout=${lockTimeout} -c statement_timeout=${statementTimeout}`,
    },
  });
}