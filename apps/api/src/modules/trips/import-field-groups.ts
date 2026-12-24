import type { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";

// Only these fields can ever be copied from an announcement during review.
// Related values must be decided together, even if only one member was edited on the site.
export const importGroups = {
  registration: ["externalRegistrationUrl"],
  title: ["title"],
  description: ["description"],
  startAt: ["startAt"],
  start: ["startLocationName", "startLat", "startLng"],
  distanceKm: ["distanceKm"],
  pace: ["paceMin", "paceMax"],
  difficulty: ["difficulty"],
  surface: ["asphaltPercent", "unpavedPercent", "unpavedSurfaceDetails"],
  routeDescription: ["routeDescription"],
  equipmentRequirements: ["equipmentRequirements"],
  rules: ["rules"],
} as const satisfies Record<string, readonly (keyof TripEntity)[]>;

function normalized(value: unknown) {
  if (missing(value) || (typeof value === "string" && !value.trim())) return null;
  if (Array.isArray(value)) return JSON.stringify([...value].sort());
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") return value.replace(/\r\n?/g, "\n").trim();
  return value ?? null;
}

function missing(value: unknown) {
  return value == null || value === "" || (Array.isArray(value) && !value.length);
}

export function compareImportGroups(
  current: Partial<TripEntity>,
  incoming: Partial<TripEntity>,
  baseline?: Partial<TripEntity>,
  includeRegistration = false,
) {
  return Object.entries(importGroups).flatMap(([group, keys]) => {
    if (group === "registration" && !includeRegistration) return [];
    const changed = keys.filter(key => normalized(current[key]) !== normalized(incoming[key]));
    if (!changed.length) return [];
    if (baseline && keys.every(key => normalized(baseline[key]) === normalized(incoming[key]))) return [];
    const conflict = Boolean(baseline && keys.some(key =>
      normalized(baseline[key]) !== normalized(current[key]),
    ));
    const clearsValue = changed.some(key => !missing(current[key]) && missing(incoming[key]));
    return changed.map(field => ({ field, group, conflict, clearsValue, value: incoming[field] }));
  });
}
