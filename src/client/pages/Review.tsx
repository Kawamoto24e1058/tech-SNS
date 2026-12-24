import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type User } from "../lib/api";
import { Shell } from "../components/Shell";
import { IconClose, IconImages } from "../components/Icons";

// pending: 承認待ち / stock: 承認済みだが、まだどう使うか決めていない / auto: 自動投稿の候補 / rejected: ボツ
type View = "pending" | "stock" | "auto" | "rejected";
type Photo = {
  id: string;
  takenAt: number;
  status: "pending" | "approved" | "rejected";
  instantRequested: boolean;
  autoPost: boolean;
  format: "story" | "feed";
  caption: string | null;
  hasText: boolean;
  deviceName: string;
  reviewedAt: number | null;
  reviewerName: string | null;
};
type Action = "approve" | "reject" | "post" | "auto" | "unauto" | "discard";

const VIEWS: { view: View; label: string; empty: string; help: string }[] = [
  { view: "pending", label: "承認待ち", empty: "承認待ちの写真はありません", help: "「すぐ投稿」の印がある写真は、承認するとすぐストーリーに出ます。それ以外はストックに入ります。" },
  { view: "stock", label: "ストック", empty: "ストックはありません", help: "ストックの写真は自動では出ません。使うものだけ「自動投稿へ」か「今すぐ投稿」を選んでください。" },
  { view: "auto", label: "自動投稿", empty: "自動投稿の候補はありません", help: "設定した時刻に、この中から 1 枚ずつ投稿されます。" },
  { view: "rejected", label: "ボツ", empty: "ボツの写真はありません", help: "ボツの写真は投稿されません。" },
];

/** 画面ごとに出す操作（先頭がいちばん大事な操作） */
const ACTIONS: Record<View, { action: Action; label: string; primary?: boolean; danger?: boolean }[]> = {
  pending: [
    { action: "approve", label: "承認", primary: true },
    { action: "reject", label: "ボツ", danger: true },
  ],
  stock: [
    { action: "auto", label: "自動投稿へ", primary: true },
    { action: "post", label: "今すぐ投稿" },
    { action: "discard", label: "ボツ", danger: true },
  ],
  auto: [
    { action: "post", label: "今すぐ投稿", primary: true },
    { action: "unauto", label: "ストックに戻す" },
  ],
  rejected: [],
};

const DONE: Record<Action, string> = {
  approve: "承認しました",
  reject: "ボツにしました",
  post: "投稿の列に入れました",
  auto: "自動投稿に入れました",
  unauto: "ストックに戻しました",
  discard: "ボツにしました",
};

const imageUrl = (id: string, thumb = false) => `/api/review/photos/${id}/image${thumb ? "?size=thumb" : ""}`;
const formatTime = (ms: number) =>
  new Date(ms).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

