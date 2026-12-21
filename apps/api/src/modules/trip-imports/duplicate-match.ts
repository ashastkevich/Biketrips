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

// Treat formatting and link targets as decoration. A long map URL must not
// make two unrelated rides from the same station look like a copied post.
function plain(text: string) {
  return normalized(text.replace(/https?:\/\/[^\s)]+/gi, " ")).replace(/ё/g, "е");
}

function words(text: string) {
  return text.match(/[\p{L}\d]+/gu) ?? [];
}

function phrases(text: string) {
  const tokens = words(text);
  return new Set(tokens.slice(2).map((_, i) => tokens.slice(i, i + 3).join(" ")));
}

function overlap(left: Set<string>, right: Set<string>, minimum: number, fraction: number) {
  const shorter = Math.min(left.size, right.size);
  if (shorter < minimum) return false;
  const shared = [...left].filter((value) => right.has(value)).length;
  return shared >= minimum && shared >= shorter * fraction;
}

function sharesPassage(left: string, right: string) {
  const a = phrases(left);
  const b = phrases(right);
  // A rewritten introduction can leave only the programme in common.
  return overlap(a, b, 8, 0.55) || overlap(a, b, 25, 0.3);
}

function similarTitle(left: string, right: string) {
  const terms = (title: string) => new Set(words(plain(title)).filter((word) => word.length >= 4));
  return overlap(terms(left), terms(right), 2, 0.75);
}

const moscowClock = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Moscow",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

// The extractor normally chooses the meeting time. Only bridge two different
// times if one announcement gives both and labels the later one as departure.
function meetingAndStart(text: string, earlier: string, later: string) {
  const clocks = text.replace(
    /(?<!\d)(?<!\d\.)(\d{1,2})[:.](\d{2})(?!\d|\.\d)/g,
    (_, hour: string, minute: string) => hour.padStart(2, "0") + ":" + minute
  );
  const departure =
    /(?:^|[^\p{L}])(?:старт(?:уем)?|выезд|выезжаем|отправление)[\s:–—-]*(?:в\s*)?(\d{2}:\d{2})/gu;
  const times = [...clocks.matchAll(departure)].map((match) => match[1]);
  return clocks.includes(earlier) && times.includes(later) && !times.includes(earlier);
}

export interface ExistingRide {
  id: string;
  url: string;
  origin: string | null;
  postedAt: Date;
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
  post: Pick<
    ImportedPostEntity,
    "text" | "url" | "postedAt" | "organizerResolution" | "attributionStatus" | "extraction" | "forwardedFrom"
  >,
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
  const provisional =
    Array.isArray(reasonsFromPost) && reasonsFromPost.includes("aggregator_organizer_requires_review");
  const club =
    post.attributionStatus === "resolved" || provisional ? post.organizerResolution?.organizerId : null;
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
  const sameTitle = normalized(fields.title) === normalized(ride.title);
  if (sameTitle) reasons.push("Название");
  const delta = Math.abs(+ride.start - +fields.startAt);
  const left = plain(post.text);
  const right = plain(ride.text);
  const earlier = moscowClock.format(Math.min(+ride.start, +fields.startAt));
  const later = moscowClock.format(Math.max(+ride.start, +fields.startAt));
  const twoTimes =
    delta > 0 &&
    delta <= 60 * 60_000 &&
    earlier < later &&
    (meetingAndStart(left, earlier, later) || meetingAndStart(right, earlier, later));
  const relatedTime = sameTime || twoTimes;
  const copied = !sameText && relatedTime && sharesPassage(left, right);
  const titleOverlap = !sameTitle && relatedTime && similarTitle(fields.title, ride.title);
  const priorMatch = forwarded || (sameText && sameTime) || (reasons.length >= 3 && (sameTime || place));
  if (twoTimes) reasons.push("Время сбора и старта");
  if (copied) reasons.push("Совпадают фрагменты анонса");
  if (titleOverlap) reasons.push("Похожие названия");
  // These signals can only add candidates to moderation, never grant automatic linkage.
  const corroborated = place || sameClub || leader || (route && ride.route === route);
  if (!priorMatch && !(relatedTime && corroborated && reasons.length >= 3)) return null;
  const evidence = reasons.length;
  if (conflict) reasons.push("Разные организаторы");
  const attribution = (post.extraction?.trip as { attribution?: { sourceUsage?: string } })?.attribution;
  // Publication order can rank an already matched announcement, never establish a duplicate.
  const ownAnnouncement = !post.forwardedFrom && !forwarded &&
    attribution?.sourceUsage === "own_announcement" && ride.mode === "aggregator";
  const earlierMixed = ownAnnouncement && mode === "mixed" && post.postedAt < ride.postedAt;
  const mixedOrigin = earlierMixed && !ride.origin && post.attributionStatus === "resolved" &&
    Boolean(sameClub || leader || (route && route === ride.route));
  const promote = original || (ownAnnouncement && mode === "own_club") || mixedOrigin;
  if (earlierMixed) reasons.push("Собственный анонс смешанного канала раньше агрегатора");
  const differentLeaders = Array.isArray(leaders) && leaders.length && ride.leaders.length && !leader;
  if (differentLeaders) reasons.push("Разные ведущие");
  if (distance && !sameDistance) reasons.push("Разная дистанция");
  const exact = sameText && sameTime && place && (sameDistance || sameClub || leader);
  const automatic =
    (forwarded || exact) &&
    (!earlierMixed || mixedOrigin) &&
    !conflict &&
    !differentLeaders &&
    sameTime &&
    place &&
    (!distance || sameDistance) &&
    (post.attributionStatus !== "needs_review" || (!promote && (forwarded || sameClub))) &&
    !(promote && (ride.locked || (ride.club && !club))) &&
    !(club && !ride.club && !promote) &&
    ride.status !== "cancelled";
  return { reasons, promote, automatic, forwarded, exact, evidence };
}
