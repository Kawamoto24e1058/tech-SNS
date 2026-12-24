import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { and, desc, eq, inArray } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { requireRecentAuth, requireUser } from "../auth/session";
import { randomToken, safeEqual } from "../lib/crypto";
import { err } from "../lib/http";
import { audit } from "../lib/audit";
import { authorizeUrl, exchangeCode } from "../instagram/client";
import { saveAccount } from "../instagram/account";
import { processPostQueue } from "../jobs/posting";

const STATE_COOKIE = "ig_oauth_state";
const redirectUri = (env: Env) => `${env.APP_ORIGIN}/api/instagram/callback`;

export const instagramRoutes = new Hono<AppEnv>();
instagramRoutes.use("*", requireUser("admin"));

/** 連携の状態 */
instagramRoutes.get("/", async (c) => {
  const row = await c.var.db
    .select({
      username: schema.igAccount.username,
      tokenExpiresAt: schema.igAccount.tokenExpiresAt,
      updatedAt: schema.igAccount.updatedAt,
    })
    .from(schema.igAccount)
    .where(eq(schema.igAccount.id, 1))
    .get();
  return c.json({ account: row ?? null, configured: Boolean(c.env.IG_APP_ID && c.env.IG_APP_SECRET) });
});

/** 連携を始めてよいか（ログインから 24 時間以内か）を画面から先に確かめる */
instagramRoutes.get("/connect-check", requireRecentAuth, (c) => c.json({ ok: true }));

/** 連携開始: Instagram の許可画面へ移る（重要操作） */
instagramRoutes.get("/connect", requireRecentAuth, (c) => {
  if (!c.env.IG_APP_ID || !c.env.IG_APP_SECRET) {
    return c.redirect("/admin?tab=posts&ig=not_configured");
  }
  const state = randomToken(24);
  setCookie(c, STATE_COOKIE, state, {
    httpOnly: true,
    secure: new URL(c.req.url).protocol === "https:",
    sameSite: "Lax", // Instagram から戻るトップレベルの移動では送られる
    path: "/api/instagram",
    maxAge: 600,
  });
  return c.redirect(authorizeUrl(c.env, redirectUri(c.env), state));
});

/** Instagram から戻ってくる先 */
instagramRoutes.get("/callback", requireRecentAuth, async (c) => {
  const expected = getCookie(c, STATE_COOKIE) ?? "";
  deleteCookie(c, STATE_COOKIE, { path: "/api/instagram" });
  const state = c.req.query("state") ?? "";
  if (!expected || !safeEqual(state, expected)) return c.redirect("/admin?tab=posts&ig=invalid_state");
  if (c.req.query("error")) return c.redirect("/admin?tab=posts&ig=denied");

  // Instagram は code の末尾に "#_" を付けることがある
  const code = (c.req.query("code") ?? "").replace(/#_$/, "");
  if (!code) return c.redirect("/admin?tab=posts&ig=denied");
  try {
    const r = await exchangeCode(c.env, code, redirectUri(c.env));
    await saveAccount(c.env, c.var.db, { ...r, connectedBy: c.var.user!.id });
    await audit(c.var.db, c.var.user!.id, "ig.connect", null, { username: r.username });
  } catch (e) {
    console.error("[ig] connect failed", e instanceof Error ? e.message : e);
    return c.redirect("/admin?tab=posts&ig=failed");
  }
  return c.redirect("/admin?tab=posts&ig=connected");
});

instagramRoutes.delete("/", requireRecentAuth, async (c) => {
  await c.var.db.delete(schema.igAccount).where(eq(schema.igAccount.id, 1));
  await audit(c.var.db, c.var.user!.id, "ig.disconnect");
  return c.json({ ok: true });
});

// ---- 投稿の状況 ----

instagramRoutes.get("/posts", async (c) => {
  const posts = await c.var.db
    .select({
      id: schema.posts.id,
      photoId: schema.posts.photoId,
      kind: schema.posts.kind,
      target: schema.posts.target,
      status: schema.posts.status,
      scheduledAt: schema.posts.scheduledAt,
      publishedAt: schema.posts.publishedAt,
      attempts: schema.posts.attempts,
      lastError: schema.posts.lastError,
    })
    .from(schema.posts)
    .orderBy(desc(schema.posts.createdAt))
    .limit(50)
    .all();
  return c.json({ posts });
});

/** 失敗・保留の投稿をやり直す（今すぐ） */
instagramRoutes.post("/posts/:id/retry", async (c) => {
  const db = c.var.db;
  const updated = await db
    .update(schema.posts)
    .set({ status: "queued", scheduledAt: Date.now(), attempts: 0, containerId: null, lastError: null })
    .where(and(eq(schema.posts.id, c.req.param("id")), inArray(schema.posts.status, ["failed", "needs_review"])))
    .returning({ id: schema.posts.id })
    .get();
  if (!updated) return err(c, 409, "not_retryable", "この投稿はやり直せません");
  await audit(db, c.var.user!.id, "post.retry", updated.id);
  c.executionCtx.waitUntil(processPostQueue(c.env, db).catch((e) => console.error("[post]", e)));
  return c.json({ ok: true });
});

/** 失敗・保留・待機中の投稿を取りやめる（写真はそのまま） */
instagramRoutes.delete("/posts/:id", async (c) => {
  const db = c.var.db;
  const deleted = await db
    .delete(schema.posts)
    .where(and(eq(schema.posts.id, c.req.param("id")), inArray(schema.posts.status, ["failed", "needs_review", "queued"])))
    .returning({ id: schema.posts.id })
    .get();
  if (!deleted) return err(c, 409, "not_cancellable", "この投稿は取りやめられません");
  await audit(db, c.var.user!.id, "post.cancel", deleted.id);
  return c.json({ ok: true });
});
