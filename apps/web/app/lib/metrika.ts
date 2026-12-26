const counterId = 115846564;
const scriptUrl = `https://mc.yandex.ru/metrika/tag.js?id=${counterId}`;

type Goal = "city_select" | "filter_apply" | "trip_view" | "club_view" | "trip_join"
  | "login_start" | "external_registration" | "telegram_click";
type Tag = ((...args: unknown[]) => void) & { a?: unknown[][]; l?: number };

declare global {
  interface Window { ym?: Tag }
}

let previousUrl = "";

function loadTag() {
  if (!window.ym) {
    const queue: Tag = (...args) => { (queue.a ??= []).push(args); };
    queue.l = Date.now();
    window.ym = queue;
  }
  if (document.querySelector(`script[src="${scriptUrl}"]`)) return;
  const script = document.createElement("script");
  script.async = true;
  script.src = scriptUrl;
  document.head.appendChild(script);
}

export function publicPage(path: string) {
  return path === "/" ||
    /^\/(legal|velopoezdki|organizers)\/[^/]+$/.test(path) ||
    /^\/trips\/(?!new$)[^/]+$/.test(path);
}

export function trackGoal(goal: Goal) {
  if (previousUrl && publicPage(location.pathname)) window.ym?.(counterId, "reachGoal", goal);
}

function trackLink(event: MouseEvent) {
  const link = event.target instanceof Element ? event.target.closest("a") : null;
  if (link?.dataset.clubActivity === "registration") trackGoal("external_registration");
  if (link && /^(t\.me|telegram\.me)$/.test(link.hostname)) trackGoal("telegram_click");
}

function stop() {
  if (!previousUrl) return;
  previousUrl = "";
  document.removeEventListener("click", trackLink, true);
  window.ym?.(counterId, "destruct");
}

export function updateMetrika(consent: boolean, path: string) {
  if (!consent || process.env.NODE_ENV !== "production" ||
      !["biketrips.ru", "www.biketrips.ru"].includes(location.hostname) || !publicPage(path)) {
    stop();
    return;
  }

  // Never forward arbitrary query strings, return URLs or fragments.
  const page = new URL(location.origin + path);
  for (const [key, value] of new URLSearchParams(location.search)) {
    if (/^utm_(source|medium|campaign|content|term)$/.test(key)) page.searchParams.set(key, value);
  }
  const url = page.href;
  if (previousUrl === url) return;
  const referer = previousUrl || (document.referrer ? new URL(document.referrer).origin : "");
  if (!previousUrl) {
    loadTag();
    window.ym?.(counterId, "init", {
      defer: true, ssr: true, webvisor: true, clickmap: true, ecommerce: "dataLayer",
      referrer: referer, url, accurateTrackBounce: true, trackLinks: true,
    });
    document.addEventListener("click", trackLink, true);
  }
  previousUrl = url;
  window.ym?.(counterId, "hit", url, { referer, title: document.title || path });
  if (path.startsWith("/trips/")) trackGoal("trip_view");
  if (path.startsWith("/organizers/") && document.querySelector("[data-club-profile]")) trackGoal("club_view");
}
