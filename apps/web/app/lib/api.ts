import { isOrganizerSlug } from "@biketrips/domain";
import { ApiClientError, BikeTripsApiClient } from "@biketrips/api-client";
import jwt from "jsonwebtoken";
import { cookies } from "next/headers";
import { cache } from "react";
import type {
  AnalyticsPeriod,
  AdminOrganizerClaimRequest,
  ClaimStatus,
  ClubAuditEvent,
  SourceSyncMode,
  ClubInvitationInput,
  ClubInvitationPreview,
  InvitationPreview,
  ClubMember,
  CreateClubInput,
  CreateTripLeaderInput,
  UpdateTripLeaderInput,
  TripLeader,
  TripLeaderInvitationPreview,
  ManualAttributionInput,
  ImportRunResult,
  ImportSourceSummary,
  ImportSourceInput,
  LeadingTrip,
  OrganizerClaimRequest,
  OrganizerClaimVerification,
  OrganizerContext,
  AuthenticatedUser,
  City,
  CreateTripInput,
  OrganizerProfile,
  ParticipantStatus,
  TripDetail,
  TripFilters,
  TripParticipant,
  TripSummary,
  UpdateTripInput,
} from "@biketrips/domain";

import { getServerApiUrl } from "./server-api-url";

const apiUrl = getServerApiUrl();
const organizerToken = process.env.BIKETRIPS_ORGANIZER_TOKEN;
const authCookieName = "biketrips_session";

async function getAuthToken(): Promise<string | undefined> {
  const cookieStore = await cookies();
  return cookieStore.get(authCookieName)?.value ?? organizerToken;
}

async function getSessionAuthToken(): Promise<string | undefined> {
  const cookieStore = await cookies();
  return cookieStore.get(authCookieName)?.value;
}

async function createClient(options: { requireUserSession?: boolean } = {}): Promise<BikeTripsApiClient> {
  return new BikeTripsApiClient({
    baseUrl: apiUrl,
    authToken: options.requireUserSession ? await getSessionAuthToken() : await getAuthToken(),
    fetcher: (input, init) => fetch(input, { ...init, cache: "no-store" }),
  });
}

export interface DataResult<TData> {
  data: TData;
  source: "api" | "not_found" | "unavailable";
  error?: string;
}

export interface CurrentUser extends AuthenticatedUser {
  name: string;
  phone: string;
  telegram: string;
  email: string;
  telegramVerified: boolean;
  emailVerified: boolean;
  cityId: string;
  city: string;
}

type SessionPayload = jwt.JwtPayload & { sub: string; role: AuthenticatedUser["role"] };

function verifySessionToken(token: string): SessionPayload | null {
  try {
    const payload = jwt.verify(
      token,
      process.env.JWT_SECRET ?? "local-development-secret",
    );

    if (
      typeof payload === "string" ||
      typeof payload.sub !== "string" ||
      (payload.role !== "user" && payload.role !== "admin")
    ) {
      return null;
    }

    return payload as SessionPayload;
  } catch {
    return null;
  }
}

// Cheap local check (no API call) for UI that only needs the signed-in state and role (e.g. admin links).
export async function getSessionRole(): Promise<AuthenticatedUser["role"] | null> {
  const token = await getSessionAuthToken();
  return token === undefined ? null : verifySessionToken(token)?.role ?? null;
}

