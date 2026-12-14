import { createDb } from "../db";
import { notifyPendingIfNeeded, sendDailyHeartbeat } from "./notifications";
import { processPostQueue, refreshTokenIfNeeded, runAutopick } from "./posting";

/**
 * 15 分ごとの定期処理。1 つが失敗しても残りは動かす。
 */
export async function runScheduled(env: Env, now = Date.now()) {
  const db = createDb(env.DB);
  const jobs: [string, () => Promise<unknown>][] = [
    ["autopick", () => runAutopick(env, db, now)],
    ["posts", () => processPostQueue(env, db, now)],
    ["token", () => refreshTokenIfNeeded(env, db, now)],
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
