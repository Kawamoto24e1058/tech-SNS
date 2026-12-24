import { useEffect, useState } from "react";
import { api, ApiError, type User } from "../lib/api";
import { navigate } from "../lib/router";
import { passkeyAvailable, registerPasskey, type Passkey } from "../lib/passkey";

const fmt = (ms: number) =>
  new Date(ms).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

/** ログイン設定（Face ID の登録・削除） */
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

      <section className="card stack">
        <h2 style={{ margin: 0 }}>Face ID</h2>
        <p className="muted small" style={{ margin: 0 }}>
          登録した端末では、メールのコードなしでログインできます。同じ Apple ID の iPhone・Mac では、iCloud キーチェーンで共有されます。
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
                    if (!confirm(`${p.name} の Face ID 登録を削除しますか？\n削除後、その端末ではメールのコードでログインします。`)) return;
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
