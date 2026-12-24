import { getServerApiUrl } from "../../lib/server-api-url";

export async function POST(request: Request) {
  if (request.headers.get("sec-fetch-site") === "cross-site" ||
      !request.headers.get("content-type")?.startsWith("application/json") ||
      Number(request.headers.get("content-length")) > 512) {
    return new Response(null, { status: 400 });
  }
  const body = await request.text();
  if (body.length > 512) return new Response(null, { status: 400 });
  const result = await fetch(`${getServerApiUrl()}/organizers/activity`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    signal: AbortSignal.timeout(3000),
  }).catch(() => null);
  return new Response(null, { status: result?.status ?? 503 });
}