// Cached per request: layouts, metadata and pages can all ask without repeating the API call.
export const getCurrentUser = cache(async (): Promise<CurrentUser | null> => {
  const token = await getSessionAuthToken();

  if (!token) return null;

  const payload = verifySessionToken(token);

  if (!payload) return null;

  try {

    const sessionUser: CurrentUser = {
      id: payload.sub,
      name: typeof payload.name === "string" ? payload.name : "Пользователь",
      role: payload.role,
      phoneVerified: payload.phoneVerified === true,
      phone: typeof payload.phone === "string" ? payload.phone : "",
      telegram: typeof payload.telegram === "string" ? payload.telegram : "",
      email: typeof payload.email === "string" ? payload.email : "",
      telegramVerified: payload.telegramVerified === true,
      emailVerified: payload.emailVerified === true,
      cityId: typeof payload.cityId === "string" ? payload.cityId : "",
      city: typeof payload.city === "string" ? payload.city : "",
    };

    const databaseResponse = await fetch(`${apiUrl}/users/${encodeURIComponent(payload.sub)}`, {
      headers: { authorization: `Bearer ${token}` },
      cache: "no-store",
    }).catch(() => null);

    if (!databaseResponse?.ok) return sessionUser;

    const databaseUser = await databaseResponse.json() as {
      name: string;
      email: string | null;
      emailVerifiedAt: string | null;
      phoneNumber: string | null;
      phoneVerifiedAt: string | null;
      telegramUsername?: string | null;
      cityId: string | null;
      city: { name: string } | null;
      telegramAccounts?: Array<{ username: string | null }>;
    };
    const verifiedTelegram = databaseUser.telegramAccounts?.find((account) => account.username)?.username ?? "";
    return {
      ...sessionUser,
      name: databaseUser.name,
      email: databaseUser.email ?? "",
      emailVerified: databaseUser.emailVerifiedAt !== null,
      phone: databaseUser.phoneNumber ?? "",
      phoneVerified: databaseUser.phoneVerifiedAt !== null,
      telegram: verifiedTelegram || databaseUser.telegramUsername || sessionUser.telegram,
      telegramVerified: Boolean(verifiedTelegram) || sessionUser.telegramVerified,
      cityId: databaseUser.cityId ?? "",
      city: databaseUser.city?.name ?? "",
    };
  } catch {
    return null;
  }
});

// Public reads use the Next data cache. If background revalidation fails, Next can serve
// the last good response instead of turning a temporary API outage into an empty SEO page.
function createPublicClient(revalidate: number, tags: string[] = []): BikeTripsApiClient {
  return new BikeTripsApiClient({
    baseUrl: apiUrl,
    fetcher: (input, init) => fetch(input, { ...init, next: { revalidate, tags } }),
  });
}

// Anonymous read for crawlers and sitemap: errors must not silently remove every URL.
export async function getPublicTrips(): Promise<DataResult<TripSummary[]>> {
  const client = createPublicClient(60, ["public-trips"]);
  return { data: await client.listTrips(), source: "api" };
}

// Cities rarely change and are the same for everyone, so they are fetched anonymously and cached.
export async function getCities(): Promise<DataResult<City[]>> {
  try {
    const client = createPublicClient(3600, ["cities"]);
    const cities = await client.listCities();
    return { data: cities, source: "api" };
  } catch (error) {
    return { data: [], source: "unavailable", error: getErrorMessage(error) };
  }
}

// Cached per request so generateMetadata and the page share one API call. Private owner
// views stay uncached; anonymous event pages use the short-lived public data cache.
export const getTrip = cache(async (slugOrId: string): Promise<DataResult<TripDetail | null>> => {
  try {
    const token = await getSessionAuthToken();
    const client = token
      ? await createClient({ requireUserSession: true })
      : createPublicClient(60, ["public-trips"]);
    const trip = await client.getTrip(slugOrId);
    return { data: trip, source: "api" };
  } catch (error) {
    if (error instanceof ApiClientError && error.status === 404) {
      return { data: null, source: "not_found" };
    }
    return { data: null, source: "unavailable", error: getErrorMessage(error) };
  }
});

export async function getTripFeed(filters: TripFilters = {}): Promise<DataResult<TripDetail[]>> {
  const client = createPublicClient(60, ["public-trips"]);
  return { data: await client.listTripFeed(filters), source: "api" };
}

export async function getMyTrips(): Promise<DataResult<TripDetail[]>> {
  try {
    const client = await createClient({ requireUserSession: true });
    return { data: await client.listMyTrips(), source: "api" };
  } catch (error) {
    return { data: [], source: "unavailable", error: getErrorMessage(error) };
  }
}

export async function createTrip(input: CreateTripInput): Promise<TripDetail> {
  const client = await createClient({ requireUserSession: true });
  return client.createTrip(input);
}

export async function createTripWithRouteFile(
  input: CreateTripInput,
  routeFile: File | undefined,
  coverImageFile?: File,
): Promise<TripDetail> {
  const client = await createClient({ requireUserSession: true });
  return client.createTripWithRouteFile(input, routeFile, coverImageFile);
}

export async function updateTrip(tripId: string, input: UpdateTripInput): Promise<TripDetail> {
  const client = await createClient({ requireUserSession: true });
  return client.updateTrip(tripId, input);
}

export async function getTripLeaders(tripId: string): Promise<TripLeader[]> {
  return (await createClient({ requireUserSession: true })).listTripLeaders(tripId, true);
}

export async function inviteTripLeader(tripId: string, input: CreateTripLeaderInput): Promise<TripLeaderInvitationPreview & { token: string }> {
  return (await createClient({ requireUserSession: true })).inviteTripLeader(tripId, input);
}

