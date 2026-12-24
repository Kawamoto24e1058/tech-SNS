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

## 認証 API（実装済み）

| メソッド・パス | 権限 | 内容 |
|---|---|---|
| POST /api/auth/login | なし | メールアドレス + パスワードでログイン。10 回失敗で 15 分ロック。未登録・未設定でも同じ応答 |
| POST /api/auth/otp/request | なし | パスワード設定用の確認コードをメールで送る。未登録でも同じ応答。1 分に 1 回・1 時間に 5 回まで |
| POST /api/auth/password/reset | なし | 確認コード + 新しいパスワード → 設定してログイン（ほかの端末のログインは切る）。コードは 5 回失敗で無効 |
| POST /api/auth/password/change | ログイン中 | 今のパスワード + 新しいパスワード |
| POST /api/auth/logout | なし | セッション失効 |
| GET /api/auth/me | なし | ログイン中の人（未ログインなら user: null） |
| POST /api/auth/passkey/login/options, /login/verify | なし | Face ID（パスキー）でログイン。メールアドレス入力なし（端末のパスキーから選ぶ） |
| POST /api/auth/passkey/register/options, /register/verify | ログイン中（ログインから 24 時間以内） | この端末のパスキーを登録（1 人 10 個まで） |
| GET /api/auth/passkey, DELETE /api/auth/passkey/:id | ログイン中 | 自分のパスキーの一覧・削除 |
| GET /api/devices/join-info | なし | 招待なしで参加できるか（設定 openJoin） |
| POST /api/devices/join | なし | 名前（+ 招待コード）→ 端末の鍵（この応答でのみ返す）。openJoin なら招待コード不要。同じ IP から 1 時間 5 台まで |
| GET /api/devices/me | 端末の鍵 | 端末情報 |
| GET/POST /api/admin/users, PATCH/DELETE /api/admin/users/:id | 管理者（追加・変更・無効化はログインから 24 時間以内） | 承認者・管理者の管理 |
| POST /api/admin/users/:id/revoke-sessions | 管理者 | その人のログインをすべて切る |
| GET/POST /api/admin/invites, DELETE /api/admin/invites/:id | 管理者 | 招待コード（既定 7 日、最大 30 日、回数上限任意） |
| GET /api/admin/club-link, POST（作る・作り直す。24 時間以内）, DELETE（止める） | 管理者 | 部の参加リンク（期限・人数なし。コードは AES-GCM で暗号化して保存し、管理者は何度でも表示できる）。使用中は「承認あり」を外せない |
| GET /api/manifest?join= | なし | ホーム画面用の設定。招待コードを開始 URL に入れ、追加したアプリでコードが入った状態にする |
| GET /api/admin/devices, PATCH（trusted）, DELETE /api/admin/devices/:id | 管理者 | 撮影者の端末・信頼済み（承認なしで投稿）・無効化 |
| GET /api/review/photos?view=pending\|stock\|auto\|rejected | 承認者 | 承認待ち / ストック（自動では出ない）/ 自動投稿の候補 / ボツ |
| PUT /api/review/photos/:id/caption | 承認者 | 通常投稿のキャプションを直す（投稿前のみ。2200 字・ハッシュタグ 30 個まで） |
| POST /api/review/stock | 承認者 | 承認済み・未投稿の写真に post（今すぐ）/ auto（自動投稿へ）/ unauto / discard（ボツ） |
| GET/POST /api/admin/library, DELETE /api/admin/library/:id | 管理者 | 自動投稿用の写真（告知画像など）。scheduledAt があれば日時指定、なければ自動投稿の候補（鮮度制限なし） |
| GET /api/admin/settings, PUT /api/admin/settings | 管理者（変更はログインから 24 時間以内） | 承認の有無・自動投稿の時刻（日本時間）・曜日・鮮度・遅延の閾値 |
| POST /api/photos | 端末の鍵 | 写真の受け取り（multipart: image・thumb・takenAt・instant。8 MB まで、1 端末 1 日 300 枚まで） |
| GET /api/review/photos?status=&before= | 承認者 | 写真の一覧（撮影時刻の新しい順に 60 枚ずつ） |
| GET /api/review/photos/:id/image(?size=thumb) | 承認者 | 画像の配信（R2 から。端末にのみキャッシュ） |
| POST /api/review/decide | 承認者 | まとめて承認・却下（承認待ちのものだけ更新する先勝ち。処理済みは skipped） |

