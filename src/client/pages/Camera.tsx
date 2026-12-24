import { useEffect, useRef, useState } from "react";
import { api, type Device, type Rules } from "../lib/api";
import { composeStory, type ComposedImage } from "../lib/image";
import { enqueue, subscribe, type QueueState } from "../lib/uploadQueue";

// fromCamera: アプリから呼んだカメラで撮った写真。写真アプリに残らないため「端末に保存」を出す
type Shot = { image: ComposedImage; url: string; takenAt: number; original: File; fromCamera: boolean };

const GUIDE_KEY = "camera-guide-seen";

/** 投稿ルールを、撮る人向けの一文にする */
function ruleText(rules: Rules | null): { send: string; instant: string; after: string } {
  const times = rules?.autopickEnabled && rules.autopickTimes.length ? `${rules.autopickTimes.join("・")} ごろ` : "";
  if (!rules) return { send: "", instant: "", after: "送りました" };
  if (rules.approvalRequired) {
    return {
      send: times ? `承認されたら、${times}に投稿` : "承認されたら、管理者が決めたタイミングで投稿",
      instant: "承認されたら、すぐに投稿",
      after: "送りました。承認されると投稿されます",
    };
  }
  return {
    send: times ? `${times}に投稿` : "管理者が決めたタイミングで投稿",
    instant: "すぐに投稿",
    after: "送りました",
  };
}