export async function updateTripLeader(tripId: string, leaderId: string, input: UpdateTripLeaderInput): Promise<TripLeader> {
  return (await createClient({ requireUserSession: true })).updateTripLeader(tripId, leaderId, input);
}

export async function revokeTripLeader(tripId: string, leaderId: string): Promise<TripLeader> {
  return (await createClient({ requireUserSession: true })).revokeTripLeader(tripId, leaderId);
}

export async function updateTripWithRouteFile(
  tripId: string,
  input: UpdateTripInput,
  options: { routeFile?: File; coverImageFile?: File; removeRouteFile?: boolean },
): Promise<TripDetail> {
  const client = await createClient({ requireUserSession: true });
  return client.updateTripWithRouteFile(tripId, input, options);
}

/** Contacts are taken from the signed-in user's profile, so only the session is sent. */
export async function joinTrip(tripId: string): Promise<TripParticipant> {
  const client = await createClient({ requireUserSession: true });
  return client.joinTrip(tripId);
}

export async function cancelParticipation(tripId: string): Promise<TripParticipant> {
  const client = await createClient({ requireUserSession: true });
  return client.cancelParticipation(tripId);
}

export async function updateTripStatus(
  tripId: string,
  action: "publish" | "cancel" | "finish"
): Promise<TripDetail> {
  const client = await createClient({ requireUserSession: true });

  if (action === "publish") return client.publishTrip(tripId);
  if (action === "cancel") return client.cancelTrip(tripId);

  return client.finishTrip(tripId);
}

export async function submitTripForReview(tripId: string): Promise<TripDetail> {
  const client = await createClient({ requireUserSession: true });
  return client.submitTripForReview(tripId);
}

export async function withdrawTripReview(tripId: string): Promise<TripDetail> {
  const client = await createClient({ requireUserSession: true });
  return client.withdrawTripReview(tripId);
}

export async function takeOverTrip(tripId: string, organizerId: string): Promise<TripDetail> {
  return (await createClient({ requireUserSession: true })).takeOverTrip(tripId, organizerId);
}

export async function previewTripSourceRevision(tripId: string) {
  try {
    return await (await createClient({ requireUserSession: true })).previewTripSourceRevision(tripId);
  } catch {
    return null;
  }
}

export async function reviewTripSourceRevision(tripId: string, apply: boolean, version: string, groups?: string[]): Promise<void> {
  await (await createClient({ requireUserSession: true })).reviewTripSourceRevision(tripId, apply, version, groups);
}

export async function getAdminAnalytics(days: AnalyticsPeriod) {
  return (await createClient({ requireUserSession: true })).getAdminAnalytics(days);
}

export async function getImportRegistry() {
  return (await createClient({ requireUserSession: true })).getImportRegistry();
}

export async function getRegistryReview(id: string) {
  return (await createClient({ requireUserSession: true })).getRegistryReview(id);
}

export async function mergeOrganizer(source: string, target: string, token: string) {
  await (await createClient({ requireUserSession: true })).mergeOrganizer(source, target, token);
}

export async function getTripsForModeration(): Promise<DataResult<TripDetail[]>> {
  try {
    const client = await createClient({ requireUserSession: true });
    return { data: await client.listTripsForModeration(), source: "api" };
  } catch (error) {
    return { data: [], source: "unavailable", error: getErrorMessage(error) };
  }
}

export async function getImportSources(): Promise<DataResult<ImportSourceSummary[]>> {
  try {
    const client = await createClient({ requireUserSession: true });
    return { data: await client.listImportSources(), source: "api" };
  } catch (error) {
    return { data: [], source: "unavailable", error: getErrorMessage(error) };
  }
}

export async function applyManualTripAttribution(
  id: string,
  input: ManualAttributionInput,
): Promise<void> {
  await (await createClient({ requireUserSession: true })).applyManualTripAttribution(id, input);
}

export async function runImport(sourceId: string): Promise<ImportRunResult> {
  const client = await createClient({ requireUserSession: true });
  return client.runImport(sourceId);
}

export async function moderateTrip(
  tripId: string,
  decision: "approve" | "request_changes" | "reject",
  comment = "",
): Promise<TripDetail> {
  const client = await createClient({ requireUserSession: true });
  if (decision === "approve") return client.approveTrip(tripId);
  if (decision === "request_changes") return client.requestTripChanges(tripId, comment);
  return client.rejectTrip(tripId, comment);
}

