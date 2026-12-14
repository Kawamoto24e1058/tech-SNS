import { bindings, defineConfig, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "tech-sns",
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"], // worker-mailer（SMTP 送信）が使う
    entrypoint: "src/worker/index.ts",
    observability: { enabled: true },
    workersDev: true,
    // プレビュー URL は本番と同じ D1/R2 を使うため無効にする
    previewUrls: false,
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*"],
    },
    // Cron の時刻は UTC。15 分ごとに起動し、自動ピックの時刻判定は D1 の設定（日本時間）と照合する
    triggers: [triggers.scheduled({ schedule: "*/15 * * * *" })],
    env: {
      APP_ORIGIN: bindings.secret(), // 公開 URL。本番: https://tech-sns.momotech.workers.dev / ローカル: .dev.vars で http://localhost:5173
      // 秘密情報は .dev.vars（ローカル）と Secrets（本番）で設定する
      AUTH_SECRET: bindings.secret(), // ワンタイムコード・招待コードの HMAC 鍵（32 バイト以上の乱数）
      RESEND_API_KEY: bindings.secret(), // 未設定ならメールを送らずログに出す（開発用）
      MAIL_FROM: bindings.secret(), // 例: "テック部 <noreply@example.com>"（SMTP のときは名前部分だけ使う）
      // Gmail から送る場合: SMTP_USER=送信に使う Gmail アドレス / SMTP_PASS=アプリパスワード（16 文字）
      SMTP_HOST: bindings.secret(), // 空なら smtp.gmail.com（465 番・TLS）。"host:port" も可
      SMTP_USER: bindings.secret(),
      SMTP_PASS: bindings.secret(),
      BOOTSTRAP_ADMIN_EMAIL: bindings.secret(), // 最初の管理者のメールアドレス
      DISCORD_WEBHOOK_URL: bindings.secret(), // 未設定なら通知をログに出す（開発用）
      DISCORD_ADMIN_MENTION: bindings.secret(), // 例: "<@ユーザーID>" または "<@&ロールID>"
      IG_APP_ID: bindings.secret(), // Meta のアプリの Instagram アプリ ID
      IG_APP_SECRET: bindings.secret(), // 同 Instagram アプリシークレット
      // Instagram API の接続先（本番では設定しない。テストで偽のサーバーを指すときだけ .dev.vars で設定）
      // text() で書いた値は .dev.vars で上書きできないため、secret() にしている
      IG_GRAPH_BASE: bindings.secret(),
      IG_OAUTH_BASE: bindings.secret(),
      IG_TOKEN_BASE: bindings.secret(),
      IG_API_VERSION: bindings.secret(), // 例: "v23.0"。未設定なら Meta 側の既定
      DB: bindings.d1({ name: "tech-sns", id: "0a0b55f9-3553-4646-adf8-f26e0c59a0ac" }),
      PHOTOS: bindings.r2({ name: "tech-sns-photos" }),
    },
  },
});
