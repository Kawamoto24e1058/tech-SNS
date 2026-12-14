import { eq } from "drizzle-orm";
import { schema, type DB } from "../db";

export async function getState(db: DB, key: string): Promise<string | null> {
  const row = await db.select({ value: schema.appState.value }).from(schema.appState).where(eq(schema.appState.key, key)).get();
  return row?.value ?? null;
}

export async function setState(db: DB, key: string, value: string) {
  await db
    .insert(schema.appState)
    .values({ key, value, updatedAt: Date.now() })
    .onConflictDoUpdate({ target: schema.appState.key, set: { value, updatedAt: Date.now() } });
}
