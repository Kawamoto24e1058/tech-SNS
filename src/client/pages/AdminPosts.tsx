import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";

type Account = { username: string; tokenExpiresAt: number; updatedAt: number } | null;
type Post = {
  id: string;
  photoId: string;
  kind: "instant" | "autopick" | "scheduled";
  target: "story" | "feed";
  status: "queued" | "container_created" | "published" | "failed" | "needs_review";
  scheduledAt: number;
  publishedAt: number | null;
  attempts: number;
  lastError: string | null;
};

const STATUS_LABEL: Record<Post["status"], string> = {
  queued: "待機中",
  container_created: "投稿処理中",
  published: "投稿済み",
  failed: "失敗",
  needs_review: "確認待ち",
};

const IG_RESULT: Record<string, string> = {
  connected: "Instagram と連携しました",
  denied: "連携が許可されませんでした",
  failed: "連携に失敗しました。時間をおいてもう一度お試しください",
  invalid_state: "連携の確認に失敗しました。もう一度やり直してください",
  not_configured: "Meta のアプリ情報（IG_APP_ID / IG_APP_SECRET）が未設定です",
};

const DAY = 86_400_000;
const fmt = (ms: number) =>
  new Date(ms).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : "エラーが発生しました");

export function Posts() {
  const [account, setAccount] = useState<Account | undefined>(undefined);
  const [configured, setConfigured] = useState(true);
  const [posts, setPosts] = useState<Post[]>([]);
  const [error, setError] = useState("");
  const [result] = useState(() => IG_RESULT[new URLSearchParams(location.search).get("ig") ?? ""] ?? "");

  const reload = useCallback(async () => {
    setError("");
    try {
      const [a, p] = await Promise.all([
        api<{ account: Account; configured: boolean }>("/instagram"),
        api<{ posts: Post[] }>("/instagram/posts"),
      ]);
      setAccount(a.account);
      setConfigured(a.configured);
      setPosts(p.posts);
    } catch (e) {
      setError(messageOf(e));
    }
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);

  async function connect() {
    try {
      await api("/instagram/connect-check"); // 24 時間を過ぎていれば再ログイン画面へ
      location.href = "/api/instagram/connect";
    } catch (e) {
      if (!(e instanceof ApiError && e.code === "reauth_required")) setError(messageOf(e));
    }
  }

  async function disconnect() {
    if (!confirm("Instagram との連携を解除しますか？解除すると投稿できなくなります。")) return;
    try {
      await api("/instagram", { method: "DELETE" });
      await reload();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  async function act(p: Post, action: "retry" | "cancel") {
    if (action === "cancel" && !confirm("この投稿を取りやめますか？（写真は残ります）")) return;
    try {
      await api(`/instagram/posts/${p.id}${action === "retry" ? "/retry" : ""}`, {
        method: action === "retry" ? "POST" : "DELETE",
      });
      await reload();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  const daysLeft = account ? Math.floor((account.tokenExpiresAt - Date.now()) / DAY) : 0;

  return (
    <>
      {result && <p className="notice" role="status">{result}</p>}
      <section className="stack" style={{ gap: 12 }}>
        <h2 style={{ margin: "8px 0 0", fontSize: 18 }}>Instagram 連携</h2>
        {account === undefined ? (
          <p className="muted">読み込み中…</p>
        ) : account ? (
          <div className="card stack" style={{ gap: 8 }}>
            <div>
              <strong>@{account.username}</strong> と連携中
            </div>
            <div className="small muted">
              {daysLeft > 0 ? `連携の期限まであと ${daysLeft} 日（自動で更新します）` : "連携の期限が切れています。連携し直してください"}
            </div>
            <div className="row">
              <button type="button" className="secondary grow" onClick={connect}>連携し直す</button>
              <button type="button" className="link danger" onClick={disconnect}>解除</button>
            </div>
          </div>
        ) : (
          <div className="card stack" style={{ gap: 8 }}>
            <p style={{ margin: 0 }}>まだ連携していません。団体の Instagram アカウント（プロアカウント）でログインして許可してください。</p>
            <button type="button" onClick={connect} disabled={!configured}>Instagram と連携する</button>
            {!configured && <p className="small error">{IG_RESULT.not_configured}</p>}
          </div>
        )}
      </section>

      {error && <p className="error" role="alert">{error}</p>}

      <section className="stack" style={{ gap: 12 }}>
        <div className="row spread">
          <h2 style={{ margin: "8px 0 0", fontSize: 18 }}>投稿の状況</h2>
          <button type="button" className="link" onClick={reload}>更新</button>
        </div>
        {posts.length === 0 && <p className="muted small">まだ投稿はありません</p>}
        {posts.map((p) => (
          <div key={p.id} className="list-row" style={{ alignItems: "flex-start" }}>
            <img
              src={`/api/review/photos/${p.photoId}/image?size=thumb`}
              alt=""
              style={{ width: 54, height: 96, objectFit: "cover", borderRadius: 6, flex: "none" }}
            />
            <div style={{ flex: 1 }}>
              <div>
                <span className={`status status-${p.status}`}>{STATUS_LABEL[p.status]}</span>
                <span className="small muted">{p.target === "feed" ? "通常投稿・" : "ストーリー・"}{p.kind === "instant" ? "すぐ投稿" : p.kind === "scheduled" ? "日時指定" : "自動投稿"}</span>
              </div>
              <div className="small muted">
                {p.status === "published" && p.publishedAt ? `${fmt(p.publishedAt)} に投稿` : `予定 ${fmt(p.scheduledAt)}`}
                {p.attempts > 0 && p.status !== "published" && `・試行 ${p.attempts} 回`}
              </div>
              {p.lastError && p.status !== "published" && <div className="small error">{p.lastError}</div>}
            </div>
            <div className="stack" style={{ gap: 4, alignItems: "flex-end" }}>
              {(p.status === "failed" || p.status === "needs_review") && (
                <button type="button" className="link" onClick={() => act(p, "retry")}>今すぐ出す</button>
              )}
              {(p.status === "failed" || p.status === "needs_review" || p.status === "queued") && (
                <button type="button" className="link danger" onClick={() => act(p, "cancel")}>取りやめ</button>
              )}
            </div>
          </div>
        ))}
      </section>
    </>
  );
}
