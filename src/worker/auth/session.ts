import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { and, eq, gt, isNull } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { randomToken, sha256Hex } from "../lib/crypto";
import { err } from "../lib/http";

const DAY = 24 * 60 * 60 * 1000;
export const SESSION_TTL = 30 * DAY; // 最終利用から 30 日
const TOUCH_INTERVAL = 60 * 60 * 1000; // 期限延長の書き込みは 1 時間に 1 回まで
export const RECENT_AUTH_WINDOW = DAY; // 重要操作はログインから 24 時間以内

// HTTPS では __Host- 接頭辞（Secure・Path=/・Domain なしを強制）を使う。
// http://localhost の開発時は Secure Cookie を受け付けないブラウザがあるため通常名にする。
const cookieName = (secure: boolean) => (secure ? "__Host-sid" : "sid");
const isSecure = (c: Context) => new URL(c.req.url).protocol === "https:";

function writeCookie(c: Context, token: string) {
  const secure = isSecure(c);
  setCookie(c, cookieName(secure), token, {
    httpOnly: true,
    secure,
    sameSite: "Lax",
    path: "/",
    maxAge: SESSION_TTL / 1000,
  });
}

export async function createSession(c: Context<AppEnv>, userId: string) {
  const token = randomToken();
  const now = Date.now();
  await c.var.db.insert(schema.sessions).values({
    idHash: await sha256Hex(token),
    userId,
    createdAt: now,
    lastSeenAt: now,
    expiresAt: now + SESSION_TTL,
    userAgent: c.req.header("user-agent")?.slice(0, 200) ?? null,
  });
  writeCookie(c, token);
}

export async function destroySession(c: Context<AppEnv>) {
  const secure = isSecure(c);
  const token = getCookie(c, cookieName(secure));
  if (token) {
    await c.var.db
      .update(schema.sessions)
      .set({ revokedAt: Date.now() })
      .where(eq(schema.sessions.idHash, await sha256Hex(token)));
  }
  deleteCookie(c, cookieName(secure), { path: "/", secure });
}

/** Cookie があればログイン中の人を c.var.user に載せる（なくてもエラーにしない） */
export const loadSession: MiddlewareHandler<AppEnv> = async (c, next) => {
  const token = getCookie(c, cookieName(isSecure(c)));
  if (token) {
    const now = Date.now();
    const idHash = await sha256Hex(token);
    const row = await c.var.db
      .select({
        idHash: schema.sessions.idHash,
        createdAt: schema.sessions.createdAt,
        lastSeenAt: schema.sessions.lastSeenAt,
        user: {
          id: schema.users.id,
          email: schema.users.email,
          name: schema.users.name,
          role: schema.users.role,
        },
      })
      .from(schema.sessions)
      .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
      .where(
        and(
          eq(schema.sessions.idHash, idHash),
          isNull(schema.sessions.revokedAt),
          gt(schema.sessions.expiresAt, now),
          isNull(schema.users.disabledAt),
        ),
      )
      .get();

    if (row) {
      c.set("user", row.user);
      c.set("session", { idHash: row.idHash, createdAt: row.createdAt });
      // 使うたびに期限を延ばす（書き込み回数を抑えるため 1 時間おき）
      if (now - row.lastSeenAt > TOUCH_INTERVAL) {
        await c.var.db
          .update(schema.sessions)
          .set({ lastSeenAt: now, expiresAt: now + SESSION_TTL })
          .where(eq(schema.sessions.idHash, idHash));
        writeCookie(c, token);
      }
    }
  }
  await next();
};

/** ログイン必須。role を指定すると権限も確認する（admin は approver の権限を含む） */
export const requireUser =
  (role: "approver" | "admin" = "approver"): MiddlewareHandler<AppEnv> =>
  async (c, next) => {
    const user = c.var.user;
    if (!user) return err(c, 401, "unauthenticated", "ログインしてください");
    if (role === "admin" && user.role !== "admin") {
      return err(c, 403, "forbidden", "管理者のみ操作できます");
    }
    await next();
  };

/** 重要操作の前に、ログインから 24 時間以内かを確認する */
export const requireRecentAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const session = c.var.session;
  if (!session || Date.now() - session.createdAt > RECENT_AUTH_WINDOW) {
    return err(c, 401, "reauth_required", "安全のため、もう一度ログインしてください");
  }
  await next();
};
