import { Hono } from "hono";
import { and, count, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { requireRecentAuth, requireUser } from "../auth/session";
import { randomInviteCode } from "../lib/crypto";
import { err, isEmail, normalizeEmail, readJson } from "../lib/http";
import { audit } from "../lib/audit";
import { inviteHash } from "./devices";
import { getSettings } from "../lib/settings";
import { notifyDiscord } from "../lib/discord";
import { decryptToken, encryptToken } from "../lib/tokenCrypto";
import { readJpegPart, savePhoto } from "./photos";

const DAY = 24 * 60 * 60 * 1000;
const MAX_ACTIVE_USERS = 10; // 承認者は 5 人程度の想定。余裕を持たせた上限

export const adminRoutes = new Hono<AppEnv>();
adminRoutes.use("*", requireUser("admin"));

// ---- 承認者・管理者（人の追加・権限変更・無効化は重要操作として再ログインを求める）----

adminRoutes.get("/users", async (c) => {
  const users = await c.var.db
    .select({
      id: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      role: schema.users.role,
      createdAt: schema.users.createdAt,
      disabledAt: schema.users.disabledAt,
    })
    .from(schema.users)
    .orderBy(schema.users.createdAt)
    .all();
  return c.json({ users });
});

adminRoutes.post("/users", requireRecentAuth, async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  const email = normalizeEmail(body.email);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 40) : "";
  const role = body.role === "admin" ? "admin" : "approver";
  if (!isEmail(email)) return err(c, 400, "invalid_email", "メールアドレスを確認してください");
  if (!name) return err(c, 400, "invalid_name", "名前を入力してください");

  const active = await db.select({ id: schema.users.id }).from(schema.users).where(isNull(schema.users.disabledAt)).all();
  if (active.length >= MAX_ACTIVE_USERS) return err(c, 409, "too_many_users", "登録できる人数の上限です");

  const existing = await db.select().from(schema.users).where(eq(schema.users.email, email)).get();
  if (existing && !existing.disabledAt) return err(c, 409, "already_exists", "すでに登録されています");

  const id = existing?.id ?? crypto.randomUUID();
  if (existing) {
    await db.update(schema.users).set({ name, role, disabledAt: null }).where(eq(schema.users.id, id));
  } else {
    await db.insert(schema.users).values({ id, email, name, role });
  }
  await audit(db, c.var.user!.id, "user.add", id, { email, role });
  return c.json({ user: { id, email, name, role } }, 201);
});

adminRoutes.patch("/users/:id", requireRecentAuth, async (c) => {
  const db = c.var.db;
  const id = c.req.param("id");
  const body = await readJson(c);
  const role = body.role === "admin" || body.role === "approver" ? body.role : undefined;
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 40) : undefined;
  if (!role && !name) return err(c, 400, "nothing_to_update", "変更内容がありません");
  if (id === c.var.user!.id && role === "approver") {
    return err(c, 409, "self_demote", "自分の管理者権限は外せません。ほかの管理者に依頼してください");
  }
  const updated = await db
    .update(schema.users)
    .set({ ...(role && { role }), ...(name && { name }) })
    .where(and(eq(schema.users.id, id), isNull(schema.users.disabledAt)))
    .returning({ id: schema.users.id })
    .get();
  if (!updated) return err(c, 404, "not_found", "見つかりません");
  await audit(db, c.var.user!.id, "user.update", id, { role, name });
  return c.json({ ok: true });
});

/** 無効化（ログイン中のセッションもすべて切る） */
adminRoutes.delete("/users/:id", requireRecentAuth, async (c) => {
  const db = c.var.db;
  const id = c.req.param("id");
  if (id === c.var.user!.id) return err(c, 409, "self_disable", "自分自身は無効にできません");
  const now = Date.now();
  const [disabled] = await db.batch([
    db
      .update(schema.users)
      .set({ disabledAt: now })
      .where(and(eq(schema.users.id, id), isNull(schema.users.disabledAt)))
      .returning({ id: schema.users.id }),
    db
      .update(schema.sessions)
      .set({ revokedAt: now })
      .where(and(eq(schema.sessions.userId, id), isNull(schema.sessions.revokedAt))),
    db.delete(schema.passkeys).where(eq(schema.passkeys.userId, id)),
  ]);
  if (disabled.length === 0) return err(c, 404, "not_found", "見つかりません");
  await audit(db, c.var.user!.id, "user.disable", id);
  return c.json({ ok: true });
});

