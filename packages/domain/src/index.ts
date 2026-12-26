export const tripStatuses = [
  "draft",
  "pending_review",
  "changes_requested",
  "rejected",
  "published",
  "cancelled",
  "finished",
] as const;
export type TripStatus = (typeof tripStatuses)[number];

export const tripModerationStatuses = [
  "draft",
  "pending_review",
  "changes_requested",
  "approved",
  "rejected",
] as const;
export type TripModerationStatus = (typeof tripModerationStatuses)[number];

export const participantStatuses = ["pending", "confirmed", "waitlisted", "cancelled"] as const;
export type ParticipantStatus = (typeof participantStatuses)[number];

export const difficultyLevels = ["beginner", "easy", "medium", "hard", "sport"] as const;
export type DifficultyLevel = (typeof difficultyLevels)[number];

export const paceTypes = ["relaxed", "steady", "fast", "training"] as const;
export type PaceType = (typeof paceTypes)[number];

export const userRoles = ["user", "admin"] as const;
export type UserRole = (typeof userRoles)[number];

export const organizerKinds = ["person", "club"] as const;
export type OrganizerKind = (typeof organizerKinds)[number];

export const organizerMembershipRoles = ["owner", "admin", "trip_organizer"] as const;
export type OrganizerMembershipRole = (typeof organizerMembershipRoles)[number];

export interface OrganizerCapabilities {
  canCreateTrip: boolean;
  canManageClub: boolean;
  canManageTeam: boolean;
  canTransferOwnership: boolean;
  canArchive: boolean;
}

/** Club permissions are computed from the current database membership, never from JWT claims. */
export function getOrganizerCapabilities(
  role: OrganizerMembershipRole,
  archived = false,
): OrganizerCapabilities {
  const isManager = role === "owner" || role === "admin";
  return {
    canCreateTrip: !archived,
    canManageClub: isManager && !archived,
    canManageTeam: isManager && !archived,
    canTransferOwnership: role === "owner" && !archived,
    canArchive: role === "owner" && !archived,
  };
}

export function canInviteClubRole(
  actorRole: OrganizerMembershipRole,
  invitedRole: "admin" | "trip_organizer" | "owner",
): boolean {
  if (invitedRole === "owner") return actorRole === "owner";
  if (invitedRole === "admin") return actorRole === "owner";
  return actorRole === "owner" || actorRole === "admin";
}

export function canRevokeClubRole(
  actorRole: OrganizerMembershipRole,
  targetRole: OrganizerMembershipRole,
): boolean {
  if (targetRole === "owner") return false;
  if (targetRole === "admin") return actorRole === "owner";
  return actorRole === "owner" || actorRole === "admin";
}

export interface OrganizerContext {
  organizer: {
    slug?: string;
    id: string;
    kind: "person" | "club";
    displayName: string;
    avatarUrl: string | null;
    bio: string | null;
    contactUrl: string | null;
    cityId: string | null;
    isVerified: boolean;
    archivedAt: string | null;
  };
  membershipRole: OrganizerMembershipRole;
  capabilities: OrganizerCapabilities;
}

export interface ClubInvitationPreview {
  id: string;
  kind: "club_membership" | "ownership_transfer";
  role: "owner" | "admin" | "trip_organizer";
  organizer: { id: string; displayName: string };
  status: InvitationStatus;
  expiresAt: string;
}

export interface CreateClubInput {
  displayName: string;
  bio?: string;
  cityId?: string;
  contactUrl?: string;
}

export interface ClubInvitationInput {
  role: "admin" | "trip_organizer";
  userId?: string;
  email?: string;
  telegramUsername?: string;
}

export interface ClubMember {
  id: string;
  role: OrganizerMembershipRole;
  status: MembershipStatus;
  createdAt: string;
  revokedAt: string | null;
  user: { id: string; name: string; email: string | null; telegramUsername: string | null };
}

