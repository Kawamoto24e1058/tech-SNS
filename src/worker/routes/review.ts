import { Hono } from "hono";
import { and, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { requireUser } from "../auth/session";
import { err, readJson } from "../lib/http";
import { audit } from "../lib/audit";
import { enqueueInstantPost } from "../lib/posts";
import { thumbKey } from "./photos";
import { processPostQueue } from "../jobs/posting";

const PAGE_SIZE = 60;
const MAX_BATCH = 100;
const STATUSES = ["pending", "approved", "rejected"] as const;
type Status = (typeof STATUSES)[number];

export const reviewRoutes = new Hono<AppEnv>();
reviewRoutes.use("*", requireUser("approver"));

/** 写真の一覧。?status=pending|approved|rejected&before=<takenAt> で古い方へページ送り */
reviewRoutes.get("/photos", async (c) => {
  const status = (STATUSES as readonly string[]).includes(c.req.query("status") ?? "")
    ? (c.req.query("status") as Status)
    : "pending";
  const before = Number(c.req.query("before"));

  const rows = await c.var.db
    .select({
      id: schema.photos.id,
      takenAt: schema.photos.takenAt,
      status: schema.photos.status,
      instantRequested: schema.photos.instantRequested,
      deviceName: schema.devices.name,
      reviewedAt: schema.photos.reviewedAt,
      reviewerName: schema.users.name,
    })
    .from(schema.photos)
    .innerJoin(schema.devices, eq(schema.devices.id, schema.photos.deviceId))
    .leftJoin(schema.users, eq(schema.users.id, schema.photos.reviewedBy))
    .where(
      and(
        eq(schema.photos.status, status),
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
