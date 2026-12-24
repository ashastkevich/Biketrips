"use client";

import { useEffect, useRef } from "react";
import type { ClubActivityKind } from "@biketrips/domain";

function send(kind: ClubActivityKind, targetId: string) {
  if (!globalThis.crypto?.randomUUID) return;
  void fetch("/api/club-activity", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ eventId: crypto.randomUUID(), kind, targetId }),
    credentials: "omit",
    keepalive: true,
  }).catch(() => undefined);
}

/** Mount once inside the visible card, shared by the modal and the trip page. */
export function ClubActivity({ kind, targetId }: { kind: "view" | "offer"; targetId: string }) {
  const marker = useRef<HTMLSpanElement>(null);
  const seen = useRef<string | null>(null);
  useEffect(() => {
    const card = marker.current?.parentElement;
    if (!card || !("IntersectionObserver" in window)) return;
    let visible = false;
    function observe() {
      if (visible && document.visibilityState === "visible" && seen.current !== targetId) {
        seen.current = targetId;
        send(kind, targetId);
      }
    }
    const observer = new IntersectionObserver(([entry]) => {
      visible = Boolean(entry?.isIntersecting);
      observe();
    });
    function click(event: MouseEvent) {
      if (!event.isTrusted || kind !== "view" || !(event.target instanceof Element)) return;
      const link = event.target.closest("a")?.dataset.clubActivity;
      if (link === "registration" || link === "source") send(link, targetId);
    }
    observer.observe(card);
    document.addEventListener("visibilitychange", observe);
    card.addEventListener("click", click, true);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", observe);
      card.removeEventListener("click", click, true);
    };
  }, [targetId, kind]);
  return <span hidden ref={marker} />;
}
