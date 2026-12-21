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

function routeKey(value: string) {
  // Komoot shares include per-user tracking parameters. Other providers may encode
  // the actual route in the query or fragment, so keep those intact.
  const tour = value.match(/^https?:\/\/(?:www\.)?komoot\.com\/tour\/(\d+)\/?(?:[?#].*)?$/i);
  return tour ? "komoot:" + tour[1] : value;
}

function locationKey(value: string) {
  return normalized(value).replace(/(^|\s)д([1-4])(?=\s|$)/gu, "$1d$2");
}

// Ignore standalone editorial lines, never an arbitrary differing paragraph.
// In particular keep group numbers, distances, pace and route details in the body.
function announcementBody(text: string, posts: Set<string | undefined>) {
  let credit = "";
  const tokens: string[] = [];
  const links: string[] = [];
  for (const line of text.split("\n")) {
    const clean = words(plain(line)).join(" ");
    if (/^(?:канал|чат) t me \w+$/u.test(clean)) continue;
    if (/^(?:обсуждение|(?:все )?подробности) в чате$/u.test(clean)) continue;
    if (/^поддержать [а-яё ]{1,60}донатом$/u.test(clean)) continue;
    if (!tokens.length && /^\w+(?: \d+)? by \w+$/u.test(clean)) {
      credit = clean;
      continue;
    }
    if (!tokens.length && clean === "анонс в последнюю минуту") continue;
    for (const url of line.match(/https?:\/\/[^\s)]+/gi) ?? []) {
      const key = messageKey(url);
      if (!key || !posts.has(key)) links.push(routeKey(url));
    }
    if (clean) tokens.push(clean);
  }
  const body = tokens
    .join(" ")
    .replace(
      /^\d{1,2} (?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря) \d{1,2} \d{2} /u,
      ""
    );
  return { body, credit, links: links.join(" ") };
}

function matchingBody(left: { text: string; url: string }, right: { text: string; url: string }) {
  const posts = new Set([messageKey(left.url), messageKey(right.url)]);
  const a = announcementBody(left.text, posts);
  const b = announcementBody(right.text, posts);
  // A changed GPX or registration link can be the only difference between parallel groups.
  if (a.credit && b.credit && a.credit !== b.credit) return false;
  return a.body === b.body && a.links === b.links && new Set(a.body.split(" ")).size >= 20;
}

function seriesNumber(title: string) {
  return normalized(title).match(/(?:[№#]|группа|заезд|волна)\s*(\d+)(?!\d)/u)?.[1];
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
  paceMin?: number | null;
  paceMax?: number | null;
  title: string;
  club: string | null;
  organizerKind?: string;
  sourceUsage?: string;
  attributionStatus?: string;
  provisional?: boolean;
  leaders: string[];
  mode: string;
  locked: boolean;
  status: string;
  route: string | null;
}

export function matchRide(
  post: Pick<
    ImportedPostEntity,
    | "text"
    | "url"
    | "postedAt"
    | "organizerResolution"
    | "attributionStatus"
    | "extraction"
    | "forwardedFrom"
  >,
  fields: ImportedTripFields,
  ride: ExistingRide,
  mode: string,
  incomingKind?: string
) {
  const origin = messageKey(post.forwardedFrom?.url);
  const oldOrigin = messageKey(ride.origin);
  const original = Boolean(oldOrigin && oldOrigin === messageKey(post.url));
  const forwarded =
    original || Boolean(origin && (origin === messageKey(ride.url) || origin === oldOrigin));
  const sameText = normalized(post.text) === normalized(ride.text);
  const sameTime = +ride.start === +fields.startAt;
  const place = locationKey(ride.location) === locationKey(fields.startLocationName);
  const distance = fields.distanceKm != null && ride.distance != null;
  const sameDistance = distance && Number(ride.distance) === fields.distanceKm;
  const reasonsFromPost = post.organizerResolution?.reasons;
  const provisional =
    Array.isArray(reasonsFromPost) &&
    reasonsFromPost.includes("aggregator_organizer_requires_review");
  const club =
    post.attributionStatus === "resolved" || provisional
      ? post.organizerResolution?.organizerId
      : null;
  const conflict = Boolean(club && ride.club && club !== ride.club);
  const sameClub = club && club === ride.club;
  const leaders = post.organizerResolution?.leaderPersonOrganizerIds;
  const leader = Array.isArray(leaders) && leaders.some((id) => ride.leaders.includes(id));
  const route = (post.extraction?.trip as { routeUrl?: string })?.routeUrl;
  const sameRoute = Boolean(route && ride.route && routeKey(ride.route) === routeKey(route));
  const reasons: string[] = [];
  if (forwarded) reasons.push("Пересылка исходного сообщения");
  if (sameText) reasons.push("Совпадает текст");
  if (sameTime) reasons.push("Время");
  if (place) reasons.push("Место старта");
  if (sameDistance) reasons.push("Дистанция");
  if (sameClub) reasons.push("Организатор");
  if (leader) reasons.push("Ведущий");
  if (sameRoute) reasons.push("Маршрут");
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
  const priorMatch =
    forwarded || (sameText && sameTime) || (reasons.length >= 3 && (sameTime || place));
  if (twoTimes) reasons.push("Время сбора и старта");
  if (copied) reasons.push("Совпадают фрагменты анонса");
  if (titleOverlap) reasons.push("Похожие названия");
  // Overlap alone is enough only for review. Automatic linkage requires stronger evidence below.
  const corroborated = place || sameClub || leader || sameRoute;
  if (!priorMatch && !(relatedTime && corroborated && reasons.length >= 3)) return null;
  const evidence = reasons.length;

  const attribution = (post.extraction?.trip as { attribution?: { sourceUsage?: string } })
    ?.attribution;
  // Publication order can rank an already matched announcement, never establish a duplicate.
  const ownAnnouncement =
    !post.forwardedFrom &&
    !forwarded &&
    attribution?.sourceUsage === "own_announcement" &&
    ride.mode === "aggregator";
  const earlierMixed = ownAnnouncement && mode === "mixed" && post.postedAt < ride.postedAt;
  const mixedOrigin =
    earlierMixed &&
    !ride.origin &&
    post.attributionStatus === "resolved" &&
    Boolean(sameClub || leader || sameRoute);
  const promote = original || (ownAnnouncement && mode === "own_club") || mixedOrigin;
  if (earlierMixed) reasons.push("Собственный анонс смешанного канала раньше агрегатора");
  const differentLeaders =
    Array.isArray(leaders) && leaders.length && ride.leaders.length && !leader;
  if (differentLeaders) reasons.push("Разные ведущие");
  if (distance && !sameDistance) reasons.push("Разная дистанция");
  const differentPace =
    (ride.paceMax != null && fields.paceMin != null && ride.paceMax < fields.paceMin) ||
    (fields.paceMax != null && ride.paceMin != null && fields.paceMax < ride.paceMin);
  if (differentPace) reasons.push("Несовместимый темп");
  const exact = sameText && sameTime && place && (sameDistance || sameClub || leader);
  const directFirst =
    mode === "aggregator" &&
    !ride.origin &&
    ride.sourceUsage === "own_announcement" &&
    ride.attributionStatus === "resolved" &&
    (ride.mode === "own_club" ||
      (ride.mode === "mixed" &&
        ride.postedAt < post.postedAt &&
        (sameClub || leader || sameRoute)));
  const directIncoming = promote && ownAnnouncement && post.attributionStatus === "resolved";
  const directPair =
    (directIncoming || directFirst) && !ride.locked && !ride.origin && !post.forwardedFrom;
  const strongCopy =
    directPair &&
    sameTime &&
    place &&
    (sameDistance || sameRoute) &&
    (sameText || copied) &&
    matchingBody(post, ride);
  const number = seriesNumber(fields.title);
  const oldNumber = seriesNumber(ride.title);
  const differentNumbers = number && oldNumber && number !== oldNumber;
  if (differentNumbers) reasons.push("Разные номера заезда");
  // A club's explicit leader can be mistaken for the organizer by an aggregator.
  // Never apply that exception to two clubs, a contact, or a moderator's assignment.
  const aggregatorPerson = directIncoming ? ride.club : club;
  const sharedLeader =
    typeof aggregatorPerson === "string" &&
    Array.isArray(leaders) &&
    leaders.includes(aggregatorPerson) &&
    ride.leaders.includes(aggregatorPerson);
  const leaderAsOrganizer =
    conflict &&
    strongCopy &&
    sharedLeader &&
    (directIncoming
      ? incomingKind === "club" && ride.organizerKind === "person" && ride.provisional
      : ride.organizerKind === "club" && incomingKind === "person" && provisional);
  if (conflict)
    reasons.push(
      leaderAsOrganizer ? "Агрегатор указал ведущего вместо клуба" : "Разные организаторы"
    );
  if (strongCopy && !sameText) reasons.push("Совпадает основной текст анонса");
  if (route && ride.route && !sameRoute) reasons.push("Разные маршруты");
  const safeSecondary =
    !promote &&
    (forwarded ||
      sameClub ||
      leaderAsOrganizer ||
      (strongCopy &&
        !club &&
        Array.isArray(reasonsFromPost) &&
        reasonsFromPost.includes("no_explicit_organizer")));
  const automatic =
    (forwarded || exact || strongCopy) &&
    !differentNumbers &&
    !differentPace &&
    !(route && ride.route && !sameRoute) &&
    (!earlierMixed || mixedOrigin) &&
    (!conflict || leaderAsOrganizer) &&
    !differentLeaders &&
    sameTime &&
    place &&
    (!distance || sameDistance) &&
    (post.attributionStatus !== "needs_review" || safeSecondary) &&
    !(promote && (ride.locked || (ride.club && !club))) &&
    !(club && !ride.club && !promote) &&
    ride.status !== "cancelled";
  return { reasons, promote, automatic, forwarded, exact, evidence };
}
