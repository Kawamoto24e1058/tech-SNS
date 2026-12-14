import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "tech-sns",
    compatibilityDate: "2026-12-01",
    entrypoint: "src/worker/index.ts",
    observability: { enabled: true },
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    // Cron の時刻は UTC。15 分ごとに起動し、自動ピックの時刻判定は D1 の設定（日本時間）と照合する
    triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
    env: {
      APP_ORIGIN: bindings.text("http://localhost:5173"),
      // D1 / R2 は初回デプロイ時に自動作成される（id 未指定）
      DB: bindings.d1({ name: "tech-sns" }),
      PHOTOS: bindings.r2({ name: "tech-sns-photos" }),
    },
  },
});
