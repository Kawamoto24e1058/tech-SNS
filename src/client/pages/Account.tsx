import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type User } from "../lib/api";
import { navigate } from "../lib/router";
import { passkeyAvailable, registerPasskey, type Passkey } from "../lib/passkey";

const fmt = (ms: number) =>
  new Date(ms).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** ログイン設定（パスワードの変更・Face ID の登録と削除） */
export function Account({ user }: { user: User }) {
  const [passkeys, setPasskeys] = useState<Passkey[] | null>(null);
  const [available, setAvailable] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = () =>
    api<{ passkeys: Passkey[] }>("/auth/passkey")
      .then((r) => setPasskeys(r.passkeys))
      .catch((e) => setError(e instanceof ApiError ? e.message : "読み込めませんでした"));

  useEffect(() => {
    load();
    passkeyAvailable().then(setAvailable);
  }, []);

  async function run(fn: () => Promise<unknown>, ok: string) {
    setError("");
    setMessage("");
    setBusy(true);
    try {
      if ((await fn()) !== false) setMessage(ok);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "エラーが発生しました");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page stack">
      <div className="row spread">
        <h1 style={{ margin: 0 }}>ログイン設定</h1>
        <button type="button" className="link" onClick={() => navigate("/review")}>承認画面へ</button>
      </div>
      <p className="muted small" style={{ margin: 0 }}>{user.email}</p>

      <PasswordChange />

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Face ID</h2>
        <p className="muted small" style={{ margin: 0 }}>
          任意です。登録すると、ログイン画面の「Face ID でログイン」だけで入れます（パスワードを iPhone に保存していれば、登録しなくても Face ID で自動入力されます）。
        </p>

        {passkeys === null ? (
          <p className="muted">読み込み中…</p>
        ) : passkeys.length === 0 ? (
          <p className="muted">まだ登録されていません。</p>
        ) : (
          <div>
            {passkeys.map((p) => (
              <div key={p.id} className="list-row">
                <div>
                  <div>{p.name}</div>
                  <div className="muted small">
                    登録 {fmt(p.createdAt)}
                    {p.lastUsedAt ? ` ・ 最後に使用 ${fmt(p.lastUsedAt)}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={() => {
                    if (!confirm(`${p.name} の Face ID 登録を削除しますか？\n削除後、その端末ではパスワードでログインします。`)) return;
                    run(() => api(`/auth/passkey/${encodeURIComponent(p.id)}`, { method: "DELETE" }), "削除しました");
                  }}
                >
                  削除
                </button>
              </div>
            ))}
          </div>
        )}

        {available ? (
          <button type="button" disabled={busy} onClick={() => run(registerPasskey, "この端末を登録しました")}>
            {busy ? "処理中…" : "この端末を登録する"}
          </button>
        ) : (
          <p className="muted small" style={{ margin: 0 }}>この端末・ブラウザでは Face ID を使えません。</p>
        )}
        {message && <p role="status" style={{ margin: 0 }}>{message}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </section>
    </main>
  );
}

function PasswordChange() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setMessage("");
    setBusy(true);
    try {
      await api("/auth/password/change", { body: { current, password: next } });
      setMessage("パスワードを変えました");
      setCurrent("");
      setNext("");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "エラーが発生しました");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack" onSubmit={submit}>
      <h2 style={{ margin: 0 }}>パスワードを変える</h2>
      <label>
        今のパスワード
        <input type="password" autoComplete="current-password" required value={current} onChange={(e) => setCurrent(e.target.value)} />
      </label>
      <label>
        新しいパスワード（8 文字以上）
        <input type="password" autoComplete="new-password" minLength={8} required value={next} onChange={(e) => setNext(e.target.value)} />
      </label>
      {message && <p role="status" style={{ margin: 0 }}>{message}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <button type="submit" className="secondary" disabled={busy || !current || next.length < 8}>
        {busy ? "変更中…" : "変える"}
      </button>
    </form>
  );
}
