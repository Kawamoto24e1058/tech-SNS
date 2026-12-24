import { Hono } from "hono";
import { and, desc, eq, inArray, isNull, lt, notExists, sql } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { requireUser } from "../auth/session";
import { err, readJson } from "../lib/http";
import { audit } from "../lib/audit";
import { enqueueInstantPost } from "../lib/posts";
import { MAX_CAPTION, thumbKey } from "./photos";
import { processPostQueue } from "../jobs/posting";

const PAGE_SIZE = 60;
const MAX_BATCH = 100;

export const reviewRoutes = new Hono<AppEnv>();
reviewRoutes.use("*", requireUser("approver"));

// pending: 承認待ち / stock: 承認済みで、まだ投稿も自動投稿の指定もしていない / auto: 自動投稿の候補 / rejected: ボツ
const VIEWS = ["pending", "stock", "auto", "rejected"] as const;
type View = (typeof VIEWS)[number];

/** 写真の一覧。?view=pending|stock|auto|rejected&before=<takenAt> で古い方へページ送り */
reviewRoutes.get("/photos", async (c) => {
  const db = c.var.db;
  const raw = c.req.query("view") ?? c.req.query("status") ?? "";
  const view: View = (VIEWS as readonly string[]).includes(raw) ? (raw as View) : "pending";
  const before = Number(c.req.query("before"));
  const notPosted = notExists(db.select({ x: sql`1` }).from(schema.posts).where(eq(schema.posts.photoId, schema.photos.id)));
  const byView = {
    pending: eq(schema.photos.status, "pending"),
    stock: and(eq(schema.photos.status, "approved"), eq(schema.photos.autoPost, false), notPosted),
    auto: and(eq(schema.photos.status, "approved"), eq(schema.photos.autoPost, true), notPosted),
    rejected: eq(schema.photos.status, "rejected"),
  }[view];

  const rows = await db
    .select({
      id: schema.photos.id,
      takenAt: schema.photos.takenAt,
      status: schema.photos.status,
      instantRequested: schema.photos.instantRequested,
      autoPost: schema.photos.autoPost,
      format: schema.photos.format,
      caption: schema.photos.caption,
      hasText: schema.photos.hasText,
      deviceName: schema.devices.name,
      reviewedAt: schema.photos.reviewedAt,
      reviewerName: schema.users.name,
    })
    .from(schema.photos)
    .innerJoin(schema.devices, eq(schema.devices.id, schema.photos.deviceId))
    .leftJoin(schema.users, eq(schema.users.id, schema.photos.reviewedBy))
    .where(
      and(
        byView,
        isNull(schema.photos.deletedAt),
        Number.isFinite(before) && before > 0 ? lt(schema.photos.takenAt, before) : undefined,
      ),
    )
    .orderBy(desc(schema.photos.takenAt))
    .limit(PAGE_SIZE + 1)
    .all();

  const hasMore = rows.length > PAGE_SIZE;
  return c.json({ photos: rows.slice(0, PAGE_SIZE), hasMore });
});

/** 画像の配信（承認者のみ）。?size=thumb で縮小版 */
reviewRoutes.get("/photos/:id/image", async (c) => {
  const photo = await c.var.db
    .select({ r2Key: schema.photos.r2Key })
    .from(schema.photos)
    .where(and(eq(schema.photos.id, c.req.param("id")), isNull(schema.photos.deletedAt)))
    .get();
  if (!photo) return err(c, 404, "not_found", "見つかりません");

  const key = c.req.query("size") === "thumb" ? thumbKey(photo.r2Key) : photo.r2Key;
  const obj = await c.env.PHOTOS.get(key);
  if (!obj) return err(c, 404, "not_found", "見つかりません");
  return new Response(obj.body, {
    headers: {
      "content-type": "image/jpeg",
      // 中身は変わらないので端末にキャッシュさせる。共有キャッシュには載せない
      "cache-control": "private, max-age=86400, immutable",
      etag: obj.httpEtag,
    },
  });
});

/**
 * 承認・却下（まとめて可）。承認待ちのものだけを更新する先勝ち方式で、
 * ほかの承認者が先に処理した写真は skipped として返す。
 */
