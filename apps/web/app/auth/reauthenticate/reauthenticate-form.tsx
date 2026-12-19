"use client";

import { useState } from "react";
import { Button } from "../../ui/components";

export function ReauthenticateForm({ initialEmail, returnTo }: { initialEmail: string; returnTo: string }) {
  const email = initialEmail;
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [devCode, setDevCode] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function requestCode(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    const response = await fetch("/api/auth/email/request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email }) }).catch(() => null);
    const result = await response?.json().catch(() => null) as { message?: string; devCode?: string } | null;
    setBusy(false);
    if (!response?.ok) { setError(result?.message ?? "Не удалось отправить код"); return; }
    setSent(true);
    setCode("");
    setDevCode(result?.devCode ?? "");
  }
  async function verify(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    const response = await fetch("/api/auth/reauthenticate", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, code }) }).catch(() => null);
    const result = await response?.json().catch(() => null) as { message?: string; ok?: boolean } | null;
    if (!response?.ok || !result?.ok) { setBusy(false); setError(result?.message ?? "Не удалось подтвердить действие"); return; }
    // The confirmation is stored in an HttpOnly cookie; a full navigation lets the
    // destination page read it, so nothing has to be copied by hand.
    setConfirmed(true);
    window.location.assign(returnTo);
  }
  return <div>
    {confirmed ? <p role="status">Личность подтверждена. Возвращаемся к форме…</p> : <form onSubmit={sent ? verify : requestCode}>
      <label>Email<input type="email" readOnly required value={email} style={{ display: "block", width: "100%", minHeight: 44, margin: "8px 0 16px" }} /></label>
      {sent ? <label>Код из письма<input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={code} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} style={{ display: "block", width: "100%", minHeight: 44, margin: "8px 0 16px" }} /></label> : null}
      {devCode ? <p>Локальный код: <strong>{devCode}</strong></p> : null}
      <Button type="submit" disabled={busy}>{busy ? "Подождите…" : sent ? "Подтвердить" : "Получить код"}</Button>
      {sent ? <Button type="button" tone="secondary" disabled={busy} onClick={requestCode}>Отправить код повторно</Button> : null}
    </form>}
    {error ? <p role="alert">{error}</p> : null}
  </div>;
}