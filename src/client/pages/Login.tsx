import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type User } from "../lib/api";
import { navigate, safeNext } from "../lib/router";

const RESEND_WAIT = 60;

export function Login({ search, onLogin }: { search: string; onLogin: (u: User) => void }) {
  const [step, setStep] = useState<"email" | "code">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const codeRef = useRef<HTMLInputElement>(null);
  const reauth = new URLSearchParams(search).get("reason") === "reauth";

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  async function requestCode(e?: FormEvent) {
    e?.preventDefault();
    setError("");
    setBusy(true);
    try {
      await api("/auth/otp/request", { body: { email } });
      setStep("code");
      setCode("");
      setWait(RESEND_WAIT);
      setTimeout(() => codeRef.current?.focus(), 0);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "エラーが発生しました");
      if (err instanceof ApiError && err.code === "rate_limited") setStep("code");
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const { user } = await api<{ user: User }>("/auth/otp/verify", { body: { email, code } });
      onLogin(user);
      navigate(safeNext(search, "/review"), true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "エラーが発生しました");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page">
      <h1>ログイン</h1>
      <p className="muted">承認者・管理者の方はこちら</p>
      {reauth && <p className="notice">安全のため、もう一度ログインしてください。</p>}

      {step === "email" ? (
        <form onSubmit={requestCode} className="stack">
          <label>
            メールアドレス
            <input
              type="email"
              autoComplete="email"
              inputMode="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" disabled={busy || !email}>
            {busy ? "送信中…" : "ログインコードを送る"}
          </button>
        </form>
      ) : (
        <form onSubmit={verify} className="stack">
          <p>
            <strong>{email}</strong> に 6 桁のコードを送りました。10 分以内に入力してください。
          </p>
          <label>
            ログインコード
            <input
              ref={codeRef}
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
          </label>
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" disabled={busy || code.length !== 6}>
            {busy ? "確認中…" : "ログイン"}
          </button>
          <div className="row">
            <button type="button" className="link" disabled={busy || wait > 0} onClick={() => requestCode()}>
              {wait > 0 ? `コードを再送（${wait} 秒後）` : "コードを再送"}
            </button>
            <button type="button" className="link" onClick={() => { setStep("email"); setError(""); }}>
              アドレスを変える
            </button>
          </div>
          <p className="muted small">届かないときは、迷惑メールフォルダも確認してください。</p>
        </form>
      )}
    </main>
  );
}
