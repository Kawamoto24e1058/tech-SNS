# 設計メモ（テック部版）

要項書（写真自動投稿アプリ 要項書）を前提に、決定済みの事項と DB 設計をまとめる。

## 決定事項

| 項目 | 決定 |
|---|---|
| 対象 | テック部のみで設計。宗教法人向け（有償）は同じコードを別環境に導入する |
| 投稿先 | ストーリーズのみ（フィードは運用開始後）。キャプション機能は外す |
| 端末 | iPhone 中心。PWA を第一候補とし、検証結果次第で Expo（React Native）へ |
| 撮影者 | ログイン不要。招待コード → 端末ごとの鍵（DB にはハッシュのみ） |
| 参加手順 | 先にホーム画面へ追加 → PWA 内で招待コードを入力（Safari と PWA は保存領域が別のため） |
| 承認者・管理者 | メールのワンタイムコード（6 桁）。承認者は最大 5 人程度、管理者が登録 |
| ログイン維持 | 最終利用から 30 日（使うたびに延長）。管理系の重要操作はログインから 24 時間以内に限る |
| 承認者の利用 | Discord 通知 → Safari で承認画面を開く（ホーム画面追加は不要） |
| 承認ルール | 1 人の承認で投稿へ進む。同時操作は先勝ち。操作は audit_logs に記録 |
| 承認のタイミング | 写真を蓄積する段階で承認し、自動ピックは承認済みの写真から選ぶ |
| ドメイン | 独自ドメインを 1 つ取得（メール送信・R2 の配信に使用） |

## 技術構成

- Cloudflare Workers 1 つで PWA（静的アセット）と API を配信（`cloudflare.config.ts`）
- 画面: Vite + React + TypeScript（PWA 化は vite-plugin-pwa）
- API: Hono / DB: D1 + Drizzle ORM / 画像: R2（非公開。投稿時のみ署名付き URL）
- 認証: 自前実装（Web Crypto + D1）/ メール: Resend
- 定期処理: Cron（15 分ごと。時刻は UTC）
- 通知: Discord Webhook / バックアップ: GitHub Actions で毎日 D1 を書き出し

## テーブル

定義は `src/worker/db/schema.ts`、マイグレーションは `migrations/`。

| テーブル | 役割 |
|---|---|
| users | 承認者・管理者（role: admin / approver） |
| otp_codes | ワンタイムコード（ハッシュ、10 分、5 回まで） |
| sessions | ログインセッション（ID はハッシュで保存、30 日スライド） |
| invites | 撮影者の招待コード（期限・回数上限・無効化） |
| devices | 撮影者の端末（端末ごとの鍵のハッシュ） |
| photos | 写真（9:16・EXIF 除去済み JPEG、状態 pending / approved / rejected） |
| posts | 投稿キュー（queued → container_created → published / failed / needs_review） |
| settings | 団体設定（承認の有無、自動ピックの時刻・曜日・鮮度、遅延の閾値） |
| ig_account | 連携中の Instagram アカウント（トークンは AES-GCM で暗号化） |
| audit_logs | 承認・管理操作の記録 |

### 状態の流れ

```
撮影 → photos(pending) ──承認──→ photos(approved) ──自動ピック / すぐ投稿──→ posts(queued)
         │ 承認なし設定なら直接 approved                                    │
         └──却下──→ photos(rejected)                                        ↓
                                    Cron: コンテナ作成 → 公開 → posts(published)
                                    失敗: 再試行 → 上限で failed（Discord 通知）
                                    予定から大きく遅延: needs_review（承認者に再確認）
```

## 未着手（次の作業）

1. Meta 開発者アカウントでの実機検証（ストーリーズ投稿、署名付き URL の取得可否）
2. 認証 API（ワンタイムコード発行・照合、セッション）
3. 撮影画面（9:16 加工・EXIF 除去・IndexedDB 一時保存・再送）
4. 承認画面・設定画面
5. Cron の投稿処理・トークン自動更新・死活通知
