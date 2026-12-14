import { Hono } from "hono";
import { and, count, eq, gt } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { requireDevice } from "./devices";
import { sha256HexBytes } from "../lib/crypto";
import { err } from "../lib/http";
import { InvalidJpegError, sanitizeJpeg } from "../lib/jpeg";
import { getSettings } from "../lib/settings";
import { enqueueInstantPost } from "../lib/posts";
import { notifyPendingIfNeeded } from "../jobs/notifications";
import { processPostQueue } from "../jobs/posting";

const MAX_BYTES = 8 * 1024 * 1024; // Instagram の上限
const MAX_THUMB_BYTES = 200 * 1024;
const DAILY_LIMIT_PER_DEVICE = 300; // 招待リンク流出時の大量送信を抑える

/** 一覧表示用の縮小版は本体の隣に置く */
export const thumbKey = (r2Key: string) => r2Key.replace(/\.jpg$/, ".thumb.jpg");

export const photoRoutes = new Hono<AppEnv>();

async function readJpegPart(v: File | string | null, max: number) {
  if (!v || typeof v === "string") return null;
  if (v.size === 0 || v.size > max) return null;
  try {
    return sanitizeJpeg(new Uint8Array(await v.arrayBuffer()));
  } catch (e) {
    if (e instanceof InvalidJpegError) return null;
    throw e;
  }
}

/**
 * 撮影者からの写真の受け取り（multipart/form-data）
 *   image: ストーリーズ用の JPEG（1080×1920）
 *   thumb: 一覧表示用の縮小 JPEG
 *   takenAt: 撮影時刻（ミリ秒）, instant: "1" ならすぐ投稿
 * 再送で同じ写真が届いても二重登録しない（同じハッシュなら既存の写真を返す）。
 */
photoRoutes.post("/", requireDevice, async (c) => {
  const db = c.var.db;
  const device = c.var.device!;

  if (!c.req.header("content-type")?.startsWith("multipart/form-data")) {
    return err(c, 400, "invalid_type", "送信形式が正しくありません");
  }
  if (Number(c.req.header("content-length") ?? 0) > MAX_BYTES + MAX_THUMB_BYTES + 64 * 1024) {
    return err(c, 400, "too_large", "画像が大きすぎます（8 MB まで）");
  }

  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return err(c, 400, "invalid_form", "送信形式が正しくありません");
  }
  const jpeg = await readJpegPart(form.get("image"), MAX_BYTES);
  if (!jpeg) return err(c, 400, "invalid_jpeg", "画像を読み取れませんでした");
  const thumb = await readJpegPart(form.get("thumb"), MAX_THUMB_BYTES);
  if (!thumb) return err(c, 400, "invalid_thumb", "画像を読み取れませんでした");

  const sha256 = await sha256HexBytes(jpeg.bytes);
  const existing = await db
    .select({ id: schema.photos.id, status: schema.photos.status })
    .from(schema.photos)
    .where(eq(schema.photos.sha256, sha256))
    .get();
  if (existing) return c.json({ photo: existing, duplicate: true });

  const now = Date.now();
  const recent = await db
    .select({ n: count() })
    .from(schema.photos)
    .where(and(eq(schema.photos.deviceId, device.id), gt(schema.photos.uploadedAt, now - 86_400_000)))
    .get();
  if ((recent?.n ?? 0) >= DAILY_LIMIT_PER_DEVICE) {
    return err(c, 429, "rate_limited", "今日送れる枚数の上限です");
  }

  const takenRaw = Number(form.get("takenAt"));
  // 端末の時計を鵜呑みにしない（未来や 30 日より前は受信時刻にする）
  const takenAt =
    Number.isFinite(takenRaw) && takenRaw <= now + 5 * 60_000 && takenRaw > now - 30 * 86_400_000
      ? takenRaw
      : now;
  const instant = form.get("instant") === "1";

  const settings = await getSettings(db);
  const status = settings.approvalRequired ? "pending" : "approved";
  const id = crypto.randomUUID();
  const d = new Date(takenAt);
  const r2Key = `photos/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${id}.jpg`;
  const meta = { httpMetadata: { contentType: "image/jpeg" } };

  await Promise.all([c.env.PHOTOS.put(r2Key, jpeg.bytes, meta), c.env.PHOTOS.put(thumbKey(r2Key), thumb.bytes, meta)]);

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
      ...(status === "approved" && { reviewedAt: now }),
    })
    .onConflictDoNothing({ target: schema.photos.sha256 })
    .returning({ id: schema.photos.id })
    .get();

  if (!inserted) {
    // 同時に同じ写真が届いた場合。先に登録された方を返し、こちらの R2 オブジェクトは消す
    await c.env.PHOTOS.delete([r2Key, thumbKey(r2Key)]);
    const winner = await db
      .select({ id: schema.photos.id, status: schema.photos.status })
      .from(schema.photos)
      .where(eq(schema.photos.sha256, sha256))
      .get();
    return c.json({ photo: winner, duplicate: true });
  }

  // 承認なしの団体で「すぐ投稿」なら、そのまま投稿キューに入れる（投稿処理は Cron 側で実装予定）
  if (status === "approved" && instant) {
    await enqueueInstantPost(db, id);
    c.executionCtx.waitUntil(processPostQueue(c.env, db).catch((e) => console.error("[post]", e)));
  }
  // 承認待ちの通知は応答を待たせずに送る（10 分に 1 回まで）
  if (status === "pending") {
    c.executionCtx.waitUntil(notifyPendingIfNeeded(c.env, db).catch((e) => console.error("[notify]", e)));
  }

  return c.json({ photo: { id, status }, duplicate: false }, 201);
});
