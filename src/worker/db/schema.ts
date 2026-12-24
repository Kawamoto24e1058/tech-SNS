import { sql } from "drizzle-orm";
import { index, integer, sqliteTable, text, uniqueIndex } from "drizzle-orm/sqlite-core";

// 時刻はすべて UNIX エポックのミリ秒（UTC）で保存する
const now = sql`(unixepoch() * 1000)`;

/** 承認者・管理者（人）。撮影者は users ではなく devices で表す */
export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  name: text("name").notNull(),
  role: text("role", { enum: ["admin", "approver"] }).notNull(),
  createdAt: integer("created_at").notNull().default(now),
  disabledAt: integer("disabled_at"),
  passwordHash: text("password_hash"), // 未設定なら null（初回はメールのコードで設定）
  passwordUpdatedAt: integer("password_updated_at"),
  failedLogins: integer("failed_logins").notNull().default(0), // 10 回で 15 分ロック
  lockedUntil: integer("locked_until"),
});

/** メールのワンタイムコード。コードはハッシュのみ保存する */
export const otpCodes = sqliteTable(
  "otp_codes",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    codeHash: text("code_hash").notNull(),
    attempts: integer("attempts").notNull().default(0), // 5 回で無効
    expiresAt: integer("expires_at").notNull(), // 発行から 10 分
    consumedAt: integer("consumed_at"),
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [index("otp_codes_email_idx").on(t.email, t.createdAt)],
);

