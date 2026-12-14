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

## Instagram・Discord を偽のサーバーで試す

本物の Meta / Discord につながずに、連携・投稿・通知の流れを確かめられる。

```bash
node scripts/dev/mock-meta.mjs &                       # 127.0.0.1:8789
node scripts/dev/mock-discord.mjs /tmp/discord.jsonl & # 127.0.0.1:8788
```

`.dev.vars` に次を設定して `npm run dev` を再起動する（本番では IG_*_BASE は設定しない）。

```
IG_APP_ID=123
IG_APP_SECRET=sec
IG_GRAPH_BASE=http://127.0.0.1:8789
IG_OAUTH_BASE=http://127.0.0.1:8789
IG_TOKEN_BASE=http://127.0.0.1:8789
DISCORD_WEBHOOK_URL=http://127.0.0.1:8788/hook
```

偽の Meta の動作は `curl "127.0.0.1:8789/__mode?m=ok|fail|auth|ratelimit"` で切り替え、呼ばれた内容は `/__log` で見られる。

## DB

```bash
npm run db:generate                     # schema.ts から migrations/ を生成
npm run db:migrate:local                # ローカルに適用（先に npm run dev を一度起動して DB を作る）
npm run db:migrate:remote -- <DB の ID> # 本番に適用
```

本番の D1 の ID は `cloudflare.config.ts` に書いてある（`0a0b55f9-3553-4646-adf8-f26e0c59a0ac`）。

## 本番（https://tech-sns.momotech.workers.dev）

```bash
npm run deploy                          # ビルドして Worker をデプロイ（cron もこれで登録される）
npx cf workers secrets update --worker tech-sns --type secret_text   # 秘密情報を変える（使い方は --help）
```

- 秘密情報（`AUTH_SECRET` など）はすべて必須扱い。使わないものも空文字で登録してある
- 本番では `IG_GRAPH_BASE` / `IG_OAUTH_BASE` / `IG_TOKEN_BASE` は空のままにする（空なら本物の Meta に繋ぐ）
- ログインコードのメールは Gmail から送る（無料・1 日 500 通まで）。`SMTP_USER`（Gmail アドレス）と `SMTP_PASS`（アプリパスワード）を登録する
- `SMTP_*` も `RESEND_API_KEY` も空の間は、ログインコードはメールで送られず Worker のログに出る
- プレビュー URL は本番と同じ D1/R2 を使うため無効にしている
- 最初の管理者 2 名は D1 に直接登録済み（BOOTSTRAP_ADMIN_EMAIL は空）。以降のメンバー追加は管理画面から
- メール未設定の間のログインコードは、Cloudflare ダッシュボード → Workers → tech-sns → ログ（Observability）で `[mail:dev]` を検索して確認する
