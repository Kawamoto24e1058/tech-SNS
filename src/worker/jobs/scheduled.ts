import { createDb } from "../db";
import { notifyPendingIfNeeded, sendDailyHeartbeat } from "./notifications";

/**
 * 15 分ごとの定期処理。1 つが失敗しても残りは動かす。
 * （投稿キューの処理・トークンの自動更新は、Meta の実装時にここへ追加する）
 */
export async function runScheduled(env: Env, now = Date.now()) {
  const db = createDb(env.DB);
  const jobs: [string, () => Promise<unknown>][] = [
    ["pending", () => notifyPendingIfNeeded(env, db, now)],
    ["heartbeat", () => sendDailyHeartbeat(env, db, now)],
  ];
  for (const [name, job] of jobs) {
    try {
      await job();
    } catch (e) {
      console.error(`[scheduled:${name}]`, e);
    }
  }
}