export function Review({ user }: { user: User }) {
  const [view, setView] = useState<View>(() => (new URLSearchParams(location.search).get("view") as View) || "pending");
  const [photos, setPhotos] = useState<Photo[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [viewing, setViewing] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const meta = VIEWS.find((v) => v.view === view)!;
  const actions = ACTIONS[view];

  const load = useCallback(async (v: View, before?: number) => {
    setLoading(true);
    setError("");
    try {
      const q = new URLSearchParams({ view: v, ...(before ? { before: String(before) } : {}) });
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
    history.replaceState(null, "", `/review?view=${view}`);
    void load(view);
  }, [view, load]);

  const toggle = (id: string) =>
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  async function act(ids: string[], action: Action) {
    if (action === "post" && !confirm(`${ids.length} 枚をすぐストーリーに投稿しますか？`)) return false;
    setBusy(true);
    setError("");
    try {
      const res =
        action === "approve" || action === "reject"
          ? await api<{ updated: string[]; skipped: string[] }>("/review/decide", { body: { ids, decision: action } })
          : await api<{ updated: string[]; skipped: string[] }>("/review/stock", { body: { ids, action } });
      const done = new Set([...res.updated, ...res.skipped]);
      setPhotos((ps) => ps.filter((p) => !done.has(p.id)));
      setSelected(new Set());
      setMessage(`${res.updated.length} 枚: ${DONE[action]}` +
        (res.skipped.length ? `（${res.skipped.length} 枚はほかの人が処理済み）` : ""));
      setTimeout(() => setMessage(""), 3000);
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "処理できませんでした");
      return false;
    } finally {
      setBusy(false);
    }
  }

  // ---- 1 枚ずつ確認 ----
  const current = viewing !== null ? photos[viewing] : undefined;
  if (current) {
    const actOne = async (a: Action) => {
      const idx = viewing!;
      if (await act([current.id], a)) setViewing(photos.length > 1 ? Math.min(idx, photos.length - 2) : null);
    };
    return (
      <div className="viewer">
        <div className="viewer-top">
          <button type="button" className="link" onClick={() => setViewing(null)} aria-label="閉じる"><IconClose /></button>
          <span className="small">{viewing! + 1} / {photos.length}</span>
          <span style={{ width: 24 }} />
        </div>
        <div className="viewer-img">
          <img src={imageUrl(current.id)} alt="写真の拡大表示" />
        </div>
        <div className="viewer-meta">
          {current.deviceName}・{formatTime(current.takenAt)}
          {current.format === "feed" && <span className="badge">通常投稿</span>}
          {current.hasText && <span className="badge">文字入り</span>}
          {current.instantRequested && current.status === "pending" && <span className="badge accent">すぐ投稿</span>}
          {view === "rejected" && current.reviewerName && <div>{current.reviewerName} さんがボツに</div>}
        </div>
        {error && <p className="error" role="alert" style={{ padding: "0 16px" }}>{error}</p>}
        {current.format === "feed" && (
          <CaptionEditor
            key={current.id}
            photo={current}
            editable={view !== "rejected"}
            onSaved={(caption) => setPhotos((ps) => ps.map((p) => (p.id === current.id ? { ...p, caption } : p)))}
          />
        )}
        {actions.length > 0 && (
          <div className="viewer-actions">
            {actions.filter((a) => !(a.action === "auto" && current.format === "feed")).map((a) => (
              <button key={a.action} type="button" className={a.primary ? "" : "secondary"} disabled={busy} onClick={() => actOne(a.action)}>
                {a.label}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ---- 一覧 ----
  const selecting = actions.length > 0 && photos.length > 0;
  return (
    <Shell
      user={user}
      title="写真"
      sub={`${user.name} さん（${user.role === "admin" ? "管理者" : "承認者"}）`}
      right={
        selecting ? (
          <button type="button" className="link" onClick={() => setSelected(selected.size === photos.length ? new Set() : new Set(photos.map((p) => p.id)))}>
            {selected.size === photos.length ? "選択を解除" : "すべて選択"}
          </button>
        ) : undefined
      }
    >
      <div className="tabs" role="tablist">
        {VIEWS.map((t) => (
          <button key={t.view} type="button" role="tab" aria-selected={view === t.view} className={view === t.view ? "tab is-active" : "tab"} onClick={() => setView(t.view)}>
            {t.label}
          </button>
        ))}
      </div>
      <p className="muted small" style={{ margin: 0 }}>{meta.help}</p>
      {message && <p className="notice" role="status">{message}</p>}
      {error && <p className="error" role="alert">{error}</p>}

      {!loading && photos.length === 0 && (
        <div className="empty">
          <IconImages size={48} />
          {meta.empty}
        </div>
      )}

      <div className="grid">
        {photos.map((p, i) => (
          <div key={p.id} className={`tile${selected.has(p.id) ? " is-selected" : ""}`}>
            <button type="button" className="tile-image" onClick={() => (selected.size > 0 ? toggle(p.id) : setViewing(i))} aria-label="拡大して見る">
              <img src={imageUrl(p.id, true)} alt="" loading="lazy" />
            </button>
            {selecting && (
              <label className="tile-check">
                <input type="checkbox" checked={selected.has(p.id)} onChange={() => toggle(p.id)} />
                <span className="sr-only">選択</span>
              </label>
            )}
            {(p.instantRequested && p.status === "pending") || p.format === "feed" ? (
              <span className="tile-badges">
                {p.format === "feed" && <span className="badge">投稿</span>}
                {p.instantRequested && p.status === "pending" && <span className="badge accent">すぐ投稿</span>}
              </span>
            ) : null}
            <span className="tile-meta">{p.deviceName}・{formatTime(p.takenAt)}</span>
          </div>
        ))}
      </div>

      {hasMore && (
        <button type="button" className="secondary" disabled={loading} onClick={() => load(view, photos.at(-1)?.takenAt)}>さらに読み込む</button>
      )}
      {loading && <p className="muted small" style={{ textAlign: "center" }}>読み込み中…</p>}

      {selected.size > 0 && (
        <div className="action-bar">
          <span className="small" style={{ whiteSpace: "nowrap" }}>{selected.size} 枚</span>
          {actions.map((a) => (
            <button key={a.action} type="button" className={a.primary ? "" : "secondary"} disabled={busy} onClick={() => act([...selected], a.action)}>
              <span className={a.danger ? "danger" : undefined}>{a.label}</span>
            </button>
          ))}
        </div>
      )}
    </Shell>
  );
}

/** 通常投稿のキャプション（承認する人が直せる） */
function CaptionEditor({ photo, editable, onSaved }: { photo: Photo; editable: boolean; onSaved: (c: string) => void }) {
  const [value, setValue] = useState(photo.caption ?? "");
  const [state, setState] = useState<"" | "saving" | "saved">("");
  const [error, setError] = useState("");
  const dirty = value.trim() !== (photo.caption ?? "");
  async function save() {
    setState("saving");
    setError("");
    try {
      const r = await api<{ caption: string }>(`/review/photos/${photo.id}/caption`, { method: "PUT", body: { caption: value } });
      onSaved(r.caption);
      setState("saved");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "保存できませんでした");
      setState("");
    }
  }
  if (!editable) return photo.caption ? <p className="viewer-meta" style={{ whiteSpace: "pre-wrap" }}>{photo.caption}</p> : null;
  return (
    <div className="viewer-caption">
      <textarea rows={3} maxLength={2200} value={value} placeholder="キャプション（空のままでも投稿できます）" onChange={(e) => { setValue(e.target.value); setState(""); }} />
      <div className="row spread">
        <span className="small" style={{ color: "#fffa" }}>{error || (state === "saved" ? "保存しました" : "承認する前に直せます")}</span>
        <button type="button" className="link" style={{ color: "#fff" }} disabled={!dirty || state === "saving"} onClick={save}>
          {state === "saving" ? "保存中…" : "キャプションを保存"}
        </button>
      </div>
    </div>
  );
}
