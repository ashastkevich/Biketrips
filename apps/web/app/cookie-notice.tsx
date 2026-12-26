"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { updateMetrika } from "./lib/metrika";
import { Button } from "./ui/components";
import styles from "./cookie-notice.module.css";

const storageKey = "biketrips:analytics:v1";
type Choice = "accepted" | "declined";

export function CookieSettings() {
  return (
    <Button type="button" onClick={() => window.dispatchEvent(new Event("open-cookie-settings"))}>
      Изменить настройки аналитики
    </Button>
  );
}

export function CookieNotice() {
  const path = usePathname();
  const [visible, setVisible] = useState(false);
  const [allowed, setAllowed] = useState(false);

  useEffect(() => {
    function restore() {
      let choice = null;
      try {
        choice = localStorage.getItem(storageKey);
      } catch {
        // Storage is optional. Keep the choice in memory for this page.
      }
      setAllowed(choice === "accepted");
      setVisible(choice !== "accepted" && choice !== "declined");
    }
    function sync(event: StorageEvent) {
      if (!event.key || event.key === storageKey) restore();
    }
    function open() { setVisible(true); }
    restore();
    window.addEventListener("storage", sync);
    window.addEventListener("open-cookie-settings", open);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("open-cookie-settings", open);
    };
  }, []);

  useEffect(() => { updateMetrika(allowed, path); }, [allowed, path]);

  function choose(choice: Choice) {
    try {
      localStorage.setItem(storageKey, choice);
    } catch {
      // The preference will expire on reload.
    }
    setAllowed(choice === "accepted");
    setVisible(false);
  }

  if (!visible) return null;

  return (
    <aside className={styles.notice} aria-label="Уведомление о cookies">
      <div className={styles.inner}>
        <p>
          Cookies нужны для входа и выбора города. С вашего разрешения Яндекс Метрика
          будет учитывать посещения и клики, а Вебвизор — записывать действия на сайте.{" "}
          <Link href="/legal/cookies">Cookies и аналитика</Link>
        </p>
        <div className={styles.actions}>
          <Button size="small" type="button" onClick={() => choose("accepted")}>
            Разрешить аналитику
          </Button>
          <Button size="small" tone="secondary" type="button" onClick={() => choose("declined")}>
            Только необходимые
          </Button>
        </div>
      </div>
    </aside>
  );
}
