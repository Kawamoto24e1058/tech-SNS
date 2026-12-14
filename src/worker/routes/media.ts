import { Hono } from "hono";
import { and, eq, isNull } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { verifyMediaSignature } from "../lib/mediaUrl";

export const mediaRoutes = new Hono<AppEnv>();

/**
 * Meta が投稿時に画像を取りに来る URL（ログイン不要・署名と期限で守る）。
 * 承認済みの写真だけを返す。署名が違えば 404 にして、存在の有無も分からないようにする。
 */
mediaRoutes.get("/:file", async (c) => {
  const id = c.req.param("file").replace(/\.jpg$/, "");
  const exp = Number(c.req.query("exp"));
  const sig = c.req.query("sig") ?? "";
  const notFound = () => c.text("Not Found", 404);
  if (!(await verifyMediaSignature(c.env, id, exp, sig))) return notFound();

  const photo = await c.var.db
    .select({ r2Key: schema.photos.r2Key })
    .from(schema.photos)
    .where(and(eq(schema.photos.id, id), eq(schema.photos.status, "approved"), isNull(schema.photos.deletedAt)))
    .get();
  if (!photo) return notFound();
  const obj = await c.env.PHOTOS.get(photo.r2Key);
  if (!obj) return notFound();
  return new Response(obj.body, {
    headers: {
      "content-type": "image/jpeg",
      "content-length": String(obj.size),
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex",
    },
  });
});