reviewRoutes.post("/decide", async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  const decision = body.decision === "approve" ? "approved" : body.decision === "reject" ? "rejected" : null;
  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.filter((v): v is string => typeof v === "string"))]
    : [];
  if (!decision) return err(c, 400, "invalid_decision", "承認か却下かを指定してください");
  if (ids.length === 0 || ids.length > MAX_BATCH) {
    return err(c, 400, "invalid_ids", `写真を 1〜${MAX_BATCH} 枚選んでください`);
  }

  const user = c.var.user!;
  const updated = await db
    .update(schema.photos)
    .set({ status: decision, reviewedBy: user.id, reviewedAt: Date.now() })
    .where(and(inArray(schema.photos.id, ids), eq(schema.photos.status, "pending"), isNull(schema.photos.deletedAt)))
    .returning({ id: schema.photos.id, instantRequested: schema.photos.instantRequested })
    .all();

  if (decision === "approved") {
    const instant = updated.filter((p) => p.instantRequested);
    for (const p of instant) await enqueueInstantPost(db, p.id);
    if (instant.length > 0) {
      c.executionCtx.waitUntil(processPostQueue(c.env, db).catch((e) => console.error("[post]", e)));
    }
  }
  const updatedIds = updated.map((p) => p.id);
  if (updatedIds.length > 0) {
    await audit(db, user.id, decision === "approved" ? "photo.approve" : "photo.reject", null, { ids: updatedIds });
  }
  return c.json({ updated: updatedIds, skipped: ids.filter((id) => !updatedIds.includes(id)) });
});

/**
 * 承認済みでまだ投稿していない写真の扱いを決める（まとめて可）。
 *   post: 今すぐ投稿 / auto: 自動投稿の候補に入れる / unauto: 候補から外す（ストックに戻す） / discard: ボツにする
 */
reviewRoutes.post("/stock", async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  const action = ["post", "auto", "unauto", "discard"].includes(body.action as string) ? (body.action as string) : null;
  const ids = Array.isArray(body.ids) ? [...new Set(body.ids.filter((v): v is string => typeof v === "string"))] : [];
  if (!action) return err(c, 400, "invalid_action", "操作を指定してください");
  if (ids.length === 0 || ids.length > MAX_BATCH) return err(c, 400, "invalid_ids", `写真を 1〜${MAX_BATCH} 枚選んでください`);

  const user = c.var.user!;
  const notPosted = notExists(db.select({ x: sql`1` }).from(schema.posts).where(eq(schema.posts.photoId, schema.photos.id)));
  const target = and(inArray(schema.photos.id, ids), eq(schema.photos.status, "approved"), isNull(schema.photos.deletedAt), notPosted);

  let updated: { id: string }[];
  if (action === "post") {
    updated = await db.select({ id: schema.photos.id }).from(schema.photos).where(target).all();
    for (const p of updated) await enqueueInstantPost(db, p.id);
    if (updated.length) c.executionCtx.waitUntil(processPostQueue(c.env, db).catch((e) => console.error("[post]", e)));
  } else if (action === "auto") {
    // 通常投稿の写真は自動投稿に入れない（ずっと残るので、出すときは人が選ぶ）
    updated = await db
      .update(schema.photos)
      .set({ autoPost: true })
      .where(and(target, eq(schema.photos.format, "story")))
      .returning({ id: schema.photos.id })
      .all();
  } else {
    const set =
      action === "discard"
        ? { status: "rejected" as const, reviewedBy: user.id, reviewedAt: Date.now() }
        : { autoPost: action === "auto" };
    updated = await db.update(schema.photos).set(set).where(target).returning({ id: schema.photos.id }).all();
  }
  const updatedIds = updated.map((p) => p.id);
  if (updatedIds.length) await audit(db, user.id, `photo.${action}`, null, { ids: updatedIds });
  return c.json({ updated: updatedIds, skipped: ids.filter((id) => !updatedIds.includes(id)) });
});

/** 通常投稿のキャプションを直す（投稿前のみ） */
reviewRoutes.put("/photos/:id/caption", async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  if (typeof body.caption !== "string") return err(c, 400, "invalid", "キャプションが正しくありません");
  const caption = body.caption.trim().slice(0, MAX_CAPTION);
  if ((caption.match(/#[^\s#]+/g)?.length ?? 0) > 30) return err(c, 400, "too_many_hashtags", "ハッシュタグは 30 個までです");
  const notPosted = notExists(db.select({ x: sql`1` }).from(schema.posts).where(eq(schema.posts.photoId, schema.photos.id)));
  const updated = await db
    .update(schema.photos)
    .set({ caption: caption || null })
    .where(and(eq(schema.photos.id, c.req.param("id")), eq(schema.photos.format, "feed"), isNull(schema.photos.deletedAt), notPosted))
    .returning({ id: schema.photos.id })
    .get();
  if (!updated) return err(c, 404, "not_found", "投稿前の通常投稿の写真が見つかりません");
  await audit(db, c.var.user!.id, "photo.caption", updated.id);
  return c.json({ ok: true, caption });
});
