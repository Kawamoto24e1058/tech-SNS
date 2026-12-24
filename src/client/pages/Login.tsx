import { useEffect, useRef, useState, type FormEvent } from "react";
import { api, ApiError, type User } from "../lib/api";
import { navigate, safeNext } from "../lib/router";
import { hasPasskeyHere, loginWithPasskey, passkeyAvailable } from "../lib/passkey";

const RESEND_WAIT = 60;
const message = (e: unknown) => (e instanceof ApiError ? e.message : "エラーが発生しました");

/**
 * ログイン。ふだんはメールアドレス + パスワード（iPhone のパスワード自動入力で Face ID）。
 * 初めての人・忘れた人は、メールの確認コードでパスワードを決める。
 */
export function Login({ search, onLogin }: { search: string; onLogin: (u: User) => void }) {
  const [mode, setMode] = useState<"login" | "reset-email" | "reset-code">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(0);
  const [faceId, setFaceId] = useState(false);
  const codeRef = useRef<HTMLInputElement>(null);
  const reauth = new URLSearchParams(search).get("reason") === "reauth";

  useEffect(() => {
    // 「ログイン設定」で Face ID を登録した端末だけ、Face ID のボタンを出す
    if (hasPasskeyHere()) passkeyAvailable().then(setFaceId);
  }, []);

  useEffect(() => {
    if (wait <= 0) return;
    const t = setTimeout(() => setWait((w) => w - 1), 1000);
    return () => clearTimeout(t);
  }, [wait]);

  const done = (user: User) => {
    onLogin(user);
    navigate(safeNext(search, "/review"), true);
  };

  async function run(fn: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  }

  const login = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const { user } = await api<{ user: User }>("/auth/login", { body: { email, password } });
      done(user);
    });
  };

  const requestCode = (e?: FormEvent) => {
    e?.preventDefault();
    run(async () => {
      try {
        await api("/auth/otp/request", { body: { email } });
      } catch (err) {
        if (err instanceof ApiError && err.code === "rate_limited") setMode("reset-code");
        throw err;
      }
      setMode("reset-code");
      setCode("");
      setPassword("");
      setWait(RESEND_WAIT);
      setTimeout(() => codeRef.current?.focus(), 0);
    });
  };

  const resetPassword = (e: FormEvent) => {
    e.preventDefault();
    run(async () => {
      const { user } = await api<{ user: User }>("/auth/password/reset", { body: { email, code, password } });
      done(user);
    });
  };

  const faceIdLogin = () =>
    run(async () => {
      const user = await loginWithPasskey();
      if (user) done(user);
    });

  const errorView = error && <p className="error" role="alert">{error}</p>;

  if (mode === "login") {
    return (
      <main className="page">
        <button type="button" className="back" onClick={() => navigate("/")}>‹ ホーム</button>
        <h1>ログイン</h1>
        <p className="muted">承認者・管理者の方はこちら</p>
        {reauth && <p className="notice">安全のため、もう一度ログインしてください。</p>}

        <form onSubmit={login} className="stack">
          <label>
            メールアドレス
            <input type="email" name="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            パスワード
            <input type="password" name="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </label>
          {errorView}
          <button type="submit" disabled={busy || !email || !password}>
            {busy ? "確認中…" : "ログイン"}
          </button>
          {faceId && (
            <button type="button" className="secondary" disabled={busy} onClick={faceIdLogin}>
              Face ID でログイン
            </button>
          )}
          <button type="button" className="link" onClick={() => { setMode("reset-email"); setError(""); }}>
            はじめての方・パスワードを忘れた方
          </button>
        </form>
      </main>
    );
  }

  if (mode === "reset-email") {
    return (
      <main className="page">
        <button type="button" className="back" onClick={() => navigate("/")}>‹ ホーム</button>
        <h1>パスワードを設定</h1>
        <p className="muted">登録されたメールアドレスに、確認コードを送ります。</p>
        <form onSubmit={requestCode} className="stack">
          <label>
            メールアドレス
            <input type="email" autoComplete="username" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          {errorView}
          <button type="submit" disabled={busy || !email}>{busy ? "送信中…" : "確認コードを送る"}</button>
          <button type="button" className="link" onClick={() => { setMode("login"); setError(""); }}>ログインに戻る</button>
        </form>
      </main>
    );
  }

  return (
    <main className="page">
      <button type="button" className="back" onClick={() => navigate("/")}>‹ ホーム</button>
      <h1>パスワードを設定</h1>
      <form onSubmit={resetPassword} className="stack">
        <p style={{ margin: 0 }}>
          <strong>{email}</strong> に 6 桁の確認コードを送りました（10 分有効）。
        </p>
        {/* iPhone がパスワードをこのアドレスに紐づけて保存できるよう、見えないユーザー名欄を置く */}
        <input type="email" autoComplete="username" value={email} readOnly hidden />
        <label>
          確認コード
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
        <label>
          新しいパスワード（8 文字以上）
          <input type="password" autoComplete="new-password" minLength={8} required value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        <p className="muted small" style={{ margin: 0 }}>
          iPhone で「パスワードを保存しますか？」と出たら「保存」を押してください。次からは自動で入力されます。
        </p>
        {errorView}
        <button type="submit" disabled={busy || code.length !== 6 || password.length < 8}>
          {busy ? "設定中…" : "パスワードを決めてログイン"}
        </button>
        <div className="row">
          <button type="button" className="link" disabled={busy || wait > 0} onClick={() => requestCode()}>
            {wait > 0 ? `コードを再送（${wait} 秒後）` : "コードを再送"}
          </button>
          <button type="button" className="link" onClick={() => { setMode("reset-email"); setError(""); }}>
            アドレスを変える
          </button>
        </div>
        <p className="muted small">届かないときは、迷惑メールフォルダも確認してください。</p>
      </form>
    </main>
  );
}
