import { sql } from "drizzle-orm";
import { schema, type DB } from "../db";

/**
 * 簡易ロック。Cron と「すぐ投稿」の処理が同時に走って二重投稿しないように使う。
 * 期限切れのロックは奪える（処理が途中で落ちても止まり続けない）。
 */
export async function acquireLock(db: DB, name: string, ttlMs: number, now = Date.now()) {
  const key = `lock.${name}`;
  const rows = await db
    .insert(schema.appState)
    .values({ key, value: String(now + ttlMs), updatedAt: now })
    .onConflictDoUpdate({
      target: schema.appState.key,
      set: { value: String(now + ttlMs), updatedAt: now },
      setWhere: sql`cast(${schema.appState.value} as integer) < ${now}`,
    })
    .returning({ key: schema.appState.key })
    .all();
  return rows.length > 0;
}

export async function releaseLock(db: DB, name: string) {
  await db
    .update(schema.appState)
    .set({ value: "0" })
    .where(sql`${schema.appState.key} = ${`lock.${name}`}`);
}
