import { useEffect, useRef, useState } from "react";
import type { Device } from "../lib/api";
import { composeStory, type ComposedImage } from "../lib/image";
import { enqueue, subscribe, type QueueState } from "../lib/uploadQueue";

// fromCamera: アプリから呼んだカメラで撮った写真。写真アプリに残らないため「端末に保存」を出す
type Shot = { image: ComposedImage; url: string; takenAt: number; original: File; fromCamera: boolean };

export function Camera({ device, onRevoked }: { device: Device; onRevoked: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState(false);
  const [shot, setShot] = useState<Shot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [queue, setQueue] = useState<QueueState | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [flash, setFlash] = useState("");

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
    setFlash(instant ? "送りました（すぐ投稿）" : "送りました");
    setTimeout(() => setFlash(""), 2500);
  }

  if (shot) {
    return (
      <main className="page stack">
        <p className="muted small">ストーリーズではこう見えます</p>
        <img className="story-preview" src={shot.url} alt="撮影した写真のプレビュー" />
        <button type="button" onClick={() => send(false)}>送る</button>
        <button type="button" className="secondary" onClick={() => send(true)}>すぐストーリーズに出す</button>
        {shot.fromCamera && (
          <button type="button" className="link" onClick={saveOriginal}>
            {saved ? "端末に保存しました" : "元の写真を端末にも保存"}
          </button>
        )}
        <button type="button" className="link" onClick={() => setShot(null)}>撮り直す</button>
      </main>
    );
  }

  return (
    <main className="page stack">
      <p className="muted small">{device.name} さん</p>
      <label className={`shutter${busy ? " is-busy" : ""}`}>
        {busy ? "準備中…" : "撮影する"}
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
      <label className="link-button">
        写真アプリから選ぶ
        <input
          ref={libraryRef}
          type="file"
          accept="image/*"
          hidden
          disabled={busy}
          onChange={(e) => onFile(e.target.files?.[0], false)}
        />
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      {flash && <p className="notice" role="status">{flash}</p>}
      <QueueStatus queue={queue} online={online} />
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
