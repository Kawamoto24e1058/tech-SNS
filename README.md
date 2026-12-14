# tech-SNS

撮るだけで団体の Instagram ストーリーズに投稿される PWA（テック部版）。設計は [docs/design.md](docs/design.md)。

## 開発

```bash
npm install
cp .dev.vars.example .dev.vars   # AUTH_SECRET などを設定（RESEND_API_KEY が空ならコードはログに出る）
npm run dev          # http://localhost:5173 （/api/health で API 確認）
npm run typecheck
npm run build
```

## 定期処理（Cron）をローカルで動かす

```bash
curl -X POST "http://localhost:5173/cdn-cgi/local/explorer/api/local/scheduled?worker=tech-sns" \
  -H 'content-type: application/json' -d '{"cron":"*/15 * * * *"}'
# 時刻を指定するときは "scheduled_time": <エポックミリ秒> を足す
```

## DB

```bash
npm run db:generate                     # schema.ts から migrations/ を生成
npm run db:migrate:local                # ローカルに適用（先に npm run dev を一度起動して DB を作る）
npm run db:migrate:remote -- <DB の ID> # 本番に適用
```

D1 / R2 は初回デプロイ（`npm run deploy`）で自動作成される。作成後に表示される D1 の ID を上記コマンドに渡す。
