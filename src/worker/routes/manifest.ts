import { Hono } from "hono";
import type { AppEnv } from "../env";

/**
 * ホーム画面に追加するときの設定（Web App Manifest）。
 * iPhone は Safari とホーム画面のアプリで保存領域が別なので、
 * 招待コードを開始 URL に入れて、追加したアプリを開いたときにコードが入った状態にする。
 */
export const manifestRoutes = new Hono<AppEnv>();

manifestRoutes.get("/", (c) => {
  const code = (c.req.query("join") ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const startUrl = code.length === 10 ? `/join?code=${code}` : c.req.query("start") === "join" ? "/join" : "/";
  c.header("content-type", "application/manifest+json; charset=utf-8");
  c.header("cache-control", "no-store");
  return c.body(
    JSON.stringify({
      name: "テック部 ストーリーズ",
      short_name: "ストーリーズ",
      start_url: startUrl,
      scope: "/",
      display: "standalone",
      background_color: "#ffffff",
      theme_color: "#2563eb",
      lang: "ja",
      icons: [
        { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        { src: "/icon-512-maskable.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    }),
  );
});