/** 端末紛失などのとき、その人のログインをすべて切る（Face ID の登録も消し、次はメールのコードでログイン） */
adminRoutes.post("/users/:id/revoke-sessions", async (c) => {
  const db = c.var.db;
  const id = c.req.param("id");
  await db.batch([
    db
      .update(schema.sessions)
      .set({ revokedAt: Date.now() })
      .where(and(eq(schema.sessions.userId, id), isNull(schema.sessions.revokedAt))),
    db.delete(schema.passkeys).where(eq(schema.passkeys.userId, id)),
  ]);
  await audit(db, c.var.user!.id, "user.revoke_sessions", id);
  return c.json({ ok: true });
});

// ---- 撮影者の招待コード ----

adminRoutes.get("/invites", async (c) => {
  const invites = await c.var.db
    .select({
      id: schema.invites.id,
      expiresAt: schema.invites.expiresAt,
      maxUses: schema.invites.maxUses,
      useCount: schema.invites.useCount,
      revokedAt: schema.invites.revokedAt,
      createdAt: schema.invites.createdAt,
    })
    .from(schema.invites)
    .where(eq(schema.invites.kind, "temp"))
    .orderBy(desc(schema.invites.createdAt))
    .limit(50)
    .all();
  return c.json({ invites });
});

/** 招待コードを発行する。コードの元値はこの応答でしか返さない */
adminRoutes.post("/invites", async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  const days = typeof body.expiresInDays === "number" ? Math.min(Math.max(body.expiresInDays, 1), 30) : 7;
  const maxUses =
    typeof body.maxUses === "number" && body.maxUses > 0 ? Math.min(Math.floor(body.maxUses), 100) : null;

  const code = randomInviteCode();
  const id = crypto.randomUUID();
  const expiresAt = Date.now() + days * DAY;
  await db.insert(schema.invites).values({
    id,
    codeHash: await inviteHash(c.env, code),
    createdBy: c.var.user!.id,
    expiresAt,
    maxUses,
  });
  await audit(db, c.var.user!.id, "invite.create", id, { days, maxUses });
  return c.json(
    {
      invite: { id, expiresAt, maxUses },
      code,
      // QR にする URL。開いた先でホーム画面への追加と、コード入力を案内する
      joinUrl: `${c.env.APP_ORIGIN}/join?code=${code}`,
    },
    201,
  );
});

// ---- 部の参加リンク（期限・人数なし。部の LINE などに貼っておく）----

const CLUB_PURPOSE = "club-invite-v1";
const FAR_FUTURE = Date.UTC(9999, 0, 1);

async function activeClubLink(db: AppEnv["Variables"]["db"]) {
  return db
    .select()
    .from(schema.invites)
    .where(and(eq(schema.invites.kind, "club"), isNull(schema.invites.revokedAt)))
    .orderBy(desc(schema.invites.createdAt))
    .get();
}

adminRoutes.get("/club-link", async (c) => {
  const row = await activeClubLink(c.var.db);
  if (!row?.codeCiphertext || !row.codeIv) return c.json({ link: null });
  const code = await decryptToken(c.env.AUTH_SECRET, row.codeCiphertext, row.codeIv, CLUB_PURPOSE);
  const joined = await c.var.db
    .select({ n: count() })
    .from(schema.devices)
    .where(and(eq(schema.devices.inviteId, row.id), isNull(schema.devices.revokedAt)))
    .get();
  return c.json({
    link: { id: row.id, code, joinUrl: `${c.env.APP_ORIGIN}/join?code=${code}`, createdAt: row.createdAt, joined: joined?.n ?? 0 },
  });
});