export interface ClubAuditEvent {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  actorUserId: string | null;
  requestId: string | null;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export const tripLeaderRole = "trip_leader" as const;
export type OrganizerAccessRole = OrganizerMembershipRole | typeof tripLeaderRole;

export const membershipStatuses = ["active", "revoked"] as const;
export type MembershipStatus = (typeof membershipStatuses)[number];

export const invitationKinds = ["club_membership", "trip_leader", "ownership_transfer"] as const;
export type InvitationKind = (typeof invitationKinds)[number];

export const organizerInvitationRoles = [
  "owner",
  "admin",
  "trip_organizer",
  "trip_leader",
] as const;
export type OrganizerInvitationRole = (typeof organizerInvitationRoles)[number];

export const invitationStatuses = ["pending", "accepted", "revoked", "expired"] as const;
export type InvitationStatus = (typeof invitationStatuses)[number];

export const tripLeaderStatuses = ["pending", "active", "revoked"] as const;
export type TripLeaderStatus = (typeof tripLeaderStatuses)[number];

export const tripLeaderSources = ["native", "telegram_import", "manual"] as const;
export type TripLeaderSource = (typeof tripLeaderSources)[number];

export const externalIdentityProviders = [
  "telegram_user",
  "telegram_channel",
  "website",
  "vk",
] as const;
export type ExternalIdentityProvider = (typeof externalIdentityProviders)[number];

export const organizerAliasKinds = ["telegram_username", "display_name", "url"] as const;
export type OrganizerAliasKind = (typeof organizerAliasKinds)[number];

export const organizerClaimMethods = [
  "telegram_chat_member",
  "verification_code",
  "manual",
] as const;
export type OrganizerClaimMethod = (typeof organizerClaimMethods)[number];

export const claimStatuses = ["pending", "approved", "rejected", "cancelled"] as const;
export type ClaimStatus = (typeof claimStatuses)[number];

export interface OrganizerClaimRequest {
  id: string;
  organizer: { id: string; slug?: string; displayName: string; kind: "person" | "club" };
  method: OrganizerClaimMethod;
  status: ClaimStatus;
  provider: string | null;
  externalId: string | null;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
  decisionComment: string | null;
}

export interface AdminOrganizerClaimRequest extends OrganizerClaimRequest {
  requester: { id: string; name: string };
  evidence: Record<string, unknown>;
}

export interface OrganizerClaimVerification {
  request: OrganizerClaimRequest;
  outcome: "approved" | "pending" | "access_requested";
}

export const importSourceAttributionModes = ["own_club", "mixed", "aggregator"] as const;
export type ImportSourceAttributionMode = (typeof importSourceAttributionModes)[number];

export const attributionStatuses = ["resolved", "needs_review", "unknown"] as const;
export type AttributionStatus = (typeof attributionStatuses)[number];

export const tripManagementModes = ["platform", "organizer"] as const;
export type TripManagementMode = (typeof tripManagementModes)[number];

export const sourceSyncModes = ["automatic", "compare", "locked"] as const;
export type SourceSyncMode = (typeof sourceSyncModes)[number];

export interface ResolutionCandidate {
  organizerId: string;
  displayName: string;
  matchedBy: "external_identity" | "alias" | "name_city" | "source_default";
  evidence: string;
}

export interface ImportedLeaderResolution {
  personOrganizerId: string;
  isPrimary: boolean;
}

export interface OrganizerResolution {
  status: AttributionStatus;
  /**
   * Always set: the chain in PRD 13.5 ends at the source channel's own club candidate.
   * `status` carries the doubt, not an empty organizer.
   */
  organizerId: string;
  leaderPersonOrganizerIds: string[];
  leaders: ImportedLeaderResolution[];
  candidates: ResolutionCandidate[];
  reasons: string[];
  algorithmVersion: string;
}

export interface AuthenticatedUser {
  id: string;
  role: UserRole;
  phone?: string;
  phoneVerified: boolean;
  email?: string;
  emailVerified?: boolean;
  telegram?: string;
  telegramVerified?: boolean;
}

export function canJoinTrips(user: AuthenticatedUser | null): boolean {
  return user !== null;
}

export function canCreateTrips(user: AuthenticatedUser | null): boolean {
  return user?.role === "admin" || user?.telegramVerified === true;
}

export const unpavedSurfaceDetails = [
  "hardpack",
  "gravel",
  "crushed_stone",
  "sand",
  "forest_trails",
  "mud",
  "concrete_slabs",
] as const;
export type UnpavedSurfaceDetail = (typeof unpavedSurfaceDetails)[number];

export const registrationModes = ["automatic", "manual"] as const;
export type RegistrationMode = (typeof registrationModes)[number];

/** Where a trip came from: created on the site or imported from a Telegram channel post. */
export const tripSources = ["native", "telegram_import"] as const;
export type TripSource = (typeof tripSources)[number];

/** Imported trips send riders to the organizer's own sign-up instead of the site. */
/** The public archive starts at the scheduled start, even before the finish job runs. */
export function isPastTrip(
  trip: { status: TripStatus; startAt: Date } | Pick<TripSummary, "status" | "startDateTime">,
  now = Date.now(),
): boolean {
  const start = "startAt" in trip ? trip.startAt : new Date(trip.startDateTime);
  return trip.status === "finished" || start.getTime() <= now;
}

export function canRegisterOnSite(trip: Pick<TripSummary, "source">): boolean {
  return trip.source === "native";
}

const cyrillicTransliteration: Record<string, string> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "yo",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};

