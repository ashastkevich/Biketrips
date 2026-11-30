import { cookies } from "next/headers";

/**
 * The step-up confirmation travels in an HttpOnly cookie instead of a token the user has
 * to copy between forms. Server actions read it from here, so it never reaches the HTML.
 * The API burns it on use; the cookie is cleared after a successful action.
 */
export const reauthCookieName = "biketrips_reauth";
export const reauthCookieMaxAgeSeconds = 600;

export async function readReauthToken(): Promise<string | null> {
  return (await cookies()).get(reauthCookieName)?.value ?? null;
}

export async function clearReauthToken(): Promise<void> {
  (await cookies()).delete(reauthCookieName);
}