/** 部の参加リンクを作る（あれば作り直す。古いリンクは使えなくなるが、参加済みの端末はそのまま） */
adminRoutes.post("/club-link", requireRecentAuth, async (c) => {
  const db = c.var.db;
  const settings = await getSettings(db);
  if (!settings.approvalRequired) {
    return err(c, 409, "approval_off", "部の参加リンクは「承認してから投稿」の設定のときだけ使えます。先に設定で承認をオンにしてください");
  }
  const code = randomInviteCode();
  const id = crypto.randomUUID();
  const now = Date.now();
  const { ciphertext, iv } = await encryptToken(c.env.AUTH_SECRET, code, CLUB_PURPOSE);
  await db.batch([
    db
      .update(schema.invites)
      .set({ revokedAt: now })
      .where(and(eq(schema.invites.kind, "club"), isNull(schema.invites.revokedAt))),
    db.insert(schema.invites).values({
      id,
      kind: "club",
      codeHash: await inviteHash(c.env, code),
      codeCiphertext: ciphertext,
      codeIv: iv,
      createdBy: c.var.user!.id,
      expiresAt: FAR_FUTURE,
      maxUses: null,
    }),
  ]);
  await audit(db, c.var.user!.id, "club_link.create", id);
  return c.json({ ok: true }, 201);
});

/** 部の参加リンクを止める（参加済みの端末はそのまま） */
adminRoutes.delete("/club-link", async (c) => {
  const db = c.var.db;
  await db
    .update(schema.invites)
    .set({ revokedAt: Date.now() })
    .where(and(eq(schema.invites.kind, "club"), isNull(schema.invites.revokedAt)));
  await audit(db, c.var.user!.id, "club_link.revoke");
  return c.json({ ok: true });
});

adminRoutes.delete("/invites/:id", async (c) => {
  const db = c.var.db;
  const id = c.req.param("id");
  await db
    .update(schema.invites)
    .set({ revokedAt: Date.now() })
    .where(and(eq(schema.invites.id, id), isNull(schema.invites.revokedAt)));
  await audit(db, c.var.user!.id, "invite.revoke", id);
  return c.json({ ok: true });
});

// ---- 撮影者の端末 ----

adminRoutes.get("/devices", async (c) => {
  const devices = await c.var.db
    .select({
      id: schema.devices.id,
      name: schema.devices.name,
      createdAt: schema.devices.createdAt,
      lastSeenAt: schema.devices.lastSeenAt,
      revokedAt: schema.devices.revokedAt,
      trusted: schema.devices.trusted,
    })
    .from(schema.devices)
    .where(ne(schema.devices.id, LIBRARY_DEVICE_ID))
    .orderBy(desc(schema.devices.createdAt))
    .all();
  return c.json({ devices });
});

adminRoutes.delete("/devices/:id", async (c) => {
  const db = c.var.db;
  const id = c.req.param("id");
  await db
    .update(schema.devices)
    .set({ revokedAt: Date.now() })
    .where(and(eq(schema.devices.id, id), isNull(schema.devices.revokedAt)));
  await audit(db, c.var.user!.id, "device.revoke", id);
  return c.json({ ok: true });
});

/** 信頼済みにする / 外す。信頼済みの撮影者の写真は承認なしで投稿される */
adminRoutes.patch("/devices/:id", async (c) => {
  const db = c.var.db;
  const id = c.req.param("id");
  const b = await readJson(c);
  if (typeof b.trusted !== "boolean") return err(c, 400, "invalid", "設定が正しくありません");
  const updated = await db
    .update(schema.devices)
    .set({ trusted: b.trusted })
    .where(and(eq(schema.devices.id, id), isNull(schema.devices.revokedAt), ne(schema.devices.id, LIBRARY_DEVICE_ID)))
    .returning({ id: schema.devices.id })
    .get();
  if (!updated) return err(c, 404, "not_found", "撮影者が見つかりません");
  await audit(db, c.var.user!.id, b.trusted ? "device.trust" : "device.untrust", id);
  return c.json({ ok: true });
});

// ---- 自動投稿用の写真（管理者が登録） ----

/** 管理者が登録した写真をまとめる内部用の端末（鍵は誰にも渡さない） */
export const LIBRARY_DEVICE_ID = "library";

async function ensureLibraryDevice(db: AppEnv["Variables"]["db"]) {
  const random = crypto.getRandomValues(new Uint8Array(32));
  await db
    .insert(schema.devices)
    .values({ id: LIBRARY_DEVICE_ID, name: "管理者が登録", tokenHash: `unused:${[...random].map((b) => b.toString(16).padStart(2, "0")).join("")}` })
    .onConflictDoNothing();
}