export async function updateParticipantStatus(
  tripId: string,
  participantId: string,
  status: ParticipantStatus
): Promise<TripParticipant> {
  const client = await createClient({ requireUserSession: true });
  return client.updateParticipantStatus(tripId, participantId, status);
}

// Anonymous and cached per request so generateMetadata and the page share one API call.
export const getOrganizerProfile = cache(
  async (slug: string): Promise<DataResult<OrganizerProfile | null>> => {
    if (!isOrganizerSlug(slug)) return { data: null, source: "not_found" };
    try {
      const client = createPublicClient(0);
      return { data: await client.getOrganizerProfile(slug), source: "api" };
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 404) {
        return { data: null, source: "not_found" };
      }
      return { data: null, source: "unavailable", error: getErrorMessage(error) };
    }
  },
);

/** Null when signed out or when the user has not created a trip yet (no organizer profile). */
export async function getMyOrganizerProfile(): Promise<OrganizerProfile | null> {
  if (!(await getSessionAuthToken())) return null;

  try {
    const client = await createClient({ requireUserSession: true });
    return await client.getMyOrganizerProfile();
  } catch {
    return null;
  }
}

export async function updateMyOrganizerBio(bio: string): Promise<OrganizerProfile> {
  const client = await createClient({ requireUserSession: true });
  return client.updateMyOrganizerProfile({ bio });
}

export async function getOrganizerContexts(): Promise<OrganizerContext[]> {
  if (!(await getSessionAuthToken())) return [];
  try {
    return (await (await createClient({ requireUserSession: true })).listOrganizerContexts()).data;
  } catch {
    return [];
  }
}

export async function createClub(input: CreateClubInput): Promise<OrganizerContext> {
  return (await createClient({ requireUserSession: true })).createClub(input);
}

export async function getClub(id: string): Promise<DataResult<OrganizerContext | null>> {
  const context = (await getOrganizerContexts()).find((item) => item.organizer.id === id && item.organizer.kind === "club");
  return { data: context ?? null, source: context ? "api" : "not_found" };
}

export async function updateClub(id: string, input: Omit<Partial<CreateClubInput>, "cityId" | "contactUrl"> & {
  cityId?: string | null;
  contactUrl?: string | null;
  avatarUrl?: string | null;
}): Promise<OrganizerContext> {
  return (await createClient({ requireUserSession: true })).updateClub(id, input);
}

export async function setChannelImport(id: string, sourceId: string, enabled: boolean, revision: number) {
  return (await createClient({ requireUserSession: true })).setChannelImport(id, sourceId, enabled, revision);
}

export async function setClubTripSync(id: string, tripId: string, mode: SourceSyncMode, previous: SourceSyncMode) {
  return (await createClient({ requireUserSession: true })).setClubTripSync(id, tripId, mode, previous);
}

export async function getClubImportOverview(id: string) {
  return (await createClient({ requireUserSession: true })).getClubImportOverview(id);
}

export async function getClubTrips(id: string): Promise<TripSummary[]> {
  return (await createClient({ requireUserSession: true })).listClubTrips(id);
}

export async function getClubMembers(id: string): Promise<ClubMember[]> {
  return (await createClient({ requireUserSession: true })).listClubMembers(id);
}

export async function getClubAudit(id: string, params: { limit?: number; offset?: number } = {}): Promise<ClubAuditEvent[]> {
  return (await createClient({ requireUserSession: true })).listClubAudit(id, params);
}

export async function pendingClubInvitations(id: string) {
  return (await createClient({ requireUserSession: true })).pendingClubInvitations(id);
}

export async function demoteAdmin(id: string, memberId: string) {
  return (await createClient({ requireUserSession: true })).demoteAdmin(id, memberId);
}

export async function withdrawInvitation(id: string) {
  return (await createClient({ requireUserSession: true })).revokeInvitation(id);
}

export async function inviteClubMember(id: string, input: ClubInvitationInput): Promise<ClubInvitationPreview & { token: string }> {
  return (await createClient({ requireUserSession: true })).createClubInvitation(id, input);
}

export async function revokeClubMember(id: string, membershipId: string, revokeFutureLeaderships: boolean): Promise<void> {
  await (await createClient({ requireUserSession: true })).revokeClubMembership(id, membershipId, revokeFutureLeaderships);
}

export async function previewInvitation(token: string): Promise<InvitationPreview> {
  return (await createClient()).previewInvitation(token) as Promise<InvitationPreview>;
}

