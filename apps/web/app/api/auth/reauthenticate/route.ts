import { NextResponse } from "next/server";

import { getApiErrorMessage } from "../../../lib/api-error-message";
import { reauthCookieMaxAgeSeconds, reauthCookieName } from "../../../lib/reauth-cookie";
import { getServerApiUrl } from "../../../lib/server-api-url";
import { isSecureRequest } from "../session-cookie";

export async function POST(request: Request) {
  const session = request.headers.get("cookie")?.match(/(?:^|;\s*)biketrips_session=([^;]+)/)?.[1];
  if (!session) return NextResponse.json({ message: "Требуется вход" }, { status: 401 });
  const payload = await request.json().catch(() => null);
  const response = await fetch(`${getServerApiUrl()}/auth/reauthenticate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${decodeURIComponent(session)}` },
    body: JSON.stringify(payload),
    cache: "no-store",
  }).catch(() => null);
  if (!response) return NextResponse.json({ message: "Сервис авторизации недоступен" }, { status: 503 });
  const result = await response.json().catch(() => null) as { reauthToken?: string; expiresIn?: number; message?: unknown } | null;
  if (!response.ok || !result?.reauthToken) return NextResponse.json({ message: getApiErrorMessage(result, "Не удалось подтвердить действие") }, { status: response.status });

  const expiresIn = result.expiresIn ?? reauthCookieMaxAgeSeconds;
  const next = NextResponse.json({ ok: true, expiresIn });
  next.cookies.set(reauthCookieName, result.reauthToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isSecureRequest(request),
    path: "/",
    maxAge: expiresIn,
  });
  return next;
}