安全対策:
- パスワードは PBKDF2-SHA256（10 万回）+ AUTH_SECRET の HMAC で保存。8 文字以上・よくあるもの・メールアドレスを含むものは不可
- ワンタイムコード・招待コードは HMAC（AUTH_SECRET）、セッション ID・端末の鍵は SHA-256 で保存
- Cookie は HttpOnly・SameSite=Lax、HTTPS では `__Host-sid`
- 書き込み系は同一オリジンのみ受け付け（hono/csrf + Origin / Sec-Fetch-Site の確認）
- 最初の管理者は BOOTSTRAP_ADMIN_EMAIL（管理者が 0 人のときだけ有効）
- パスキー: 公開鍵のみ保存。本人確認（Face ID 等）必須。チャレンジは D1 に置き 1 回で削除・5 分で失効（ID は `__Host-wa` Cookie）
- 管理者の「ログアウトさせる」と無効化では、その人のパスキーも削除する（次はメールのコードから）
- パスキーは任意（「ログイン設定」から登録）。iPhone にパスワードを保存していれば、Face ID で自動入力されるため

## 画面（実装済み・見た目は仮）

| パス | 内容 |
|---|---|
| / | 入口。端末の鍵があれば撮影画面、ログイン済みなら /review へ |
| /login | メール入力 → 6 桁コード入力（再送は 60 秒後から、`?next=` で戻り先指定） |
| /join | iPhone の Safari ならホーム画面追加の案内とコードのコピー、ホーム画面から開けば参加フォーム |
| /admin | 管理画面（管理者のみ）。招待 QR の発行・無効化、撮影者の端末の無効化、メンバーの追加・権限変更・強制ログアウト・削除、設定 |
| /review | 承認画面。承認待ち・承認済み・却下のタブ、サムネイル一覧、まとめて承認・却下、拡大して 1 枚ずつ判断 |

- 重要操作で `reauth_required` が返ると、再ログイン画面へ移り、ログイン後に元の画面（タブ）へ戻る
- 管理者に無効化された端末は、理由を表示して参加画面へ移す
- 端末の鍵は IndexedDB に保存（Service Worker からも読めるように）
- ホーム画面用に manifest.webmanifest を用意。アイコンはデザイン確定時に追加する

## 撮影（実装済み）

- カメラは `<input type="file" capture="environment">` で iPhone 標準カメラを呼ぶ（画質は OS 標準、ホーム画面 PWA の getUserMedia の不具合を避ける）。撮影後に「写真を使用」を押す手間が 1 回増える
- 端末側で 1080×1920（9:16）に合成: 写真全体を中央、余白はぼかした写真。向きは EXIF に従って補正。canvas で描き直すため EXIF は消える
- プレビューで「送る」「すぐストーリーズに出す」「撮り直す」を選ぶ
- 送信待ちは IndexedDB に保存し、送信成功で消す。起動時・電波復帰時・画面復帰時・失敗から 30 秒後に再送
- サーバー側でも APP1（EXIF・XMP）、APP3〜15、COM を除去してから R2 に保存（ICC プロファイルは残す）
- 同じ画像（SHA-256 一致）は二重登録せず、既存の写真を返す（再送しても安全）
- 承認ありなら pending、承認なしなら approved。承認なしで「すぐ投稿」なら投稿キューに入れる
- 原本の扱い（A＋B）: アプリのカメラで撮った写真はカメラロールに残らないため、プレビューに「元の写真を端末にも保存」（共有メニュー経由）を出す。標準カメラで撮ってから「写真アプリから選ぶ」こともできる
- 一覧用に 270×480 の縮小版も端末で作り、本体と一緒に送る（R2 では `<id>.thumb.jpg`）

## 通知（実装済み）

Discord Webhook（`DISCORD_WEBHOOK_URL`）。未設定ならログに出す。メンションは `DISCORD_ADMIN_MENTION` のみ（allowed_mentions で制限）。

