import { useEffect, useRef, useState } from "react";
import type { Device } from "../lib/api";
import { composeStory, type ComposedImage } from "../lib/image";
import { enqueue, subscribe, type QueueState } from "../lib/uploadQueue";

type Shot = { image: ComposedImage; url: string; takenAt: number };

export function Camera({ device, onRevoked }: { device: Device; onRevoked: () => void }) {
  const inputRef = useRef<HTMLInputElement>(null);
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

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError("");
    setBusy(true);
    try {
      const takenAt = Date.now();
      const image = await composeStory(file);
      setShot({ image, url: URL.createObjectURL(image.blob), takenAt });
    } catch {
      setError("写真を読み込めませんでした。もう一度撮影してください");
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = ""; // 同じ写真を続けて選べるように
    }
  }

  async function send(instant: boolean) {
    if (!shot) return;
    await enqueue(shot.image.blob, shot.takenAt, instant);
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
          onChange={(e) => onFile(e.target.files?.[0])}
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
