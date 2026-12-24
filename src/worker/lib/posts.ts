import { eq } from "drizzle-orm";
import { schema, type DB } from "../db";

/** 「すぐ投稿」の写真を投稿キューに入れる。同じ写真は二重に入らない（posts の一意制約） */
export async function enqueueInstantPost(db: DB, photoId: string) {
  // 写真の形式（ストーリー / 通常投稿）に合わせて投稿先を決める
  const photo = await db.select({ format: schema.photos.format }).from(schema.photos).where(eq(schema.photos.id, photoId)).get();
  if (!photo) return;
  await db
    .insert(schema.posts)
    .values({ id: crypto.randomUUID(), photoId, kind: "instant", target: photo.format, status: "queued", scheduledAt: Date.now() })
    .onConflictDoNothing();
}
