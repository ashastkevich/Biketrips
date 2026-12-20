import type { ImportedTripFields } from "../trips/trips.service.js";
import type { ImportedPostEntity } from "../../infrastructure/database/entities/imported-post.entity.js";

export function messageKey(url?: string | null) {
  return url
    ?.match(/^https?:\/\/(?:www\.)?t\.me\/(?:s\/)?([\w]+\/[1-9]\d*)\/?(?:[?#].*)?$/i)?.[1]
    ?.toLowerCase();
}

function normalized(text: string) {
  return text
    .toLowerCase()
    .replace(/<\/?(?:b|i|u|s)>/g, "")
    .replace(/\p{Extended_Pictographic}|\s+/gu, " ")
    .trim()
    .replace(/ +/g, " ");
}

export interface ExistingRide {
  id: string;
  url: string;
  origin: string | null;
  text: string;
  location: string;
  start: Date;
  distance: number | null;
  title: string;
  club: string | null;
  leaders: string[];
  mode: string;
  locked: boolean;
  status: string;
  route: string | null;
}

export function matchRide(
  post: Pick<ImportedPostEntity, "text" | "url" | "organizerResolution" | "attributionStatus" | "extraction" | "forwardedFrom">,
  fields: ImportedTripFields,
  ride: ExistingRide,
  mode: string
) {
  const origin = messageKey(post.forwardedFrom?.url);
  const oldOrigin = messageKey(ride.origin);
  const original = Boolean(oldOrigin && oldOrigin === messageKey(post.url));
  const forwarded = original || Boolean(origin && (origin === messageKey(ride.url) || origin === oldOrigin));
  const sameText = normalized(post.text) === normalized(ride.text);
  const sameTime = +ride.start === +fields.startAt;
  const place = normalized(ride.location) === normalized(fields.startLocationName);
  const distance = fields.distanceKm != null && ride.distance != null;
  const sameDistance = distance && Number(ride.distance) === fields.distanceKm;
  const reasonsFromPost = post.organizerResolution?.reasons;
  const provisional = Array.isArray(reasonsFromPost) && reasonsFromPost.includes("aggregator_organizer_requires_review");
  const club = post.attributionStatus === "resolved" || provisional ? post.organizerResolution?.organizerId : null;
  const conflict = Boolean(club && ride.club && club !== ride.club);
  const sameClub = club && club === ride.club;
  const leaders = post.organizerResolution?.leaderPersonOrganizerIds;
  const leader = Array.isArray(leaders) && leaders.some((id) => ride.leaders.includes(id));
  const route = (post.extraction?.trip as { routeUrl?: string })?.routeUrl;
  const reasons: string[] = [];
  if (forwarded) reasons.push("Пересылка исходного сообщения");
  if (sameText) reasons.push("Совпадает текст");
  if (sameTime) reasons.push("Время");
  if (place) reasons.push("Место старта");
  if (sameDistance) reasons.push("Дистанция");
  if (sameClub) reasons.push("Организатор");
  if (leader) reasons.push("Ведущий");
  if (route && ride.route === route) reasons.push("Маршрут");
  if (normalized(fields.title) === normalized(ride.title)) reasons.push("Название");
  if (!forwarded && !(sameText && sameTime) && !(reasons.length >= 3 && (sameTime || place))) return null;
  if (conflict) reasons.push("Разные организаторы");
  const attribution = (post.extraction?.trip as { attribution?: { sourceUsage?: string } })?.attribution;
  const promote =
    original ||
    (!post.forwardedFrom &&
      !forwarded &&
      mode === "own_club" &&
      attribution?.sourceUsage === "own_announcement" &&
      ride.mode === "aggregator");
  const differentLeaders = Array.isArray(leaders) && leaders.length && ride.leaders.length && !leader;
  if (differentLeaders) reasons.push("Разные ведущие");
  if (distance && !sameDistance) reasons.push("Разная дистанция");
  const exact = sameText && sameTime && place && (sameDistance || sameClub || leader);
  const automatic =
    (forwarded || exact) &&
    !conflict &&
    !differentLeaders &&
    sameTime &&
    place &&
    (!distance || sameDistance) &&
    (post.attributionStatus !== "needs_review" || (!promote && (forwarded || sameClub))) &&
    !(promote && (ride.locked || (ride.club && !club))) &&
    !(club && !ride.club && !promote) &&
    ride.status !== "cancelled";
  return { reasons, promote, automatic, forwarded, exact };
}
