import { Hono } from "hono";
import { and, count, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { createSession, destroySession, requireUser } from "../auth/session";
import { hmacHex, randomOtp, safeEqual } from "../lib/crypto";
import { err, isEmail, normalizeEmail, readJson } from "../lib/http";
import { sendOtpMail } from "../lib/mail";
import { hashPassword, passwordProblem, verifyPassword } from "../lib/password";
import { audit } from "../lib/audit";

const MINUTE = 60 * 1000;
const OTP_TTL = 10 * MINUTE;
const OTP_MAX_ATTEMPTS = 5;
const RESEND_INTERVAL = MINUTE; // 同じアドレスへは 1 分に 1 回
const HOURLY_LIMIT = 5; // 同じアドレスへは 1 時間に 5 回
const LOGIN_MAX_FAILURES = 10; // パスワードを 10 回間違えたら
const LOCK_DURATION = 15 * MINUTE; // 15 分ロック

export const authRoutes = new Hono<AppEnv>();

/**
 * 最初の管理者だけは BOOTSTRAP_ADMIN_EMAIL から作る。
 * 管理者が 1 人もいないときに限り有効。
 */
async function ensureBootstrapAdmin(env: Env, db: AppEnv["Variables"]["db"], email: string) {
  const bootstrap = normalizeEmail(env.BOOTSTRAP_ADMIN_EMAIL);
  if (!bootstrap || email !== bootstrap) return;
  const admins = await db
    .select({ n: count() })
    .from(schema.users)
    .where(and(eq(schema.users.role, "admin"), isNull(schema.users.disabledAt)))
    .get();
  if ((admins?.n ?? 0) > 0) return;
  await db
    .insert(schema.users)
    .values({ id: crypto.randomUUID(), email, name: "管理者", role: "admin" })
    .onConflictDoUpdate({ target: schema.users.email, set: { role: "admin", disabledAt: null } });
}

/** ワンタイムコードの発行 */
authRoutes.post("/otp/request", async (c) => {
  const db = c.var.db;
  const email = normalizeEmail((await readJson(c)).email);
  if (!isEmail(email)) return err(c, 400, "invalid_email", "メールアドレスを確認してください");

  // 登録の有無に関わらず同じ応答を返し、誰が登録されているかを推測させない
  const ok = c.json({ ok: true });

  await ensureBootstrapAdmin(c.env, db, email);
  const user = await db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(eq(schema.users.email, email), isNull(schema.users.disabledAt)))
    .get();
  if (!user) return ok;

  const now = Date.now();
  const recent = await db
    .select({ createdAt: schema.otpCodes.createdAt })
    .from(schema.otpCodes)
    .where(and(eq(schema.otpCodes.email, email), gt(schema.otpCodes.createdAt, now - 60 * MINUTE)))
    .orderBy(desc(schema.otpCodes.createdAt))
    .all();
  if (recent.length >= HOURLY_LIMIT || (recent[0] && now - recent[0].createdAt < RESEND_INTERVAL)) {
    return err(c, 429, "rate_limited", "しばらく待ってから、もう一度お試しください");
  }

  const code = randomOtp();
  const codeHash = await hmacHex(c.env.AUTH_SECRET, `otp:${email}:${code}`);
  await db.batch([
    // 以前のコードは無効にし、最新の 1 つだけを有効にする
    db
      .update(schema.otpCodes)
      .set({ consumedAt: now })
      .where(and(eq(schema.otpCodes.email, email), isNull(schema.otpCodes.consumedAt))),
    db.insert(schema.otpCodes).values({
      id: crypto.randomUUID(),
      email,
      codeHash,
      expiresAt: now + OTP_TTL,
      createdAt: now,
    }),
    // 期限切れから 1 日以上経ったコードを掃除する
    db.delete(schema.otpCodes).where(lt(schema.otpCodes.expiresAt, now - 24 * 60 * MINUTE)),
  ]);

  try {
    await sendOtpMail(c.env, email, code);
  } catch {
    // 送信回数の制限はそのまま数える（失敗を繰り返して SMTP のアカウントがロックされるのを防ぐ）
    return err(c, 502, "mail_failed", "メールを送れませんでした。時間をおいて試すか、管理者に連絡してください");
  }
  return ok;
});

/**
 * ワンタイムコードを照合して使用済みにする。正しければその人を返す。
 * （パスワードの初回設定・再設定のときだけ使う）
 */