export function isOrganizerSlug(value: string): boolean {
  return value !== "me" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) &&
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value);
}

export function slugifyTripTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/№/g, "")
    .split("")
    .map((character) => cyrillicTransliteration[character] ?? character)
    .join("")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72)
    .replace(/-+$/g, "");
}

export interface City {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  centerLat: number | null;
  centerLng: number | null;
}

export interface TripSummary {
  id: string;
  slug: string;
  title: string;
  cityId: string;
  city: string;
  organizerId: string | null;
  organizerSlug?: string;
  startDateTime: string;
  startLocationName: string;
  /** Null only for imported trips whose post did not state it ("Не указано"). */
  distanceKm: number | null;
  difficulty: DifficultyLevel | null;
  pace: PaceType;
  asphaltPercent: number | null;
  unpavedPercent: number | null;
  unpavedSurfaceDetails: UnpavedSurfaceDetail[];
  source: TripSource;
  /** The Telegram post an imported trip was created from. */
  sourceUrl: string | null;
  /** Where riders sign up for an imported trip (organizer chat, contact or the post). */
  externalRegistrationUrl: string | null;
  status: TripStatus;
  moderationStatus: TripModerationStatus;
  moderationComment: string | null;
  hasPendingRevision: boolean;
  capacity: number | null;
  confirmedParticipants: number;
  coverImage: string | null;
}

export interface TripParticipant {
  id: string;
  status: ParticipantStatus;
  userId: string;
  name: string;
  /**
   * Contacts come from the participant's profile and are present only for the trip
   * organizer, admins and the participant themselves.
   */
  telegramUsername?: string | null;
  phone?: string | null;
  email?: string | null;
}

export interface TripWaitlistEntry {
  id: string;
  position: number;
  userId: string;
  name?: string;
  promotedAt: string | null;
}

export interface TripUpdate {
  id: string;
  title: string;
  body: string;
  createdAt: string;
}

export interface TripLeader {
  id: string;
  personOrganizerSlug?: string;
  personOrganizerId: string;
  displayName: string;
  avatarUrl: string | null;
  isPrimary: boolean;
  isPublic: boolean;
  canManage: boolean;
  status: TripLeaderStatus;
  acceptedAt: string | null;
}

export interface LeadingTrip extends TripLeader {
  trip: TripSummary;
}

export interface CreateTripLeaderInput {
  userId?: string;
  telegramUsername?: string;
  isPrimary?: boolean;
  isPublic?: boolean;
  canManage?: boolean;
}

export interface UpdateTripLeaderInput {
  isPrimary?: boolean;
  isPublic?: boolean;
  canManage?: boolean;
}

