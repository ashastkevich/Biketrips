import type { TripAttributionEditor } from "@biketrips/domain";

import type { ImportedPostEntity } from "../../infrastructure/database/entities/imported-post.entity.js";
import type { TripEntity } from "../../infrastructure/database/entities/trip.entity.js";
import { adaptPostExtraction, type ExtractedAttribution } from "./trip-post-extraction.js";

/**
 * The post the moderator edits: the one from the trip's own source, otherwise the newest.
 * A trip whose posts span several sources has no single truth to edit, so it gets no editor.
 */
export function pickEditorPost(trip: TripEntity): ImportedPostEntity | null {
  const posts = (trip.importedPosts ?? []).filter((post) => !post.secondary && post.extraction);
  if (posts.length === 0) return null;
  const own = trip.importSourceId
    ? posts.filter((post) => post.sourceId === trip.importSourceId)
    : posts;
  const pool = own.length > 0 ? own : posts;
  return [...pool].sort((left, right) => right.postedAt.getTime() - left.postedAt.getTime())[0] ?? null;
}

/** Reads a saved extraction without throwing on posts the current schema no longer accepts. */
export function readPostAttribution(post: ImportedPostEntity): ExtractedAttribution | null {
  try {
    const attribution = adaptPostExtraction(post.extraction).trip?.attribution ?? null;
    return post.forwardedFrom && attribution ? { ...attribution, sourceUsage: "repost" } : attribution;
  } catch {
    return null;
  }
}

function contactUrl(contact: { telegram: string | null; url: string | null }): string | null {
  if (contact.url) return contact.url;
  const handle = contact.telegram?.trim().replace(/^@/, "").replace(/^https?:\/\/t\.me\//, "");
  return handle ? `https://t.me/${handle}` : null;
}

/** Sign-up links the post offers, plus the one the trip already uses. */
export function collectRegistrationUrls(
  attribution: ExtractedAttribution,
  currentUrl: string | null,
): TripAttributionEditor["registrationUrls"] {
  const found: TripAttributionEditor["registrationUrls"] = [];
  const seen = new Set<string>();
  const add = (url: string | null, label: string | null) => {
    if (!url || seen.has(url)) return;
    seen.add(url);
    found.push({ url, label });
  };
  add(currentUrl, "Текущая ссылка");
  for (const contact of attribution.contacts) add(contactUrl(contact), contact.label);
  for (const person of attribution.people) {
    if (person.role === "registration" || person.role === "contact") {
      add(contactUrl({ telegram: person.telegram, url: null }), person.name);
    }
  }
  return found;
}