import { and, count, eq, gt, gte, isNull, max, sum } from "drizzle-orm";
import { schema, type DB } from "../db";
import { notifyDiscord } from "../lib/discord";
import { getState, setState } from "../lib/state";

const MINUTE = 60_000;
const PENDING_THROTTLE = 10 * MINUTE; // 承認待ちの通知は 10 分に 1 回まで
const R2_FREE_BYTES = 10 * 1024 ** 3; // R2 無料枠 10 GB
const THUMB_OVERHEAD = 1.05; // 縮小版の分（概算）

/** 日本時間の日付と時刻 */
export function jst(now: number) {
  const d = new Date(now + 9 * 60 * MINUTE);
  return {
    date: d.toISOString().slice(0, 10),
    hhmm: d.toISOString().slice(11, 16),
    minutes: d.getUTCHours() * 60 + d.getUTCMinutes(),
    weekday: d.getUTCDay(),
  };
}

const pendingWhere = () => and(eq(schema.photos.status, "pending"), isNull(schema.photos.deletedAt));

/**
 * 新しい承認待ちの写真があれば知らせる（10 分に 1 回まで）。
 * 写真の受信時と Cron の両方から呼ぶ。受信時に間引かれた分は次の Cron で拾う。
 */
export async function notifyPendingIfNeeded(env: Env, db: DB, now = Date.now()) {
  const lastAt = Number(await getState(db, "notify.pending.at")) || 0;
  if (now - lastAt < PENDING_THROTTLE) return;
  const lastSeen = Number(await getState(db, "notify.pending.lastUploadedAt")) || 0;

  const fresh = await db
    .select({ n: count(), latest: max(schema.photos.uploadedAt) })
    .from(schema.photos)
    .where(and(pendingWhere(), gt(schema.photos.uploadedAt, lastSeen)))
    .get();
  if (!fresh || fresh.n === 0) return;

  const [total, instant] = await Promise.all([
    db.select({ n: count() }).from(schema.photos).where(pendingWhere()).get(),
    db.select({ n: count() }).from(schema.photos).where(and(pendingWhere(), eq(schema.photos.instantRequested, true))).get(),
  ]);

  const lines = [
    `📷 承認待ちの写真が ${total?.n ?? 0} 枚あります（新着 ${fresh.n} 枚）`,
    ...(instant?.n ? [`うち「すぐ投稿」が ${instant.n} 枚あります`] : []),
    `${env.APP_ORIGIN}/review`,
  ];
  // 先に記録してから送る（送信失敗のたびに送り直して大量通知にならないように）
  await setState(db, "notify.pending.at", String(now));
  await setState(db, "notify.pending.lastUploadedAt", String(fresh.latest ?? now));
  await notifyDiscord(env, lines.join("\n"));
}

/** 毎朝 8 時台（日本時間）に 1 回、動作状況を送る。届かない日は停止を疑う */
export async function sendDailyHeartbeat(env: Env, db: DB, now = Date.now()) {
  const t = jst(now);
  if (t.minutes < 8 * 60 || t.minutes >= 9 * 60) return;
  if ((await getState(db, "notify.heartbeat.date")) === t.date) return;
  await setState(db, "notify.heartbeat.date", t.date);

  const since = now - 24 * 60 * MINUTE;
  const [pending, published, failed, stored] = await Promise.all([
    db.select({ n: count() }).from(schema.photos).where(pendingWhere()).get(),
    db.select({ n: count() }).from(schema.posts).where(and(eq(schema.posts.status, "published"), gte(schema.posts.publishedAt, since))).get(),
    db.select({ n: count() }).from(schema.posts).where(eq(schema.posts.status, "failed")).get(),
    db.select({ bytes: sum(schema.photos.bytes) }).from(schema.photos).where(isNull(schema.photos.deletedAt)).get(),
  ]);
  const usedBytes = Number(stored?.bytes ?? 0) * THUMB_OVERHEAD;
  const ratio = usedBytes / R2_FREE_BYTES;
  const failedCount = failed?.n ?? 0;

  const lines = [
    "✅ 正常に動作中です",
    `承認待ち ${pending?.n ?? 0} 枚 / 直近 24 時間の投稿 ${published?.n ?? 0} 件 / 未解決の失敗 ${failedCount} 件`,
    `写真の保存量 ${(usedBytes / 1024 ** 3).toFixed(2)} GB（無料枠の ${Math.round(ratio * 100)}%）`,
  ];
  if (ratio >= 0.8) lines.push("⚠ 保存量が無料枠の 8 割を超えました。古い写真の整理を検討してください");
  if (failedCount > 0) lines.push(`⚠ 投稿に失敗したままの写真があります: ${env.APP_ORIGIN}/admin?tab=posts`);
  await notifyDiscord(env, lines.join("\n"), { mention: ratio >= 0.8 || failedCount > 0 });
}

/** 失敗や連携切れなど、管理者の対応が必要なとき */
export async function notifyProblem(env: Env, message: string) {
  await notifyDiscord(env, `⚠ ${message}`, { mention: true });
}
