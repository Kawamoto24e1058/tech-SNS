import { Hono, type MiddlewareHandler } from "hono";
import { and, count, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { schema } from "../db";
import type { AppEnv } from "../env";
import { hmacHex, randomToken, sha256Hex } from "../lib/crypto";
import { err, readJson } from "../lib/http";
import { getSettings } from "../lib/settings";

export const normalizeInviteCode = (v: unknown) =>
  typeof v === "string" ? v.toUpperCase().replace(/[^A-Z0-9]/g, "") : "";

export const inviteHash = (env: Env, code: string) => hmacHex(env.AUTH_SECRET, `invite:${code}`);

/** 撮影者の端末を Authorization: Bearer <鍵> で識別する */
export const requireDevice: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = c.req.header("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!token) return err(c, 401, "device_unauthenticated", "招待コードから参加してください");

  const db = c.var.db;
  const device = await db
    .select({ id: schema.devices.id, name: schema.devices.name, trusted: schema.devices.trusted, lastSeenAt: schema.devices.lastSeenAt })
    .from(schema.devices)
    .where(and(eq(schema.devices.tokenHash, await sha256Hex(token)), isNull(schema.devices.revokedAt)))
    .get();
  if (!device) return err(c, 401, "device_revoked", "この端末は無効です。管理者に招待コードをもらってください");

  const now = Date.now();
  if (!device.lastSeenAt || now - device.lastSeenAt > 60 * 60 * 1000) {
    await db.update(schema.devices).set({ lastSeenAt: now }).where(eq(schema.devices.id, device.id));
  }
  c.set("device", { id: device.id, name: device.name, trusted: device.trusted });
  await next();
};

export const deviceRoutes = new Hono<AppEnv>();

const JOIN_PER_IP_PER_HOUR = 5;

/** 参加のしかた（招待なしで参加できるか）。参加画面の表示に使う */
deviceRoutes.get("/join-info", async (c) => {
  const s = await getSettings(c.var.db);
  return c.json({ openJoin: s.openJoin });
});

/**
 * 撮影者として参加し、端末の鍵を受け取る。鍵はこの応答でしか返さない。
 * 招待コードがあればそれを使い、なければ「招待なしで参加できる」設定のときだけ参加できる。
 */
deviceRoutes.post("/join", async (c) => {
  const db = c.var.db;
  const body = await readJson(c);
  const code = normalizeInviteCode(body.code);
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 40) : "";
  if (!name) return err(c, 400, "invalid_name", "名前を入力してください");
  if (code && code.length !== 10) return err(c, 400, "invalid_code", "招待コードを確認してください");

  const now = Date.now();
  // 同じ回線からの大量登録を防ぐ（IP は HMAC にして保存）
  const ip = c.req.header("cf-connecting-ip") ?? "local";
  const ipHash = await hmacHex(c.env.AUTH_SECRET, `join-ip:${ip}`);
  const recent = await db
    .select({ n: count() })
    .from(schema.devices)
    .where(and(eq(schema.devices.joinIpHash, ipHash), gt(schema.devices.createdAt, now - 60 * 60 * 1000)))
    .get();
  if ((recent?.n ?? 0) >= JOIN_PER_IP_PER_HOUR) {
    return err(c, 429, "rate_limited", "参加が続いたため、しばらく待ってからお試しください");
  }

  let inviteId: string | null = null;
  if (code) {
    // 有効な招待コードなら使用回数を 1 増やす（上限を超えないよう条件付き UPDATE）
    const invite = await db
      .update(schema.invites)
      .set({ useCount: sql`${schema.invites.useCount} + 1` })
      .where(
        and(
          eq(schema.invites.codeHash, await inviteHash(c.env, code)),
          isNull(schema.invites.revokedAt),
          gt(schema.invites.expiresAt, now),
          or(isNull(schema.invites.maxUses), lt(schema.invites.useCount, schema.invites.maxUses)),
        ),
      )
      .returning({ id: schema.invites.id })
      .get();
    if (invite) inviteId = invite.id;
  }
  if (!inviteId) {
    const s = await getSettings(db);
    // 招待なしで参加できる設定なら、古い・止めたリンクから来た人もそのまま参加させる
    if (!s.openJoin) {
      return err(c, 400, "invalid_code", code ? "招待コードが正しくないか、期限が切れています" : "参加には招待リンクが必要です。管理者に聞いてください");
    }
  }

  const token = randomToken();
  const id = crypto.randomUUID();
  await db.insert(schema.devices).values({
    id,
    name,
    tokenHash: await sha256Hex(token),
    inviteId,
    joinIpHash: ipHash,
    createdAt: now,
    lastSeenAt: now,
  });
  return c.json({ device: { id, name }, token }, 201);
});

/** 端末情報と、撮影画面で案内に使う投稿ルール（承認の有無・自動投稿の時刻） */
deviceRoutes.get("/me", requireDevice, async (c) => {
  const s = await getSettings(c.var.db);
  let times: string[] = [];
  try {
    times = JSON.parse(s.autopickTimes);
  } catch {
    times = [];
  }
  return c.json({
    device: { id: c.var.device!.id, name: c.var.device!.name },
    rules: {
      // この端末の写真に承認が要るか（信頼済みなら不要）
      approvalRequired: s.approvalRequired && !c.var.device!.trusted,
      autopickEnabled: s.autopickEnabled,
      autopickTimes: times,
      trusted: c.var.device!.trusted,
    },
  });
});