adminRoutes.get("/library", async (c) => {
  const db = c.var.db;
  const photos = await db
    .select({ id: schema.photos.id, uploadedAt: schema.photos.uploadedAt })
    .from(schema.photos)
    .where(and(eq(schema.photos.source, "library"), isNull(schema.photos.deletedAt)))
    .orderBy(desc(schema.photos.uploadedAt))
    .limit(200)
    .all();
  const posts = photos.length
    ? await db
        .select({ photoId: schema.posts.photoId, status: schema.posts.status, scheduledAt: schema.posts.scheduledAt, publishedAt: schema.posts.publishedAt })
        .from(schema.posts)
        .where(inArray(schema.posts.photoId, photos.map((p) => p.id)))
        .all()
    : [];
  const byPhoto = new Map(posts.map((p) => [p.photoId, p]));
  return c.json({ photos: photos.map((p) => ({ ...p, post: byPhoto.get(p.id) ?? null })) });
});

/**
 * 自動投稿用の写真を登録する（multipart: image, thumb, scheduledAt?）。
 * scheduledAt（ミリ秒）があればその日時に投稿、なければ自動投稿の候補に入る。
 */
adminRoutes.post("/library", async (c) => {
  const db = c.var.db;
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return err(c, 400, "invalid_form", "送信形式が正しくありません");
  }
  const jpeg = await readJpegPart(form.get("image"), 8 * 1024 * 1024);
  const thumb = await readJpegPart(form.get("thumb"), 200 * 1024);
  if (!jpeg || !thumb) return err(c, 400, "invalid_jpeg", "画像を読み取れませんでした");

  const now = Date.now();
  const scheduledRaw = form.get("scheduledAt");
  let scheduledAt: number | null = null;
  if (typeof scheduledRaw === "string" && scheduledRaw) {
    scheduledAt = Number(scheduledRaw);
    if (!Number.isFinite(scheduledAt) || scheduledAt < now - 5 * 60_000 || scheduledAt > now + 365 * 86_400_000) {
      return err(c, 400, "invalid_schedule", "投稿日時は今から 1 年以内で指定してください");
    }
  }

  await ensureLibraryDevice(db);
  const result = await savePhoto(c.env, db, {
    jpeg,
    thumb,
    deviceId: LIBRARY_DEVICE_ID,
    takenAt: now,
    status: "approved",
    instant: false,
    source: "library",
    uploadedBy: c.var.user!.id,
    // 管理者が自動投稿用に登録した写真なので、日時指定がなければ自動投稿の候補にする
    autoPost: scheduledAt === null,
  });
  if (result.duplicate) return err(c, 409, "duplicate", "同じ写真がすでに登録されています");
  if (scheduledAt !== null) {
    await db
      .insert(schema.posts)
      .values({ id: crypto.randomUUID(), photoId: result.photo.id, kind: "scheduled", status: "queued", scheduledAt })
      .onConflictDoNothing();
  }
  await audit(db, c.var.user!.id, "library.add", result.photo.id, scheduledAt ? { scheduledAt } : undefined);
  return c.json({ photo: result.photo }, 201);
});

/** 登録した写真を取り下げる（投稿前なら予定も取り消す） */
adminRoutes.delete("/library/:id", async (c) => {
  const db = c.var.db;
  const id = c.req.param("id");
  const photo = await db
    .update(schema.photos)
    .set({ deletedAt: Date.now() })
    .where(and(eq(schema.photos.id, id), eq(schema.photos.source, "library"), isNull(schema.photos.deletedAt)))
    .returning({ id: schema.photos.id })
    .get();
  if (!photo) return err(c, 404, "not_found", "写真が見つかりません");
  await db.delete(schema.posts).where(and(eq(schema.posts.photoId, id), eq(schema.posts.status, "queued")));
  await audit(db, c.var.user!.id, "library.remove", id);
  return c.json({ ok: true });
});

// ---- 団体の設定 ----

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const publicSettings = (s: Awaited<ReturnType<typeof getSettings>>) => ({
  approvalRequired: s.approvalRequired,
  openJoin: s.openJoin,
  autopickEnabled: s.autopickEnabled,
  autopickTimes: JSON.parse(s.autopickTimes) as string[],
  autopickDays: JSON.parse(s.autopickDays) as number[],
  freshnessDays: s.freshnessDays,
  lateThresholdMinutes: s.lateThresholdMinutes,
  updatedAt: s.updatedAt,
});