export interface TripLeaderInvitationPreview {
  id: string;
  kind: "trip_leader";
  role: "trip_leader";
  organizer: { id: string; displayName: string };
  trip: { id: string; title: string };
  status: InvitationStatus;
  expiresAt: string;
}

export type InvitationPreview = ClubInvitationPreview | TripLeaderInvitationPreview;

export interface TripOrganizer {
  slug?: string;
  id: string;
  displayName: string;
  isVerified: boolean;
  /**
   * "channel" is legacy: imported trips are attributed to a club or a person, and the channel
   * they came from is `TripDetail.importSource`, shown to admins only.
   */
  kind: "person" | "channel" | "club";
  contactUrl: string | null;
  /** The Telegram username an imported post gave; only in the admin moderation queue. */
  telegramUsername?: string | null;
}

export const clubActivityKinds = ["view", "registration", "source", "offer"] as const;
export type ClubActivityKind = (typeof clubActivityKinds)[number];

export type ClubImportDecision = "managed" | "protected" | "review" | "duplicate" | "inactive" | "paused"
  | "other_source" | "unverified" | "attribution" | "repost" | "unknown" | "eligible";

export interface ClubImportOverview {
  trips: Array<{ tripId: string; decision: ClubImportDecision; mode: SourceSyncMode; canSync: boolean; hasRevision: boolean;
    canTransfer: boolean; canAutoPublish: boolean; reviewReason: ClubImportDecision | "missing_snapshot" | "not_connected" | null }>;
  channels: Array<{
    configurableSourceId: string | null;
    publicationMode: "auto" | "review" | "manual" | null;
    revision: number | null;
    handle: string;
    verified: boolean;
    state: "paused" | "scheduler_disabled" | "error" | "waiting" | "running" | "unlinked";
    lastRunAt: string | null;
  }>;
  activity?: ClubActivitySummary;
}

export interface ClubActivitySummary {
  since: string;
  published: number;
  views: number;
  registrationClicks: number;
}

export const organizerBioMaxLength = 500;

/**
 * The organizer page anyone can open, signed in or not. It deliberately carries no
 * contacts: riders reach the organizer by joining one of the trips.
 */
export interface OrganizerProfile {
  slug?: string;
  id: string;
  kind: "person" | "channel" | "club";
  displayName: string;
  avatarUrl: string | null;
  city: string | null;
  bio: string | null;
  isVerified: boolean;
  /**
   * Created by the importer from a post's Telegram username; its owner takes it over
   * by signing in with that Telegram account.
   */
  isClaimable: boolean;
  accessUnavailable?: boolean;
  canVerifyTelegram?: boolean;
  activity?: ClubActivitySummary;
  organizingSince: string;
  completedTripsCount: number;
  upcomingTrips: TripSummary[];
  /** The latest completed trips; their pages are not public, so they are listed without links. */
  pastTrips: TripSummary[];
}

export interface UpdateOrganizerProfileInput {
  bio: string;
}

export interface TripViewerCapabilities {
  canViewPrivate?: boolean;
  canEditTrip: boolean;
  canManageParticipants: boolean;
  canManageLeaders: boolean;
  canExportParticipants: boolean;
  canTakeOver?: boolean;
}

/**
 * The Telegram channel an imported announcement came from. Admin-only: riders get the post
 * link, while the channel is never presented as the trip's organizer.
 */
export interface TripImportSource {
  handle: string;
  title: string;
  url: string;
}

/**
 * Where an option came from: a place inside the post's extraction ("person:2"), or a profile
 * the trip already uses ("profile:<uuid>") so an untouched save never drops an assignment.
 */
export type AttributionOptionRef =
  | `${"organization" | "person" | "contact"}:${number}`
  | `profile:${string}`;

/**
 * One club, person or contact the post names. Contacts are offered too, but marked: the
 * importer never promotes them on its own, a moderator may do it deliberately.
 */
export interface AttributionOption {
  organizerSlug?: string;
  ref: AttributionOptionRef;
  kind: "club" | "person";
  displayName: string;
  telegram: string | null;
  role: string;
  isContact: boolean;
  /** The profile this option already matches, when the site knows it. */
  organizerId: string | null;
}

