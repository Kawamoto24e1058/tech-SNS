import { createStore, del, entries, get, set } from "idb-keyval";
import { getDeviceToken } from "./device";

// 送信待ちの写真を IndexedDB に置き、通信できるときに順に送る。
// iOS は裏側での再送（Background Sync）に対応していないため、
// アプリを開いたとき・通信が戻ったとき・画面に戻ったときに送り直す。

export type QueueItem = {
  id: string;
  data: ArrayBuffer; // Blob より ArrayBuffer の方が古い Safari の IndexedDB で安定する
  thumb: ArrayBuffer;
  takenAt: number;
  instant: boolean;
  format?: "story" | "feed"; // 古い送信待ちにはない（ストーリー扱い）
  caption?: string;
  hasText?: boolean;
  createdAt: number;
  attempts: number;
  lastError?: string;
};

export type PhotoStatus = "pending" | "approved" | "rejected";

export type QueueState = {
  pending: number;
  uploading: boolean;
  lastResult?: { status: PhotoStatus; duplicate: boolean; at: number };
  rejected: number; // サーバーに受け付けられず破棄した枚数
  deviceRevoked: boolean;
};

const store = createStore("tech-sns-uploads", "queue");
let state: QueueState = { pending: 0, uploading: false, rejected: 0, deviceRevoked: false };
const listeners = new Set<(s: QueueState) => void>();
let running = false;
let retryTimer: ReturnType<typeof setTimeout> | undefined;

function emit(patch: Partial<QueueState>) {
  state = { ...state, ...patch };
  listeners.forEach((l) => l(state));
}

export function subscribe(fn: (s: QueueState) => void) {
  listeners.add(fn);
  fn(state);
  return () => {
    listeners.delete(fn);
  };
}

async function count() {
  return (await entries(store)).length;
}

export async function enqueue(
  blob: Blob,
  thumb: Blob,
  takenAt: number,
  instant: boolean,
  extra: { format?: "story" | "feed"; caption?: string; hasText?: boolean } = {},
) {
  const item: QueueItem = {
    id: crypto.randomUUID(),
    data: await blob.arrayBuffer(),
    thumb: await thumb.arrayBuffer(),
    takenAt,
    instant,
    ...extra,
    createdAt: Date.now(),
    attempts: 0,
  };
  await set(item.id, item, store);
  emit({ pending: await count() });
  void flush();
}

/** 送信待ちを古い順に送る。同時に 2 つ走らないようにする */
export async function flush(): Promise<void> {
  if (running) return;
  running = true;
  clearTimeout(retryTimer);
  emit({ uploading: true, pending: await count() });
  try {
    const token = await getDeviceToken();
    if (!token) return;
    const items = (await entries<string, QueueItem>(store))
      .map(([, v]) => v)
      .sort((a, b) => a.createdAt - b.createdAt);

    for (const item of items) {
      const form = new FormData();
      form.append("image", new Blob([item.data], { type: "image/jpeg" }), "image.jpg");
      form.append("thumb", new Blob([item.thumb], { type: "image/jpeg" }), "thumb.jpg");
      form.append("takenAt", String(item.takenAt));
      form.append("instant", item.instant ? "1" : "0");
      form.append("format", item.format ?? "story");
      if (item.caption) form.append("caption", item.caption);
      if (item.hasText) form.append("hasText", "1");
      let res: Response;
      try {
        res = await fetch("/api/photos", {
          method: "POST",
          headers: { authorization: `Bearer ${token}` },
          body: form,
        });
      } catch {
        // 通信できない: 残りも送れないので、少し待ってからやり直す
        await markFailed(item, "network");
        scheduleRetry();
        return;
      }

      if (res.ok) {
        const body = (await res.json()) as { photo: { status: PhotoStatus }; duplicate: boolean };
        await del(item.id, store);
        emit({
          pending: await count(),
          lastResult: { status: body.photo.status, duplicate: body.duplicate, at: Date.now() },
        });
      } else if (res.status === 401) {
        emit({ deviceRevoked: true });
        return;
      } else if (res.status === 400) {
        // 画像が壊れているなど、送り直しても通らないもの
        await del(item.id, store);
        emit({ pending: await count(), rejected: state.rejected + 1 });
      } else {
        // 429・5xx などは時間をおいて再送
        await markFailed(item, `http ${res.status}`);
        scheduleRetry();
        return;
      }
    }
  } finally {
    running = false;
    emit({ uploading: false, pending: await count() });
  }
}

async function markFailed(item: QueueItem, reason: string) {
  const cur = await get<QueueItem>(item.id, store);
  if (cur) await set(item.id, { ...cur, attempts: cur.attempts + 1, lastError: reason }, store);
}

function scheduleRetry() {
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => void flush(), 30_000);
}

let started = false;

/** 参加済みの端末で呼ぶ。2 回目以降は送信のやり直しだけ行う */
export function startUploader() {
  if (started) return void flush();
  started = true;
  window.addEventListener("online", () => void flush());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") void flush();
  });
  void flush();
}
