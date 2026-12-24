"use client";

import { useState } from "react";
import { useFormStatus } from "react-dom";
import { Button } from "../../../ui/components";
import styles from "../../../clubs/clubs.module.css";

export function CopyCode({ code }: { code: string }) {
  const [label, setLabel] = useState("Скопировать код");
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setLabel("Код скопирован");
    } catch {
      setLabel("Выделите код и скопируйте");
    }
  }
  return <div className={styles.claimCode}>
    <code>{code}</code>
    <Button type="button" onClick={copy} tone="secondary" size="small">{label}</Button>
  </div>;
}

export function CheckCode() {
  const { pending } = useFormStatus();
  return <Button type="submit" loading={pending}>{pending ? "Проверяем канал…" : "Проверить код"}</Button>;
}
