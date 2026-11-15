import { ApiClientError, BikeTripsApiClient } from "@biketrips/api-client";
import jwt from "jsonwebtoken";
import { cookies } from "next/headers";
import { cache } from "react";
import type {
  ImportRunResult,
  ImportSourceSummary,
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
  async (organizerId: string): Promise<DataResult<OrganizerProfile | null>> => {
    try {
      const client = createPublicClient(300, ["public-trips"]);
      return { data: await client.getOrganizerProfile(organizerId), source: "api" };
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
