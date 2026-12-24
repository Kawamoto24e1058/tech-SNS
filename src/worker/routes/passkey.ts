import { Hono, type Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { and, desc, eq, gt, isNull, lt } from "drizzle-orm";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isoBase64URL } from "@simplewebauthn/server/helpers";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { createSession, requireRecentAuth, requireUser } from "../auth/session";
import { err, readJson } from "../lib/http";
import { audit } from "../lib/audit";

/**
 * Face ID / Touch ID などのパスキーでのログイン。
 * メールのコードは「パスキーを無くしたとき」の予備として残す。
 */
export const passkeyRoutes = new Hono<AppEnv>();

const CHALLENGE_TTL = 5 * 60 * 1000;
const RP_NAME = "テック部 写真投稿";
const MAX_PASSKEYS_PER_USER = 10;

const rp = (env: Env) => {
  const origin = new URL(env.APP_ORIGIN).origin;
  return { origin, rpID: new URL(origin).hostname };
};

// チャレンジの ID だけを Cookie で持ち、本体は D1 に置いて 1 回で消す
const isSecure = (c: Context) => new URL(c.req.url).protocol === "https:";
const challengeCookie = (c: Context) => (isSecure(c) ? "__Host-wa" : "wa");

async function saveChallenge(c: Context<AppEnv>, kind: "register" | "login", challenge: string, userId?: string) {
  const db = c.var.db;
  const id = crypto.randomUUID();
  const now = Date.now();
  await db.batch([
    db.delete(schema.webauthnChallenges).where(lt(schema.webauthnChallenges.expiresAt, now)),
    db.insert(schema.webauthnChallenges).values({ id, kind, userId: userId ?? null, challenge, expiresAt: now + CHALLENGE_TTL }),
  ]);
  setCookie(c, challengeCookie(c), id, {
    httpOnly: true,
    secure: isSecure(c),
    sameSite: "Strict",
    path: "/", // __Host- 接頭辞は Path=/ が必須
    maxAge: CHALLENGE_TTL / 1000,
  });
}

/** Cookie のチャレンジを取り出して消す（使い回し防止） */
async function takeChallenge(c: Context<AppEnv>, kind: "register" | "login") {
  const id = getCookie(c, challengeCookie(c));
  deleteCookie(c, challengeCookie(c), { path: "/", secure: isSecure(c) });
  if (!id) return null;
  return c.var.db
    .delete(schema.webauthnChallenges)
    .where(
      and(
        eq(schema.webauthnChallenges.id, id),
        eq(schema.webauthnChallenges.kind, kind),
        gt(schema.webauthnChallenges.expiresAt, Date.now()),
      ),
    )
    .returning()
    .get();
}

/** User-Agent から、一覧で見分けるための大まかな端末名を作る */
function deviceName(ua: string | undefined) {
  const s = ua ?? "";
  if (/iPhone/.test(s)) return "iPhone";
  if (/iPad/.test(s)) return "iPad";
  if (/Android/.test(s)) return "Android";
  if (/Macintosh/.test(s)) return "Mac";
  if (/Windows/.test(s)) return "Windows";
  return "この端末";
}

// ---- 登録（ログイン中・ログインから 24 時間以内） ----

passkeyRoutes.post("/register/options", requireUser(), requireRecentAuth, async (c) => {
  const user = c.var.user!;
  const { rpID } = rp(c.env);
  const existing = await c.var.db
    .select({ id: schema.passkeys.id, transports: schema.passkeys.transports })
    .from(schema.passkeys)
    .where(eq(schema.passkeys.userId, user.id))
    .all();
  if (existing.length >= MAX_PASSKEYS_PER_USER) {
    return err(c, 409, "too_many", "登録できるのは 10 個までです。使っていないものを削除してください");
  }

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userID: new TextEncoder().encode(user.id),
    userName: user.email,
    userDisplayName: user.name,
    attestationType: "none",
    excludeCredentials: existing.map((p) => ({ id: p.id, transports: p.transports ? JSON.parse(p.transports) : undefined })),
    authenticatorSelection: { residentKey: "required", userVerification: "required" },
  });
  await saveChallenge(c, "register", options.challenge, user.id);
  return c.json(options);
});

