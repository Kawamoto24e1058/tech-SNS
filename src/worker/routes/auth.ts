import { Hono } from "hono";
import { and, count, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { createSession, destroySession } from "../auth/session";
import { hmacHex, randomOtp, safeEqual } from "../lib/crypto";
import { err, isEmail, normalizeEmail, readJson } from "../lib/http";
import { sendOtpMail } from "../lib/mail";
import { audit } from "../lib/audit";

const MINUTE = 60 * 1000;
const OTP_TTL = 10 * MINUTE;
const OTP_MAX_ATTEMPTS = 5;
const RESEND_INTERVAL = MINUTE; // 同じアドレスへは 1 分に 1 回
const HOURLY_LIMIT = 5; // 同じアドレスへは 1 時間に 5 回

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

/** ワンタイムコードの照合 → ログイン */
authRoutes.post("/otp/verify", async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  const email = normalizeEmail(body.email);
  const code = typeof body.code === "string" ? body.code.replace(/\D/g, "") : "";
  const invalid = () => err(c, 401, "invalid_code", "コードが正しくないか、期限が切れています");
  if (!isEmail(email) || code.length !== 6) return invalid();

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
  if (!otp) return invalid();

  const expected = await hmacHex(c.env.AUTH_SECRET, `otp:${email}:${code}`);
  if (!safeEqual(otp.codeHash, expected)) return invalid();

  // 使用済みにする。同じコードで 2 回ログインできないよう、未使用のときだけ更新
  const consumed = await db
    .update(schema.otpCodes)
    .set({ consumedAt: now })
    .where(and(eq(schema.otpCodes.id, otp.id), isNull(schema.otpCodes.consumedAt)))
    .returning({ id: schema.otpCodes.id })
    .get();
  if (!consumed) return invalid();

  const user = await db
    .select()
    .from(schema.users)
    .where(and(eq(schema.users.email, email), isNull(schema.users.disabledAt)))
    .get();
  if (!user) return invalid();

  await createSession(c, user.id);
  await audit(db, user.id, "auth.login");
  return c.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role } });
});

authRoutes.post("/logout", async (c) => {
  await destroySession(c);
  return c.json({ ok: true });
});

/** 未ログインでもエラーにせず user: null を返す（起動時の確認で毎回 401 を出さないため） */
authRoutes.get("/me", (c) =>
  c.json({ user: c.var.user ?? null, sessionCreatedAt: c.var.session?.createdAt ?? null }),
);