| 通知 | タイミング |
|---|---|
| 承認待ち（新着枚数・すぐ投稿の枚数・承認画面のリンク） | 写真の受信時と 15 分ごとの Cron。10 分に 1 回まで |
| 毎朝の動作確認（承認待ち・直近 24 時間の投稿・失敗・保存量） | 日本時間 8 時台に 1 回。保存量 8 割超えや失敗があればメンション |
| 問題（投稿の失敗・連携切れ） | 発生時にメンション（投稿処理の実装時に使用） |
| テスト通知 | 管理画面の設定タブから |

## 投稿（実装済み・Meta 実機は未検証）

- 連携: 管理画面「投稿」タブ → Instagram の許可画面（Instagram Login、scope: instagram_business_basic, instagram_business_content_publish）→ `/api/instagram/callback` で短期 → 長期トークン（約 60 日）に交換。トークンは AUTH_SECRET から HKDF で導いた鍵で AES-GCM 暗号化して保存
- 画像の受け渡し: R2 は公開しない。Worker が `/api/media/<id>.jpg?exp=&sig=`（1 時間有効・HMAC 署名・承認済みのみ）で返し、この URL を image_url に渡す
- 処理: `queued` → コンテナ作成（media_type=STORIES）→ `container_created` → status_code が FINISHED になるまで最大 4 回確認 → media_publish → `published`
- 起動: 15 分ごとの Cron と、「すぐ投稿」が決まった直後。二重実行は D1 のロック（5 分）で防ぐ。1 回 3 件まで
- 失敗時: 画像の不備・一時障害は 5 分・10 分後にやり直し、3 回で `failed` と通知。連携切れ・投稿数の上限は残りも止めて通知（同じ内容は 1 日 1 回）。予定から閾値（既定 120 分）以上遅れたら `needs_review`
- 自動ピック: 設定の時刻（日本時間）・曜日の 15 分枠で 1 回、承認済み・未投稿・鮮度内の写真からランダムに 1 枚
- トークン更新: 残り 30 日を切ったら 1 日 1 回まで更新。失敗・期限切れは通知
- 管理画面「投稿」タブ: 連携の状態（期限）、連携・再連携・解除、投稿の状況、失敗・確認待ちの「今すぐ出す」「取りやめ」

### 実機検証で確かめること（追加）

- Instagram Login の許可 URL・トークン交換・長期化・更新のエンドポイントと応答の形
- `/me?fields=user_id,username` の user_id で投稿できるか
- Worker の署名付き URL（クエリ付き）から Meta が画像を取得できるか
- 1080×1920 の JPEG がストーリーズでどう表示されるか、コンテナの準備にかかる時間
- API バージョンを指定しない呼び出しで問題ないか（必要なら IG_API_VERSION を設定）

## 未着手（次の作業）

1. Meta 開発者アカウントでの実機検証（上記）
2. デザインの調整
3. 写真の保存期間による整理・バックアップ（GitHub Actions）（9:16 加工・EXIF 除去・IndexedDB 一時保存・再送）
4. 承認画面・設定画面
5. Cron の投稿処理・トークン自動更新・死活通知

## 自動投稿に出る写真のルール
- 自動投稿（autopick）は `photos.auto_post = 1` の写真だけを使う。人が「自動投稿へ」を選んだもの、または管理者が日時なしで登録したもの。
- 撮影者の「ストックに保存」、承認しただけの写真、ボツ（rejected）は自動では出ない。信頼済みの撮影者でも同じ。

## 文字入れと通常投稿
- Instagram の API ではストーリーズにスタンプや文字を付けられないため、文字は端末で画像に描き込んでから送る（`has_text = 1`）。
- 通常投稿（フィード）は 4:5（1080×1350）。キャプションは `photos.caption`。投稿キューは `posts.target = 'feed'`。
- 信頼済み（幹部のみを想定。承認者も幹部）は、文字入り・通常投稿も承認なしですぐ投稿。
- それ以外の撮影者は、文字入りと通常投稿をいつでも承認に通す（団体の設定で承認を外していても）。
- 通常投稿は自動投稿（autopick）の候補にしない。出すときは承認または「今すぐ投稿」で人が選ぶ。
- サーバーは縦横比を確認する（ストーリー 9:16、通常投稿 4:5。誤差 2% まで）。