/** Admin-only editor of an imported trip's acting parties, built from the post extraction. */
export interface ImportRegistry {
  trips: {
    id: string;
    title: string;
    startAt: string;
    status: TripStatus;
    organizerId: string | null;
    organizer: string | null;
    leaders: string[];
    attribution: AttributionStatus;
    reasons: string[];
    sourceUrl: string | null;
    pending: boolean;
    managed: boolean;
    missingPost: boolean;
  }[];
  profiles: {
    id: string;
    slug: string;
    name: string;
    kind: "club" | "person";
    claimed: boolean;
    handle: string | null;
    trips: number;
    leads: number;
    requests: number;
    city: string | null;
  }[];
}

export interface RegistryReview {
  trip: TripDetail;
  text: string | null;
  reasons: string[];
}

export interface TripAttributionEditor {
  version?: string;
  postId: string;
  status: AttributionStatus;
  reviewedAt: string | null;
  options: AttributionOption[];
  registrationUrls: { url: string; label: string | null }[];
}

/** A moderator's correction of who the post actually names. Omitted fields stay as they are. */
export interface ManualAttributionInput {
  version?: string;
  organizerRef?: AttributionOptionRef | null;
  leaderRefs?: AttributionOptionRef[];
  primaryLeaderRef?: AttributionOptionRef | null;
  registrationUrl?: string | null;
}

export interface SourceRevisionPreview {
  restore?: boolean;
  blocked?: "extraction" | "moderation";
  version: string;
  kind: "trip" | "cancellation" | "unrecognized";
  changes: { field: string; group: string; conflict: boolean; clearsValue: boolean; label: string; before: string | null; after: string | null }[];
  canApply: boolean;
}

export interface TripDetail extends TripSummary {
  viewerCapabilities: TripViewerCapabilities;
  managementMode: TripManagementMode;
  sourceSyncMode: SourceSyncMode;
  hasSourceRevision: boolean;
  /** Present only in the admin moderation queue. */
  secondaryPostUrls?: string[];
  importSource?: TripImportSource | null;
  /** Present only in the admin moderation queue, for imported trips with a parsed post. */
  attributionEditor?: TripAttributionEditor | null;
  description: string;
  /**
   * Legacy mirror of `organizer`, kept until the contract migration. Both carry the profile
   * the attribution chain picked (PRD 13.5); the source channel is `importSource`.
   */
  importedOrganizer: TripOrganizer | null;
  startLat: number | null;
  startLng: number | null;
  paceMin: number | null;
  paceMax: number | null;
  routeDescription: string | null;
  equipmentRequirements: string | null;
  rules: string | null;
  routeGpxFileName: string | null;
  routeGpxDownloadUrl: string | null;
  registrationMode: RegistrationMode;
  organizer: TripOrganizer | null;
  leaders: TripLeader[];
  participants: TripParticipant[];
  waitlist: TripWaitlistEntry[];
  updates: TripUpdate[];
}

export interface CreateTripInput {
  title: string;
  description: string;
  startAt: string;
  startLocationName: string;
  startLat?: number;
  startLng?: number;
  distanceKm: number;
  paceMin?: number;
  paceMax?: number;
  difficulty: DifficultyLevel;
  asphaltPercent: number;
  unpavedPercent: number;
  unpavedSurfaceDetails?: UnpavedSurfaceDetail[];
  routeDescription?: string;
  equipmentRequirements?: string;
  rules?: string;
  maxParticipants?: number | null;
  registrationMode?: RegistrationMode;
  coverImage?: string;
  /** Omit for the actor's personal organizer profile; a club requires an active membership. */
  organizerId?: string;
  cityId: string;
}

/** Imported trips may keep distance, difficulty and surface empty ("Не указано"). */
export type UpdateTripInput = Omit<
  CreateTripInput,
  "organizerId" | "distanceKm" | "difficulty" | "asphaltPercent" | "unpavedPercent"