export function Camera({ device, rules: initialRules, onRevoked }: { device: Device; rules: Rules | null; onRevoked: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState(false);
  const [shot, setShot] = useState<Shot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [queue, setQueue] = useState<QueueState | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [flash, setFlash] = useState("");
  const [rules, setRules] = useState<Rules | null>(initialRules);
  const [guide, setGuide] = useState(() => localStorage.getItem(GUIDE_KEY) !== "1");

  // 参加した直後は起動時に読めていないので、ここで投稿ルールを読む
  useEffect(() => {
    if (rules) return;
    api<{ rules: Rules }>("/devices/me", { device: true }).then((r) => setRules(r.rules)).catch(() => {});
  }, [rules]);
  const text = ruleText(rules);

  const closeGuide = () => {
    localStorage.setItem(GUIDE_KEY, "1");
    setGuide(false);
  };

  useEffect(() => subscribe(setQueue), []);
  useEffect(() => {
    if (queue?.deviceRevoked) onRevoked();
  }, [queue?.deviceRevoked, onRevoked]);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  async function onFile(file: File | undefined, fromCamera: boolean) {
    if (!file) return;
    setError("");
    setBusy(true);
    setSaved(false);
    try {
      // 写真アプリから選んだ場合はファイルの日時を撮影時刻とみなす（古すぎる日時はサーバー側で受信時刻に置き換える）
      const takenAt = fromCamera ? Date.now() : file.lastModified || Date.now();
      const image = await composeStory(file);
      setShot({ image, url: URL.createObjectURL(image.blob), takenAt, original: file, fromCamera });
    } catch {
      setError("写真を読み込めませんでした。もう一度撮影してください");
    } finally {
      setBusy(false);
      // 同じ写真を続けて選べるように
      if (inputRef.current) inputRef.current.value = "";
      if (libraryRef.current) libraryRef.current.value = "";
    }
  }

  /** 元の写真を写真アプリに保存する（共有メニューの「画像を保存」） */
  async function saveOriginal() {
    if (!shot) return;
    const file = shot.original;
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    try {
      if (nav.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        setSaved(true);
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return; // 共有メニューを閉じただけ
    }
    // 共有に対応していない端末ではダウンロードにする
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name || `photo-${shot.takenAt}.jpg`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    setSaved(true);
  }

  async function send(instant: boolean) {
    if (!shot) return;
    await enqueue(shot.image.blob, shot.image.thumb, shot.takenAt, instant);
    setShot(null);
    setFlash(instant ? `${text.after}（すぐ投稿で送りました）` : text.after);
    setTimeout(() => setFlash(""), 4000);
  }

  if (guide) return <Guide rules={rules} onClose={closeGuide} />;

  if (shot) {
    return (
      <main className="page stack">
        <h1 className="screen-title">この写真を送りますか？</h1>
        <img className="story-preview" src={shot.url} alt="撮影した写真のプレビュー" />
        <p className="muted small" style={{ margin: 0, textAlign: "center" }}>ストーリーズではこのように表示されます</p>
        <button type="button" className="two-line" onClick={() => send(false)}>
          送る
          {text.send && <span className="btn-sub">{text.send}</span>}
        </button>
        <button type="button" className="secondary two-line" onClick={() => send(true)}>
          すぐ投稿してほしい
          {text.instant && <span className="btn-sub">{text.instant}</span>}
        </button>
        <div className="row spread">
          <button type="button" className="link" onClick={() => setShot(null)}>撮り直す</button>
          {shot.fromCamera && (
            <button type="button" className="link" onClick={saveOriginal}>
              {saved ? "端末に保存しました" : "元の写真を端末にも保存"}
            </button>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="page stack">
      <div className="row spread">
        <span className="muted small">{device.name} さん</span>
        <button type="button" className="link small" onClick={() => setGuide(true)}>使い方</button>
      </div>
      <label className={`shutter${busy ? " is-busy" : ""}`}>
        <span className="shutter-icon" aria-hidden="true">
          <img src="/icon-192.png" alt="" width={72} height={72} />
        </span>
        <span>{busy ? "準備中…" : "撮影する"}</span>
        {!busy && <span className="shutter-sub">タップするとカメラが開きます</span>}
        <input
          ref={inputRef}
          type="file"
          accept="image/*"
          capture="environment"
          hidden
          disabled={busy}
          onChange={(e) => onFile(e.target.files?.[0], true)}
        />
      </label>
      <label className="pick-button">
        撮った写真から選ぶ
        <input
          ref={libraryRef}
          type="file"
          accept="image/*"
          hidden
          disabled={busy}
          onChange={(e) => onFile(e.target.files?.[0], false)}
        />
      </label>
      {text.send && <p className="muted small" style={{ margin: 0, textAlign: "center" }}>送った写真は、{text.send}されます</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {flash && <p className="notice" role="status">{flash}</p>}
      <QueueStatus queue={queue} online={online} />
    </main>
  );
}

/** はじめて開いたとき（と「使い方」）の説明 */
function Guide({ rules, onClose }: { rules: Rules | null; onClose: () => void }) {
  const approval = rules?.approvalRequired ?? true;
  return (
    <main className="page stack">
      <h1 className="screen-title">使い方</h1>
      <ol className="guide">
        <li>
          <strong>「撮影する」を押して撮る</strong>
          <span>カメラが開きます。前に撮った写真を送るときは「撮った写真から選ぶ」。</span>
        </li>
        <li>
          <strong>確認して「送る」</strong>
          <span>ストーリーズの縦長サイズに自動で整えます。電波がなくても、つながったら自動で送ります。</span>
        </li>
        <li>
          <strong>{approval ? "承認されたら投稿" : "自動で投稿"}</strong>
          <span>
            {approval
              ? "承認する人が確認してから、部の Instagram ストーリーズに投稿されます。"
              : "部の Instagram ストーリーズに投稿されます。"}
            急ぎのときは「すぐ投稿してほしい」を選んでください。
          </span>
        </li>
      </ol>
      <p className="muted small" style={{ margin: 0 }}>写った人が嫌がる写真や、個人情報が写った写真は送らないでください。</p>
      <button type="button" onClick={onClose}>はじめる</button>
    </main>
  );
}

function QueueStatus({ queue, online }: { queue: QueueState | null; online: boolean }) {
  if (!queue) return null;
  const lines: string[] = [];
  if (!online) lines.push("電波がありません。写真は端末に保存し、つながったら自動で送ります");
  if (queue.pending > 0) lines.push(`未送信 ${queue.pending} 枚${queue.uploading ? "（送信中）" : ""}`);
  else if (queue.lastResult) {
    lines.push(
      queue.lastResult.duplicate
        ? "この写真は送信済みです"
        : queue.lastResult.status === "pending"
          ? "送信済み。承認されると投稿されます"
          : "送信済み",
    );
  }
  if (queue.rejected > 0) lines.push(`送れなかった写真が ${queue.rejected} 枚あります`);
  if (lines.length === 0) return null;
  return (
    <div className="card small" data-testid="queue-status">
      {lines.map((l) => <p key={l} style={{ margin: 0 }}>{l}</p>)}
    </div>
  );
}
