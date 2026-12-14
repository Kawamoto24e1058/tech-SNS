import { eq } from "drizzle-orm";
import { schema, type DB } from "../db";
import { decryptToken, encryptToken } from "../lib/tokenCrypto";

/** 連携中のアカウントと復号したトークン（未連携なら null） */
export async function loadAccount(env: Env, db: DB) {
  const row = await db.select().from(schema.igAccount).where(eq(schema.igAccount.id, 1)).get();
  if (!row) return null;
  try {
    const token = await decryptToken(env.AUTH_SECRET, row.tokenCiphertext, row.tokenIv);
    return { ...row, token };
  } catch {
    // AUTH_SECRET を変えた場合など。再連携が必要
    return { ...row, token: null };
  }
}

export async function saveAccount(
  env: Env,
  db: DB,
  a: { igUserId: string; username: string; token: string; expiresAt: number; connectedBy: string },
) {
  const { ciphertext, iv } = await encryptToken(env.AUTH_SECRET, a.token);
  const values = {
    igUserId: a.igUserId,
    username: a.username,
    tokenCiphertext: ciphertext,
    tokenIv: iv,
    tokenExpiresAt: a.expiresAt,
    connectedBy: a.connectedBy,
    updatedAt: Date.now(),
  };
  await db
    .insert(schema.igAccount)
    .values({ id: 1, ...values })
    .onConflictDoUpdate({ target: schema.igAccount.id, set: values });
}

export async function updateToken(env: Env, db: DB, token: string, expiresAt: number) {
  const { ciphertext, iv } = await encryptToken(env.AUTH_SECRET, token);
  await db
    .update(schema.igAccount)
    .set({ tokenCiphertext: ciphertext, tokenIv: iv, tokenExpiresAt: expiresAt, updatedAt: Date.now() })
    .where(eq(schema.igAccount.id, 1));
}
