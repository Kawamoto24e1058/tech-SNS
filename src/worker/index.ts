import { Hono } from "hono";

const app = new Hono<{ Bindings: Env }>();

app.get("/api/health", (c) => c.json({ ok: true }));

export default {
  fetch: app.fetch,
  // 15 分ごとに起動: 自動ピック・投稿キュー処理・トークン更新・死活通知（未実装）
  async scheduled(_controller, _env, _ctx) {},
} satisfies ExportedHandler<Env>;
