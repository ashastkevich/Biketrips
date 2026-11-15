import { NextResponse, type NextRequest } from "next/server";

import { getCityHref } from "./app/lib/city-catalog";
import { SITE_HOST } from "./app/lib/site";

// Fallback for www -> apex when nginx forwards the original Host header, plus permanent
// migration of the old city query URLs to their indexable city landing pages.
export function proxy(request: NextRequest) {
  const host = (request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "")
    .split(",")[0]!
    .trim()
    .toLowerCase();

  if (host === `www.${SITE_HOST}`) {
    const url = new URL(request.nextUrl.pathname + request.nextUrl.search, `https://${SITE_HOST}`);
    return NextResponse.redirect(url, 301);
  }

  const city = request.nextUrl.searchParams.get("city");
  if (request.nextUrl.pathname === "/" && city && /^[a-z0-9-]+$/.test(city)) {
    const url = new URL(getCityHref(city), request.nextUrl.origin);
    request.nextUrl.searchParams.forEach((value, key) => {
      if (key !== "city") url.searchParams.append(key, value);
    });
    url.hash = "rides";
    return NextResponse.redirect(url, 301);
  }

  return NextResponse.next();
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|img/).*)"],
};