> & {
  distanceKm: number | null;
  difficulty: DifficultyLevel | null;
  asphaltPercent: number | null;
  unpavedPercent: number | null;
};

export interface TripFilters {
  city?: string;
  difficulty?: DifficultyLevel;
  dateFrom?: string;
  dateTo?: string;
}

export interface CreateParticipantInput {
  comment?: string;
}

export function hasAvailablePlaces(
  trip: Pick<TripSummary, "capacity" | "confirmedParticipants">
): boolean {
  return trip.capacity === null || trip.confirmedParticipants < trip.capacity;
}

export const importedPostStatuses = ["imported", "skipped", "error"] as const;
export type ImportedPostStatus = (typeof importedPostStatuses)[number];

/** A Telegram post the importer has seen, for the admin import log. */
export interface ImportedPostSummary {
  id: string;
  messageId: number;
  url: string;
  postedAt: string;
  excerpt: string;
  kind: string | null;
  status: ImportedPostStatus;
  skipReason: string | null;
  tripId: string | null;
  tripSlug: string | null;
  tripTitle: string | null;
  extractedAt: string | null;
}

export interface ImportedPostAttribution {
  id: string;
  url: string;
  tripId: string;
  status: AttributionStatus;
  organizerId: string | null;
  organizerName: string | null;
  resolution: OrganizerResolution | null;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  sourceRevision: Record<string, unknown> | null;
  sourceRevisionReceivedAt: string | null;
}

export interface ImportSourceInput {
  handle: string;
  title: string;
  cityId: string;
  attributionMode: ImportSourceAttributionMode;
  defaultOrganizerId: string | null;
  intervalMinutes: number | null;
  enabled: boolean;
}

export interface ImportSourceOptions {
  clubs: { id: string; name: string; city: string | null; handle: string | null }[];
  intervalMinutes: number;
  schedulerEnabled: boolean;
}

export interface ImportPreviewPost {
  url: string;
  excerpt: string;
  result: string;
}

export interface ImportSourceSummary {
  version: string;
  cityId: string;
  attributionMode: ImportSourceAttributionMode;
  defaultOrganizerId: string | null;
  clubName: string | null;
  intervalMinutes: number | null;
  id: string;
  handle: string;
  title: string;
  city: string;
  enabled: boolean;
  lastRunAt: string | null;
  lastError: string | null;
  recentPosts: ImportedPostSummary[];
}

export interface ImportRunResult {
  created: number;
  updated: number;
  cancelled: number;
  skipped: number;
  unchanged: number;
  errors: number;
  /** The run was skipped because another run of the same source is in progress. */
  alreadyRunning?: boolean;
}

export interface DuplicateReview {
  id: string;
  version: string;
  reasons: string[];
  canPromote: boolean;
  title: string;
  startAt: string;
  location: string;
  url: string;
  organizer: string | null;
  distance: string | null;
  incomingDistance: string | null;
  leaders: string[];
  incomingLeaders: string[];
  incomingTitle: string;
  incomingStart: string;
  incomingLocation: string;
  incomingUrl: string;
  incomingOrganizer: string | null;
}

export const analyticsPeriods = [1, 7, 30, 90] as const;
export type AnalyticsPeriod = (typeof analyticsPeriods)[number];

export interface AnalyticsCounts {
  users: number;
  active: number;
  published: number;
  imported: number;
  applications: number;
  cancellations: number;
  views: number;
  clicks: number;
}

export interface AnalyticsRank {
  id: string;
  name: string;
  published: number;
  applications: number;
  participants: number;
  views: number;
  clicks: number;
  previousApplications: number;
  previousClicks: number;
}

export interface AdminAnalytics {
  totalUsers: number;
  occupancy: number | null;
  limitedTrips: number;
  current: AnalyticsCounts;
  previous: AnalyticsCounts;
  daily: (AnalyticsCounts & { date: string })[];
  rankings: Record<"trips" | "organizers" | "clubs" | "cities" | "channels", AnalyticsRank[]>;
}