passkeyRoutes.post("/register/verify", requireUser(), requireRecentAuth, async (c) => {
  const user = c.var.user!;
  const saved = await takeChallenge(c, "register");
  if (!saved || saved.userId !== user.id) return err(c, 400, "expired", "時間切れです。もう一度お試しください");

  const { origin, rpID } = rp(c.env);
  const body = (await readJson(c)) as unknown as RegistrationResponseJSON;
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: body,
      expectedChallenge: saved.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
    });
  } catch {
    return err(c, 400, "invalid", "登録できませんでした。もう一度お試しください");
  }
  if (!verification.verified) return err(c, 400, "invalid", "登録できませんでした。もう一度お試しください");

  const { credential } = verification.registrationInfo;
  await c.var.db
    .insert(schema.passkeys)
    .values({
      id: credential.id,
      userId: user.id,
      publicKey: isoBase64URL.fromBuffer(credential.publicKey),
      counter: credential.counter,
      transports: credential.transports ? JSON.stringify(credential.transports) : null,
      name: deviceName(c.req.header("user-agent")),
    })
    .onConflictDoNothing();
  await audit(c.var.db, user.id, "passkey.register");
  return c.json({ ok: true });
});

// ---- ログイン（未ログインで使う） ----

passkeyRoutes.post("/login/options", async (c) => {
  const { rpID } = rp(c.env);
  // 端末に保存されたパスキーから選んでもらう（メールアドレスの入力は不要）
  const options = await generateAuthenticationOptions({ rpID, userVerification: "required" });
  await saveChallenge(c, "login", options.challenge);
  return c.json(options);
});

passkeyRoutes.post("/login/verify", async (c) => {
  const db = c.var.db;
  const failed = () => err(c, 401, "invalid_passkey", "Face ID でログインできませんでした。メールのコードでログインしてください");
  const saved = await takeChallenge(c, "login");
  if (!saved) return err(c, 400, "expired", "時間切れです。もう一度お試しください");

  const body = (await readJson(c)) as unknown as AuthenticationResponseJSON;
  if (typeof body?.id !== "string") return failed();

  const row = await db
    .select({ passkey: schema.passkeys, user: schema.users })
    .from(schema.passkeys)
    .innerJoin(schema.users, eq(schema.users.id, schema.passkeys.userId))
    .where(and(eq(schema.passkeys.id, body.id), isNull(schema.users.disabledAt)))
    .get();
  if (!row) return failed();

  const { origin, rpID } = rp(c.env);
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: body,
      expectedChallenge: saved.challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: row.passkey.id,
        publicKey: isoBase64URL.toBuffer(row.passkey.publicKey),
        counter: row.passkey.counter,
        transports: row.passkey.transports ? JSON.parse(row.passkey.transports) : undefined,
      },
    });
  } catch {
    return failed();
  }
  if (!verification.verified) return failed();

  await db
    .update(schema.passkeys)
    .set({ counter: verification.authenticationInfo.newCounter, lastUsedAt: Date.now() })
    .where(eq(schema.passkeys.id, row.passkey.id));

  const { user } = row;
  await createSession(c, user.id);
  await audit(db, user.id, "auth.login_passkey");
  return c.json({ user: { id: user.id, email: user.email, name: user.name, role: user.role } });
});

// ---- 自分のパスキーの一覧・削除 ----

passkeyRoutes.get("/", requireUser(), async (c) => {
  const passkeys = await c.var.db
    .select({
      id: schema.passkeys.id,
      name: schema.passkeys.name,
      createdAt: schema.passkeys.createdAt,
      lastUsedAt: schema.passkeys.lastUsedAt,
    })
    .from(schema.passkeys)
    .where(eq(schema.passkeys.userId, c.var.user!.id))
    .orderBy(desc(schema.passkeys.createdAt))
    .all();
  return c.json({ passkeys });
});

passkeyRoutes.delete("/:id", requireUser(), async (c) => {
  const user = c.var.user!;
  const deleted = await c.var.db
    .delete(schema.passkeys)
    .where(and(eq(schema.passkeys.id, c.req.param("id")), eq(schema.passkeys.userId, user.id)))
    .returning({ id: schema.passkeys.id })
    .get();
  if (!deleted) return err(c, 404, "not_found", "見つかりません");
  await audit(c.var.db, user.id, "passkey.delete");
  return c.json({ ok: true });
});