adminRoutes.get("/settings", async (c) => c.json({ settings: publicSettings(await getSettings(c.var.db)) }));

/** 承認を外すなど、公式アカウントへの影響が大きいので重要操作として扱う */
adminRoutes.put("/settings", requireRecentAuth, async (c) => {
  const db = c.var.db;
  const b = await readJson(c);
  const patch: Partial<typeof schema.settings.$inferInsert> = {};

  if (b.approvalRequired !== undefined) {
    if (typeof b.approvalRequired !== "boolean") return err(c, 400, "invalid", "承認の設定が正しくありません");
    patch.approvalRequired = b.approvalRequired;
  }
  if (b.openJoin !== undefined) {
    if (typeof b.openJoin !== "boolean") return err(c, 400, "invalid", "参加方法の設定が正しくありません");
    patch.openJoin = b.openJoin;
  }
  // 招待なしの参加・部の参加リンクは部外に漏れる可能性があるため、確認なしで投稿される設定とは組み合わせない
  const current = await getSettings(db);
  const approval = patch.approvalRequired ?? current.approvalRequired;
  if (!approval && (patch.openJoin ?? current.openJoin)) {
    return err(c, 409, "open_join_active", "「招待なしで参加できる」がオンの間は、承認をオフにできません。先に参加方法をオフにしてください");
  }
  if (!approval && (await activeClubLink(db))) {
    return err(c, 409, "club_link_active", "部の参加リンクを使っている間は、承認をオフにできません。先に「招待」で参加リンクを止めてください");
  }
  if (b.autopickEnabled !== undefined) {
    if (typeof b.autopickEnabled !== "boolean") return err(c, 400, "invalid", "自動投稿の設定が正しくありません");
    patch.autopickEnabled = b.autopickEnabled;
  }
  if (b.autopickTimes !== undefined) {
    const times = Array.isArray(b.autopickTimes) ? b.autopickTimes : null;
    if (!times || times.length > 6 || !times.every((t) => typeof t === "string" && TIME_RE.test(t))) {
      return err(c, 400, "invalid_times", "投稿する時刻は「08:30」の形で 6 個まで指定してください");
    }
    patch.autopickTimes = JSON.stringify([...new Set(times as string[])].sort());
  }
  if (b.autopickDays !== undefined) {
    const days = Array.isArray(b.autopickDays) ? b.autopickDays : null;
    if (!days || days.length === 0 || !days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) {
      return err(c, 400, "invalid_days", "投稿する曜日を 1 つ以上選んでください");
    }
    patch.autopickDays = JSON.stringify([...new Set(days as number[])].sort());
  }
  if (b.freshnessDays !== undefined) {
    if (!Number.isInteger(b.freshnessDays) || (b.freshnessDays as number) < 1 || (b.freshnessDays as number) > 365) {
      return err(c, 400, "invalid_freshness", "日数は 1〜365 で指定してください");
    }
    patch.freshnessDays = b.freshnessDays as number;
  }
  if (b.lateThresholdMinutes !== undefined) {
    const v = b.lateThresholdMinutes as number;
    if (!Number.isInteger(v) || v < 15 || v > 1440) return err(c, 400, "invalid_late", "15〜1440 分で指定してください");
    patch.lateThresholdMinutes = v;
  }
  if (Object.keys(patch).length === 0) return err(c, 400, "nothing_to_update", "変更内容がありません");

  await getSettings(db); // 行がなければ作る
  await db.update(schema.settings).set({ ...patch, updatedAt: Date.now() }).where(eq(schema.settings.id, 1));
  await audit(db, c.var.user!.id, "settings.update", null, patch as Record<string, unknown>);
  return c.json({ settings: publicSettings(await getSettings(db)) });
});

/** 通知先の確認用 */
adminRoutes.post("/notify-test", async (c) => {
  await notifyDiscord(c.env, `🔔 テスト通知です（${c.var.user!.name} さんが送信）`, { mention: true });
  return c.json({ ok: true, configured: Boolean(c.env.DISCORD_WEBHOOK_URL) });
});
