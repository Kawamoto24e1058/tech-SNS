import { Hono } from "hono";
import { and, count, eq, gt } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { requireDevice } from "./devices";
import { sha256HexBytes } from "../lib/crypto";
import { err } from "../lib/http";
import { InvalidJpegError, sanitizeJpeg } from "../lib/jpeg";
import { getSettings } from "../lib/settings";

const MAX_BYTES = 8 * 1024 * 1024; // Instagram の上限
const DAILY_LIMIT_PER_DEVICE = 300; // 招待リンク流出時の大量送信を抑える

export const photoRoutes = new Hono<AppEnv>();

/**
 * 撮影者からの写真の受け取り。本文は JPEG そのもの。
 * 再送で同じ写真が届いても二重登録しない（同じハッシュなら既存の写真を返す）。
 */
photoRoutes.post("/", requireDevice, async (c) => {
  const db = c.var.db;
  const device = c.var.device!;

  if (!c.req.header("content-type")?.startsWith("image/jpeg")) {
    return err(c, 400, "invalid_type", "JPEG 画像を送ってください");
  }
  const declared = Number(c.req.header("content-length") ?? 0);
  if (declared > MAX_BYTES) return err(c, 400, "too_large", "画像が大きすぎます（8 MB まで）");

  const raw = new Uint8Array(await c.req.arrayBuffer());
  if (raw.length === 0 || raw.length > MAX_BYTES) {
    return err(c, 400, "too_large", "画像が大きすぎます（8 MB まで）");
  }

  let jpeg;
  try {
    jpeg = sanitizeJpeg(raw);
  } catch (e) {
    if (e instanceof InvalidJpegError) return err(c, 400, "invalid_jpeg", "画像を読み取れませんでした");
    throw e;
  }

  const sha256 = await sha256HexBytes(jpeg.bytes);

  const existing = await db
    .select({ id: schema.photos.id, status: schema.photos.status })
    .from(schema.photos)
    .where(eq(schema.photos.sha256, sha256))
    .get();
  if (existing) return c.json({ photo: existing, duplicate: true });

  const since = Date.now() - 24 * 60 * 60 * 1000;
  const recent = await db
    .select({ n: count() })
    .from(schema.photos)
    .where(and(eq(schema.photos.deviceId, device.id), gt(schema.photos.uploadedAt, since)))
    .get();
  if ((recent?.n ?? 0) >= DAILY_LIMIT_PER_DEVICE) {
    return err(c, 429, "rate_limited", "今日送れる枚数の上限です");
  }

  const takenHeader = Number(c.req.header("x-taken-at"));
  const now = Date.now();
  // 端末の時計を鵜呑みにしない（未来や 30 日より前は受信時刻にする）
  const takenAt =
    Number.isFinite(takenHeader) && takenHeader <= now + 5 * 60_000 && takenHeader > now - 30 * 86_400_000
      ? takenHeader
      : now;
  const instant = c.req.header("x-instant") === "1";

  const settings = await getSettings(db);
  const status = settings.approvalRequired ? "pending" : "approved";
  const id = crypto.randomUUID();
  const d = new Date(takenAt);
  const r2Key = `photos/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${id}.jpg`;

  await c.env.PHOTOS.put(r2Key, jpeg.bytes, { httpMetadata: { contentType: "image/jpeg" } });

  const inserted = await db
    .insert(schema.photos)
    .values({
      id,
      deviceId: device.id,
      r2Key,
      sha256,
      width: jpeg.width,
      height: jpeg.height,
      bytes: jpeg.bytes.length,
      takenAt,
      uploadedAt: now,
      status,
      instantRequested: instant,
    })
    .onConflictDoNothing({ target: schema.photos.sha256 })
    .returning({ id: schema.photos.id })
    .get();

  if (!inserted) {
    // 同時に同じ写真が届いた場合。先に登録された方を返し、こちらの R2 オブジェクトは消す
    await c.env.PHOTOS.delete(r2Key);
    const winner = await db
      .select({ id: schema.photos.id, status: schema.photos.status })
      .from(schema.photos)
      .where(eq(schema.photos.sha256, sha256))
      .get();
    return c.json({ photo: winner, duplicate: true });
  }

  // 承認なしの団体で「すぐ投稿」なら、そのまま投稿キューに入れる（投稿処理は Cron 側で実装予定）
  if (status === "approved" && instant) {
    await db
      .insert(schema.posts)
      .values({ id: crypto.randomUUID(), photoId: id, kind: "instant", status: "queued", scheduledAt: now })
      .onConflictDoNothing();
  }

  return c.json({ photo: { id, status }, duplicate: false }, 201);
});
