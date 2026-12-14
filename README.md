# tech-SNS

撮るだけで団体の Instagram ストーリーズに投稿される PWA（テック部版）。設計は [docs/design.md](docs/design.md)。

## 開発

```bash
npm install
npm run dev          # http://localhost:5173 （/api/health で API 確認）
npm run typecheck
npm run build
```

## DB

```bash
npm run db:generate                     # schema.ts から migrations/ を生成
npm run db:migrate:local -- <DB の ID>  # ローカルに適用（cf CLI は DB の ID が必要）
npm run db:migrate:remote -- <DB の ID> # 本番に適用
```

D1 / R2 は初回デプロイ（`npm run deploy`）で自動作成される。作成後に表示される D1 の ID を上記コマンドに渡す。
