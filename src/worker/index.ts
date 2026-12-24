import { Hono } from "hono";
import { csrf } from "hono/csrf";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { createDb } from "./db";
import type { AppEnv } from "./env";
import { loadSession } from "./auth/session";
import { authRoutes } from "./routes/auth";
import { passkeyRoutes } from "./routes/passkey";
import { manifestRoutes } from "./routes/manifest";
import { deviceRoutes } from "./routes/devices";
import { adminRoutes } from "./routes/admin";
import { photoRoutes } from "./routes/photos";
import { reviewRoutes } from "./routes/review";
import { runScheduled } from "./jobs/scheduled";
import { mediaRoutes } from "./routes/media";
import { instagramRoutes } from "./routes/instagram";

const app = new Hono<AppEnv>().basePath("/api");

app.use("*", secureHeaders());
// Cookie 認証の API を他サイトから叩かれないよう、Origin / Sec-Fetch-Site を確認する
app.use("*", csrf());
// csrf() はフォーム形式の送信だけを見る。JSON の送信も含め、書き込み系は同一オリジンに限る（多層防御）
app.use("*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("origin");
    const site = c.req.header("sec-fetch-site");
    if ((origin && origin !== new URL(c.req.url).origin) || site === "cross-site") {
      return c.json({ error: { code: "forbidden_origin", message: "不正なリクエストです" } }, 403);
    }
  }
  await next();
});
app.use("*", async (c, next) => {
  c.set("db", createDb(c.env.DB));
  await next();
});
app.use("*", loadSession);

app.get("/health", (c) => c.json({ ok: true }));
app.route("/manifest", manifestRoutes);
app.route("/auth/passkey", passkeyRoutes);
app.route("/auth", authRoutes);
app.route("/devices", deviceRoutes);
app.route("/admin", adminRoutes);
app.route("/photos", photoRoutes);
app.route("/review", reviewRoutes);
app.route("/media", mediaRoutes);
app.route("/instagram", instagramRoutes);

app.notFound((c) => c.json({ error: { code: "not_found", message: "見つかりません" } }, 404));
app.onError((e, c) => {
  // csrf() などが投げる HTTPException は、その状態コード（403 など）のまま返す
  if (e instanceof HTTPException) {
    return c.json({ error: { code: "forbidden", message: "不正なリクエストです" } }, e.status);
  }
  console.error(e);
  return c.json({ error: { code: "internal", message: "エラーが発生しました" } }, 500);
});

export default {
  fetch: app.fetch,
  // 15 分ごとに起動（cloudflare.config.ts の triggers）
  async scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(env, controller.scheduledTime));
  },
} satisfies ExportedHandler<Env>;