/** ログインセッション。Cookie には ID の元値、DB にはハッシュを保存する */
export const sessions = sqliteTable(
  "sessions",
  {
    idHash: text("id_hash").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id),
    createdAt: integer("created_at").notNull().default(now), // 重要操作の再確認（24 時間以内）に使う
    lastSeenAt: integer("last_seen_at").notNull().default(now),
    expiresAt: integer("expires_at").notNull(), // 最終利用から 30 日（使うたびに延長）
    revokedAt: integer("revoked_at"),
    userAgent: text("user_agent"),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

/** 撮影者の招待コード（QR）。期限付き・管理者が無効化できる */
export const invites = sqliteTable("invites", {
  id: text("id").primaryKey(),
  codeHash: text("code_hash").notNull().unique(),
  createdBy: text("created_by").notNull().references(() => users.id),
  expiresAt: integer("expires_at").notNull(),
  maxUses: integer("max_uses"), // null = 無制限
  useCount: integer("use_count").notNull().default(0),
  revokedAt: integer("revoked_at"),
  createdAt: integer("created_at").notNull().default(now),
  // club: 部の参加リンク（期限・人数なし。管理者があとから見られるようコードを暗号化して持つ）/ temp: 期限付きの招待
  kind: text("kind", { enum: ["club", "temp"] }).notNull().default("temp"),
  codeCiphertext: text("code_ciphertext"),
  codeIv: text("code_iv"),
});

/** 撮影者の端末。端末ごとの鍵（ハッシュ）で識別する */
export const devices = sqliteTable("devices", {
  id: text("id").primaryKey(),
  name: text("name").notNull(), // 撮影者が参加時に入力する表示名
  tokenHash: text("token_hash").notNull().unique(),
  inviteId: text("invite_id").references(() => invites.id), // 招待なしで参加したときは null
  joinIpHash: text("join_ip_hash"), // 参加の回数制限用（IP の HMAC。IP そのものは保存しない）
  /** 信頼済み: この端末の写真は承認なしで投稿される */
  trusted: integer("trusted", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at").notNull().default(now),
  lastSeenAt: integer("last_seen_at"),
  revokedAt: integer("revoked_at"),
});

/** 撮影された写真。R2 には 9:16 に加工・EXIF 除去済みの JPEG だけを置く */
export const photos = sqliteTable(
  "photos",
  {
    id: text("id").primaryKey(),
    deviceId: text("device_id").notNull().references(() => devices.id),
    r2Key: text("r2_key").notNull().unique(),
    sha256: text("sha256").notNull().unique(), // 同じ写真の二重登録を防ぐ
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    bytes: integer("bytes").notNull(),
    takenAt: integer("taken_at").notNull(),
    uploadedAt: integer("uploaded_at").notNull().default(now),
    status: text("status", { enum: ["pending", "approved", "rejected"] }).notNull(),
    instantRequested: integer("instant_requested", { mode: "boolean" }).notNull().default(false), // 撮影者が「すぐ投稿」を選んだか
    // device: 撮影者が撮った写真 / library: 管理者が自動投稿用に登録した写真（告知画像など。鮮度の制限なし）
    source: text("source", { enum: ["device", "library"] }).notNull().default("device"),
    /** 自動投稿に使ってよいと、承認者・管理者が選んだか（選ばれていないストックは自動では出ない） */
    autoPost: integer("auto_post", { mode: "boolean" }).notNull().default(false),
    /** story: 9:16 のストーリーズ用 / feed: 4:5 の通常投稿用 */
    format: text("format", { enum: ["story", "feed"] }).notNull().default("story"),
    /** 通常投稿のキャプション（承認者が直せる） */
    caption: text("caption"),
    /** 画像に文字が描き込まれているか（文字入りは信頼済みの人でも承認が必要） */
    hasText: integer("has_text", { mode: "boolean" }).notNull().default(false),
    uploadedBy: text("uploaded_by").references(() => users.id),
    reviewedBy: text("reviewed_by").references(() => users.id),
    reviewedAt: integer("reviewed_at"),
    deletedAt: integer("deleted_at"), // 削除依頼・保存期間切れ
  },
  (t) => [index("photos_status_idx").on(t.status, t.takenAt)],
);

/** 投稿キュー。1 行が 1 回の投稿試行の単位 */
export const posts = sqliteTable(
  "posts",
  {
    id: text("id").primaryKey(),
    photoId: text("photo_id").notNull().references(() => photos.id),
    kind: text("kind", { enum: ["instant", "autopick", "scheduled"] }).notNull(), // scheduled: 管理者が日時を指定
    target: text("target", { enum: ["story", "feed"] }).notNull().default("story"),
    status: text("status", {
      enum: ["queued", "container_created", "published", "failed", "needs_review"],
    }).notNull(),
    scheduledAt: integer("scheduled_at").notNull(),
    containerId: text("container_id"), // Meta のメディアコンテナ ID
    mediaId: text("media_id"), // 公開後の IG メディア ID
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: integer("created_at").notNull().default(now),
    publishedAt: integer("published_at"),
  },
  (t) => [
    index("posts_status_idx").on(t.status, t.scheduledAt),
    // 同じ写真を二重に投稿しない
    uniqueIndex("posts_photo_target_uq").on(t.photoId, t.target),
  ],
);

/** 団体の設定（1 行のみ） */
export const settings = sqliteTable("settings", {
  id: integer("id").primaryKey(), // 常に 1
  approvalRequired: integer("approval_required", { mode: "boolean" }).notNull().default(true),
  /** 招待なしで撮影者として参加できる（オンの間は承認を外せない） */
  openJoin: integer("open_join", { mode: "boolean" }).notNull().default(true),
  autopickEnabled: integer("autopick_enabled", { mode: "boolean" }).notNull().default(false),
  /** 自動ピックの投稿時刻（日本時間, "HH:MM" の配列を JSON で保存） */
  autopickTimes: text("autopick_times").notNull().default('["12:00","18:00"]'),
  /** 投稿する曜日（0=日〜6=土, JSON） */
  autopickDays: text("autopick_days").notNull().default("[0,1,2,3,4,5,6]"),
  /** この日数より古い写真は自動ピックしない */
  freshnessDays: integer("freshness_days").notNull().default(30),
  /** 予定時刻からこの分数以上遅れた投稿は自動では出さず needs_review にする */
  lateThresholdMinutes: integer("late_threshold_minutes").notNull().default(120),
  updatedAt: integer("updated_at").notNull().default(now),
});

/** 連携中の Instagram アカウント（1 行のみ）。トークンは AES-GCM で暗号化 */
export const igAccount = sqliteTable("ig_account", {
  id: integer("id").primaryKey(), // 常に 1
  igUserId: text("ig_user_id").notNull(),
  username: text("username").notNull(),
  tokenCiphertext: text("token_ciphertext").notNull(),
  tokenIv: text("token_iv").notNull(),
  tokenExpiresAt: integer("token_expires_at").notNull(),
  connectedBy: text("connected_by").notNull().references(() => users.id),
  updatedAt: integer("updated_at").notNull().default(now),
});

/** 管理操作・承認操作の記録 */
export const auditLogs = sqliteTable(
  "audit_logs",
  {
    id: text("id").primaryKey(),
    actorUserId: text("actor_user_id").references(() => users.id),
    action: text("action").notNull(), // 例: photo.approve, invite.create, ig.connect
    targetId: text("target_id"),
    detail: text("detail"), // JSON
    createdAt: integer("created_at").notNull().default(now),
  },
  (t) => [index("audit_logs_created_idx").on(t.createdAt)],
);

/** 通知の送信記録などの小さな状態（キーと値） */
export const appState = sqliteTable("app_state", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: integer("updated_at").notNull().default(now),
});

/** Face ID などのパスキー（WebAuthn）。公開鍵だけを保存する */
export const passkeys = sqliteTable(
  "passkeys",
  {
    id: text("id").primaryKey(), // credential ID（base64url）
    userId: text("user_id").notNull().references(() => users.id),
    publicKey: text("public_key").notNull(), // base64url
    counter: integer("counter").notNull().default(0),
    transports: text("transports"), // JSON 配列
    name: text("name").notNull(), // 例: "iPhone"（登録した端末の目安）
    createdAt: integer("created_at").notNull().default(now),
    lastUsedAt: integer("last_used_at"),
  },
  (t) => [index("passkeys_user_idx").on(t.userId)],
);

/** WebAuthn のチャレンジ。1 回だけ・5 分で失効 */
export const webauthnChallenges = sqliteTable("webauthn_challenges", {
  id: text("id").primaryKey(),
  kind: text("kind", { enum: ["register", "login"] }).notNull(),
  userId: text("user_id"), // 登録時のみ
  challenge: text("challenge").notNull(),
  expiresAt: integer("expires_at").notNull(),
});
