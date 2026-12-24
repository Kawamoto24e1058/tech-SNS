import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type User } from "../lib/api";
import { navigate } from "../lib/router";

type Status = "pending" | "approved" | "rejected";
type Photo = {
  id: string;
  takenAt: number;
  status: Status;
  instantRequested: boolean;
  deviceName: string;
  reviewedAt: number | null;
  reviewerName: string | null;
};

const TABS: { status: Status; label: string }[] = [
  { status: "pending", label: "承認待ち" },
  { status: "approved", label: "承認済み" },
  { status: "rejected", label: "却下" },
];

const imageUrl = (id: string, thumb = false) => `/api/review/photos/${id}/image${thumb ? "?size=thumb" : ""}`;

const formatTime = (ms: number) =>
  new Date(ms).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function Review({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [tab, setTab] = useState<Status>("pending");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewing, setViewing] = useState<number | null>(null); // 拡大表示中の写真の位置
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async (status: Status, before?: number) => {
    setLoading(true);
    setError("");
    try {
      const q = new URLSearchParams({ status, ...(before ? { before: String(before) } : {}) });
      const res = await api<{ photos: Photo[]; hasMore: boolean }>(`/review/photos?${q}`);
      setPhotos((prev) => (before ? [...prev, ...res.photos] : res.photos));
      setHasMore(res.hasMore);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "読み込めませんでした");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setSelected(new Set());
    setViewing(null);
    void load(tab);
  }, [tab, load]);

  function toggle(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function decide(ids: string[], decision: "approve" | "reject") {
    setBusy(true);
    setError("");
    try {
      const res = await api<{ updated: string[]; skipped: string[] }>("/review/decide", {
        body: { ids, decision },
      });
      const done = new Set([...res.updated, ...res.skipped]);
      setPhotos((ps) => ps.filter((p) => !done.has(p.id)));
      setSelected(new Set());
      const verb = decision === "approve" ? "承認" : "却下";
      setMessage(
        `${res.updated.length} 枚を${verb}しました` +
          (res.skipped.length ? `（${res.skipped.length} 枚はほかの人が処理済みでした）` : ""),
      );
      setTimeout(() => setMessage(""), 3000);
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "処理できませんでした");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const current = viewing !== null ? photos[viewing] : undefined;
  if (current) {
    // 1 枚ずつ確認するモード。判断すると次の写真へ進む
    const decideOne = async (d: "approve" | "reject") => {
      const idx = viewing!;
      if (await decide([current.id], d)) setViewing(photos.length - 1 > 0 ? Math.min(idx, photos.length - 2) : null);
    };
    return (
      <main className="page stack">
        <div className="row spread">
          <button type="button" className="link" onClick={() => setViewing(null)}>← 一覧に戻る</button>
          <span className="muted small">{viewing! + 1} / {photos.length}</span>
        </div>
        <img className="story-preview" src={imageUrl(current.id)} alt="写真の拡大表示" />
        <p className="small muted" style={{ margin: 0 }}>
          {current.deviceName} さん・{formatTime(current.takenAt)}
          {current.instantRequested && <span className="badge">すぐ投稿</span>}
        </p>
        {current.status === "pending" ? (
          <div className="row">
            <button type="button" className="grow" disabled={busy} onClick={() => decideOne("approve")}>承認</button>
            <button type="button" className="secondary grow" disabled={busy} onClick={() => decideOne("reject")}>却下</button>
          </div>
        ) : (
          <p className="small muted">
            {current.reviewerName ?? "自動"}が{current.status === "approved" ? "承認" : "却下"}
            {current.reviewedAt && `（${formatTime(current.reviewedAt)}）`}
          </p>
        )}
        {error && <p className="error" role="alert">{error}</p>}
      </main>
    );
  }

  return (
    <main className="page stack">
      <div className="row spread">
        <h1 style={{ margin: 0 }}>承認</h1>
        <div className="row" style={{ gap: 16 }}>
          <button type="button" className="link" onClick={() => navigate("/camera")}>撮影</button>
          {user.role === "admin" && (
            <button type="button" className="link" onClick={() => navigate("/admin")}>管理</button>
          )}
          <button type="button" className="link" onClick={() => navigate("/account")}>ログイン設定</button>
          <button type="button" className="link" onClick={onLogout}>ログアウト</button>
        </div>
      </div>
      <p className="muted small" style={{ margin: 0 }}>
        {user.name} さん（{user.role === "admin" ? "管理者" : "承認者"}）
      </p>

      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.status}
            type="button"
            role="tab"
            aria-selected={tab === t.status}
            className={tab === t.status ? "tab is-active" : "tab"}
            onClick={() => setTab(t.status)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {message && <p className="notice" role="status">{message}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {!loading && photos.length === 0 && (
        <p className="muted">{tab === "pending" ? "承認待ちの写真はありません" : "写真はありません"}</p>
      )}

      <div className="grid">
        {photos.map((p, i) => (
          <div key={p.id} className={`tile${selected.has(p.id) ? " is-selected" : ""}`}>
            <button type="button" className="tile-image" onClick={() => setViewing(i)} aria-label="拡大して見る">
              <img src={imageUrl(p.id, true)} alt="" loading="lazy" />
            </button>
            {tab === "pending" && (
              <label className="tile-check">
                <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                <span className="sr-only">選択</span>
              </label>
            )}
            {p.instantRequested && <span className="badge tile-badge">すぐ投稿</span>}
            <span className="tile-meta">{p.deviceName}・{formatTime(p.takenAt)}</span>
          </div>
        ))}
      </div>

      {hasMore && (
        <button type="button" className="secondary" disabled={loading} onClick={() => load(tab, photos.at(-1)?.takenAt)}>
          さらに読み込む
        </button>
      )}
      {loading && <p className="muted">読み込み中…</p>}

      {tab === "pending" && photos.length > 0 && (
        <div className="action-bar">
          <button
            type="button"
            className="link"
            onClick={() =>
              setSelected(selected.size === photos.length ? new Set() : new Set(photos.map((p) => p.id)))
            }
          >
            {selected.size === photos.length ? "選択を解除" : "すべて選択"}
          </button>
          <button type="button" disabled={busy || selected.size === 0} onClick={() => decide([...selected], "approve")}>
            {selected.size} 枚を承認
          </button>
          <button
            type="button"
            className="secondary"
            disabled={busy || selected.size === 0}
            onClick={() => decide([...selected], "reject")}
          >
            却下
          </button>
        </div>
      )}
    </main>
  );
}
