import { resolveExtractionProvider } from "./trip-post-extraction.js";

const defaultIntervalMinutes = 120;

/** Import runs only where it is switched on and the active provider's API key is configured. */
export function isTripImportEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.TRIP_IMPORT_ENABLED !== "true") return false;
  return resolveExtractionProvider(env) === "qwen"
    ? Boolean(env.DASHSCOPE_API_KEY)
    : Boolean(env.ANTHROPIC_API_KEY);
}

export function readTripImportIntervalMs(env: NodeJS.ProcessEnv = process.env): number {
  const minutes = Number.parseInt(env.TRIP_IMPORT_INTERVAL_MINUTES ?? "", 10);
  return (Number.isInteger(minutes) && minutes > 0 ? minutes : defaultIntervalMinutes) * 60 * 1000;
}