export async function acceptInvitation(token: string): Promise<InvitationPreview> {
  return (await createClient({ requireUserSession: true })).acceptInvitation(token) as Promise<InvitationPreview>;
}

export async function transferClubOwnership(id: string, input: {
  telegramUsername: string;
  previousOwnerRole?: "admin" | "trip_organizer";
  reauthToken: string;
}): Promise<ClubInvitationPreview & { token: string }> {
  return (await createClient({ requireUserSession: true })).requestOwnershipTransfer(id, input);
}

export async function archiveClub(id: string, reauthToken: string): Promise<void> {
  await (await createClient({ requireUserSession: true })).archiveClub(id, reauthToken);
}

export async function getLeadingTrips(): Promise<LeadingTrip[]> {
  if (!(await getSessionAuthToken())) return [];
  try {
    return (await createClient({ requireUserSession: true })).listLeadingTrips();
  } catch {
    return [];
  }
}

export async function getMyClaimRequests(): Promise<OrganizerClaimRequest[]> {
  if (!(await getSessionAuthToken())) return [];
  try {
    return (await createClient({ requireUserSession: true })).listMyClaimRequests();
  } catch {
    return [];
  }
}

export async function createClaimRequest(id: string, comment?: string): Promise<OrganizerClaimRequest> {
  return (await createClient({ requireUserSession: true })).createClaimRequest(id, comment);
}

export async function issueClubCode(id: string) {
  return (await createClient({ requireUserSession: true })).issueClubCode(id);
}

export async function verifyClubCode(id: string) {
  return (await createClient({ requireUserSession: true })).verifyClubCode(id);
}

export async function verifyTelegramClaim(id: string, handle?: string): Promise<OrganizerClaimVerification> {
  return (await createClient({ requireUserSession: true })).verifyTelegramClaim(id, handle);
}

export async function listAccessRequests(id: string) {
  return (await createClient({ requireUserSession: true })).listAccessRequests(id);
}

export async function decideAccess(id: string, requestId: string, approve: boolean) {
  return (await createClient({ requireUserSession: true })).decideAccess(id, requestId, approve);
}

export async function requestOrganizerAccess(id: string, comment?: string): Promise<OrganizerClaimRequest> {
  return (await createClient({ requireUserSession: true })).requestOrganizerAccess(id, comment);
}

export async function cancelClaimRequest(id: string): Promise<void> {
  await (await createClient({ requireUserSession: true })).cancelClaimRequest(id);
}

export async function getAdminClaimRequests(status: ClaimStatus = "pending"): Promise<AdminOrganizerClaimRequest[]> {
  return (await createClient({ requireUserSession: true })).listClaimRequestsForAdmin(status);
}

export async function reviewClaimRequest(id: string, decision: "approve" | "reject", comment: string, reauthToken?: string): Promise<void> {
  const client = await createClient({ requireUserSession: true });
  if (decision === "approve") await client.approveClaimRequest(id, comment, reauthToken ?? "");
  else await client.rejectClaimRequest(id, comment);
}

export async function reauthenticate(email: string, code: string): Promise<{ reauthToken: string; expiresIn: number }> {
  return (await createClient({ requireUserSession: true })).reauthenticate({ email, code });
}

export async function getOrganizerAuthState(): Promise<"allowed" | "telegram-required" | "missing"> {
  const token = await getSessionAuthToken();

  if (!token) return "missing";

  try {
    const payload = jwt.verify(
      token,
      process.env.JWT_SECRET ?? "local-development-secret",
    );

    if (typeof payload === "string" || !payload.sub) return "missing";

    return payload.role === "admin" || payload.telegramVerified === true
      ? "allowed"
      : "telegram-required";
  } catch {
    return "missing";
  }
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown API error";
}

export async function listDuplicateReviews() {
  return (await createClient({ requireUserSession: true })).listDuplicates();
}

export async function decideDuplicate(id: string, version: string, decision: string) {
  await (await createClient({ requireUserSession: true })).decideDuplicate(id, version, decision);
}

export async function getImportOptions() {
  return (await createClient({requireUserSession:true})).importOptions();
}

export async function previewImport(handle:string, extract:boolean) {
  return (await createClient({requireUserSession:true})).previewImport(handle,extract);
}

export async function saveImportSource(input:ImportSourceInput,id?:string,version?:string) {
  return (await createClient({requireUserSession:true})).saveImportSource(input,id,version);
}
