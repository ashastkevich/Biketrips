import type { ImportedPostEntity } from "../../infrastructure/database/entities/imported-post.entity.js";
import type { ImportedTripFields } from "../trips/trips.service.js";
import { buildTripDraft, postExtractionSchema, type DraftCheck } from "./trip-post-extraction.js";

export function snapshot(fields: ImportedTripFields, post: ImportedPostEntity, textHash: string) {
  return {
    ...fields, kind: "trip", startAt: fields.startAt.toISOString(),
    sourceId: post.sourceId, messageId: post.messageId, textHash,
    schemaVersion: post.extraction?.schemaVersion ?? 2,
    model: post.extraction?.model ?? null,
    attribution: (post.extraction?.trip as { attribution?: unknown } | undefined)?.attribution,
  };
}

// A legacy extraction can be offered for explicit comparison, never silently trusted.
export function legacyProposal(post: ImportedPostEntity) {
  const parsed = postExtractionSchema.safeParse(post.extraction);
  if (!parsed.success || parsed.data.kind !== "single_trip" || !parsed.data.trip) return null;
  const draft = buildTripDraft({
    text: post.text, url: post.url, postedAt: post.postedAt.toISOString(),
  }, parsed.data.trip);
  const fields = toImportedTripFields(draft);
  return fields && snapshot(fields, post, post.textHash);
}

export function toImportedTripFields({ draft, missingRequired }: DraftCheck): ImportedTripFields | null {
  if (missingRequired.length > 0 || !draft.startAt || !draft.startLocationName) return null;
  return {
    title: draft.title,
    description: draft.description,
    startAt: new Date(draft.startAt),
    startLocationName: draft.startLocationName,
    startLat: draft.startLat,
    startLng: draft.startLng,
    distanceKm: draft.distanceKm !== null && draft.distanceKm >= 1 ? draft.distanceKm : null,
    paceMin: positiveOrNull(draft.paceMin),
    paceMax: positiveOrNull(draft.paceMax),
    difficulty: draft.difficulty,
    asphaltPercent: draft.asphaltPercent,
    unpavedPercent: draft.unpavedPercent,
    unpavedSurfaceDetails: draft.unpavedSurfaceDetails,
    routeDescription: draft.routeDescription,
    equipmentRequirements: draft.equipmentRequirements,
    rules: draft.rules,
    sourceUrl: draft.sourceUrl,
    externalRegistrationUrl: draft.externalRegistrationUrl,
  };
}

function positiveOrNull(value: number | null): number | null {
  return value !== null && value >= 1 ? value : null;
}