async function consumeOtp(env: Env, db: AppEnv["Variables"]["db"], email: string, rawCode: unknown) {
  const code = typeof rawCode === "string" ? rawCode.replace(/\D/g, "") : "";
  if (!isEmail(email) || code.length !== 6) return null;

  const now = Date.now();
  // 試行回数を先に 1 増やす（条件付き UPDATE なので同時アクセスでも上限を超えない）
  const otp = await db
    .update(schema.otpCodes)
    .set({ attempts: sql`${schema.otpCodes.attempts} + 1` })
    .where(
      and(
        eq(schema.otpCodes.email, email),
        isNull(schema.otpCodes.consumedAt),
        gt(schema.otpCodes.expiresAt, now),
        lt(schema.otpCodes.attempts, OTP_MAX_ATTEMPTS),
      ),
    )
    .returning({ id: schema.otpCodes.id, codeHash: schema.otpCodes.codeHash })
    .get();
  if (!otp) return null;

  const expected = await hmacHex(env.AUTH_SECRET, `otp:${email}:${code}`);
  if (!safeEqual(otp.codeHash, expected)) return null;

  // 使用済みにする。同じコードで 2 回使えないよう、未使用のときだけ更新
  const consumed = await db
    .update(schema.otpCodes)
    .set({ consumedAt: now })
    .where(and(eq(schema.otpCodes.id, otp.id), isNull(schema.otpCodes.consumedAt)))
    .returning({ id: schema.otpCodes.id })
    .get();
  if (!consumed) return null;

  return db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.email, email), isNull(schema.users.disabledAt)))
    .get();
}

const publicUser = (u: typeof schema.users.$inferSelect) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

/** パスワードの初回設定・再設定（メールのコードで本人確認）→ そのままログイン */
authRoutes.post("/password/reset", async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  const problem = passwordProblem(password, email);
  if (problem) return err(c, 400, "weak_password", problem);

  const user = await consumeOtp(c.env, db, email, body.code);
  if (!user) return err(c, 401, "invalid_code", "コードが正しくないか、期限が切れています");

  const now = Date.now();
  await db.batch([
    db
      .update(schema.users)
      .set({ passwordHash: await hashPassword(c.env.AUTH_SECRET, password), passwordUpdatedAt: now, failedLogins: 0, lockedUntil: null })
      .where(eq(schema.users.id, user.id)),
    // 再設定のときは、ほかの端末のログインをすべて切る
    db
      .update(schema.sessions)
      .set({ revokedAt: now })
      .where(and(eq(schema.sessions.userId, user.id), isNull(schema.sessions.revokedAt))),
  ]);
  await createSession(c, user.id);
  await audit(db, user.id, user.passwordHash ? "auth.password_reset" : "auth.password_set");
  return c.json({ user: publicUser(user) });
});

/** メールアドレス + パスワードでログイン */
authRoutes.post("/login", async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === "string" ? body.password.slice(0, 256) : "";
  const invalid = () => err(c, 401, "invalid_login", "メールアドレスかパスワードが違います");
  if (!isEmail(email) || !password) return invalid();

  const user = await db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.email, email), isNull(schema.users.disabledAt)))
    .get();

  const now = Date.now();
  if (user?.lockedUntil && user.lockedUntil > now) {
    const min = Math.ceil((user.lockedUntil - now) / MINUTE);
    return err(c, 429, "locked", `パスワードを続けて間違えたため、${min} 分ほどログインできません。急ぐときは「パスワードを忘れた」から設定し直してください`);
  }

  // 登録がない人・未設定の人も同じ時間をかけて同じ応答にする
  const ok = await verifyPassword(c.env.AUTH_SECRET, password, user?.passwordHash ?? null);
  if (!user) return invalid();
  if (!ok) {
    const failed = user.failedLogins + 1;
    await db
      .update(schema.users)
      .set(failed >= LOGIN_MAX_FAILURES ? { failedLogins: 0, lockedUntil: now + LOCK_DURATION } : { failedLogins: failed })
      .where(eq(schema.users.id, user.id));
    if (failed >= LOGIN_MAX_FAILURES) await audit(db, user.id, "auth.locked");
    return invalid();
  }

  if (user.failedLogins > 0 || user.lockedUntil) {
    await db.update(schema.users).set({ failedLogins: 0, lockedUntil: null }).where(eq(schema.users.id, user.id));
  }
  await createSession(c, user.id);
  await audit(db, user.id, "auth.login");
  return c.json({ user: publicUser(user) });
});

/** ログイン中にパスワードを変える（今のパスワードが必要） */
authRoutes.post("/password/change", requireUser(), async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  const me = c.var.user!;
  const next = typeof body.password === "string" ? body.password : "";
  const problem = passwordProblem(next, me.email);
  if (problem) return err(c, 400, "weak_password", problem);

  const user = await db.select().from(schema.users).where(eq(schema.users.id, me.id)).get();
  const current = typeof body.current === "string" ? body.current.slice(0, 256) : "";
  if (!user || !(await verifyPassword(c.env.AUTH_SECRET, current, user.passwordHash))) {
    return err(c, 401, "invalid_login", "今のパスワードが違います");
  }
  await db
    .update(schema.users)
    .set({ passwordHash: await hashPassword(c.env.AUTH_SECRET, next), passwordUpdatedAt: Date.now() })
    .where(eq(schema.users.id, user.id));
  await audit(db, user.id, "auth.password_change");
  return c.json({ ok: true });
});

authRoutes.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

/** 未ログインでもエラーにせず user: null を返す（起動時の確認で毎回 401 を出さないため） */
authRoutes.get("/me", (c) =>
  c.json({ user: c.var.user ?? null, sessionCreatedAt: c.var.session?.createdAt ?? null }),
);
