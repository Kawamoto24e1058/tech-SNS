import { eq } from "drizzle-orm";
import { schema, type DB } from "../db";

/** 団体設定（1 行のみ）。まだなければ既定値で作る */
export async function getSettings(db: DB) {
  const row = await db.select().from(schema.settings).where(eq(schema.settings.id, 1)).get();
  if (row) return row;
  await db.insert(schema.settings).values({ id: 1 }).onConflictDoNothing();
  return (await db.select().from(schema.settings).where(eq(schema.settings.id, 1)).get())!;
}
