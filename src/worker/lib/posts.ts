import { schema, type DB } from "../db";

/** 「すぐ投稿」の写真を投稿キューに入れる。同じ写真は二重に入らない（posts の一意制約） */
export async function enqueueInstantPost(db: DB, photoId: string) {
  await db
    .insert(schema.posts)
    .values({ id: crypto.randomUUID(), photoId, kind: "instant", status: "queued", scheduledAt: Date.now() })
    .onConflictDoNothing();
}
