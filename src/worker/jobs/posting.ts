import { and, asc, eq, gte, inArray, isNull, lte, notExists, or, sql } from "drizzle-orm";
import { schema, type DB } from "../db";
import { getSettings } from "../lib/settings";
import { getState, setState } from "../lib/state";
import { acquireLock, releaseLock } from "../lib/lock";
import { signedMediaUrl } from "../lib/mediaUrl";
import { audit } from "../lib/audit";
import { loadAccount, updateToken } from "../instagram/account";
import {
  createStoryContainer,
  createFeedContainer,
  getContainerStatus,
  IgApiError,
  publishContainer,
  refreshToken,
} from "../instagram/client";
import { jst, notifyProblem } from "./notifications";

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const MAX_ATTEMPTS = 3;
const BATCH = 3; // 1 回の起動で処理する投稿数（無料プランのサブリクエスト上限 50 に収める）
const STATUS_POLLS = 4; // コンテナの準備完了を待つ回数
const POLL_INTERVAL = 3_000;
const LOCK_TTL = 5 * MINUTE;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** 同じ問題の通知は 1 日 1 回まで */
async function notifyOncePerDay(env: Env, db: DB, key: string, message: string, now: number) {
  const k = `notify.problem.${key}`;
  if ((await getState(db, k)) === jst(now).date) return;
  await setState(db, k, jst(now).date);
  await notifyProblem(env, message);
}

/**
 * 投稿キューを処理する。Cron（15 分ごと）と、「すぐ投稿」が決まった直後に呼ばれる。
 * queued → (コンテナ作成) → container_created → (準備完了を待って公開) → published
 */
export async function processPostQueue(env: Env, db: DB, now = Date.now()) {
  if (!(await acquireLock(db, "posts", LOCK_TTL, now))) return; // 別の処理が実行中
  try {
    const due = await db
      .select()
      .from(schema.posts)
      .where(and(inArray(schema.posts.status, ["queued", "container_created"]), lte(schema.posts.scheduledAt, now)))
      .orderBy(asc(schema.posts.scheduledAt))
      .limit(BATCH)
      .all();
    if (due.length === 0) return;

    const account = await loadAccount(env, db);
    if (!account || !account.token) {
      await notifyOncePerDay(env, db, "not_connected", `Instagram が連携されていないため、投稿待ちが ${due.length} 件以上あります: ${env.APP_ORIGIN}/admin?tab=posts`, now);
      return;
    }
    if (account.tokenExpiresAt <= now) {
      await notifyOncePerDay(env, db, "token_expired", `Instagram の連携が切れています。管理画面から連携し直してください: ${env.APP_ORIGIN}/admin?tab=posts`, now);
      return;
    }

    const settings = await getSettings(db);
    for (const post of due) {
      // 障害などで予定から大きく遅れた投稿は、自動では出さずに確認してもらう
      if (post.status === "queued" && now - post.scheduledAt > settings.lateThresholdMinutes * MINUTE) {
        await db.update(schema.posts).set({ status: "needs_review", lastError: "予定時刻から大きく遅れたため保留" }).where(eq(schema.posts.id, post.id));
        await notifyProblem(env, `予定から大きく遅れた投稿を保留しました。出すかどうか確認してください: ${env.APP_ORIGIN}/admin?tab=posts`);
        continue;
      }
      const stop = await processOne(env, db, post, account.igUserId, account.token, now);
      if (stop) break; // 連携切れ・上限到達のときは残りも出せない
    }
  } finally {
    await releaseLock(db, "posts");
  }
}

type Post = typeof schema.posts.$inferSelect;

/** 1 件を進める。以降の投稿も止めるべきなら true を返す */
async function processOne(env: Env, db: DB, post: Post, igUserId: string, token: string, now: number): Promise<boolean> {
  try {
    let containerId = post.containerId;
    if (post.status === "queued" || !containerId) {
      const imageUrl = await signedMediaUrl(env, post.photoId, now);
      if (post.target === "feed") {
        const photo = await db.select({ caption: schema.photos.caption }).from(schema.photos).where(eq(schema.photos.id, post.photoId)).get();
        containerId = await createFeedContainer(env, igUserId, token, imageUrl, photo?.caption ?? "");
      } else {
        containerId = await createStoryContainer(env, igUserId, token, imageUrl);
      }
      await db
        .update(schema.posts)
        .set({ status: "container_created", containerId, attempts: post.attempts + 1 })
        .where(eq(schema.posts.id, post.id));
    }

    for (let i = 0; i < STATUS_POLLS; i++) {
      const status = await getContainerStatus(env, containerId, token);
      if (status === "FINISHED") {
        const mediaId = await publishContainer(env, igUserId, token, containerId);
        await db
          .update(schema.posts)
          .set({ status: "published", mediaId, publishedAt: Date.now(), lastError: null })
          .where(eq(schema.posts.id, post.id));
        await audit(db, null, "post.publish", post.id, { photoId: post.photoId, kind: post.kind });
        return false;
      }
      if (status === "PUBLISHED") {
        await db.update(schema.posts).set({ status: "published", publishedAt: Date.now() }).where(eq(schema.posts.id, post.id));
        return false;
      }
      if (status === "ERROR" || status === "EXPIRED") {
        throw new IgApiError("invalid", `コンテナの状態が ${status} です`);
      }
      if (i < STATUS_POLLS - 1) await sleep(POLL_INTERVAL);
    }
    return false; // まだ準備中。次の起動で続きから
  } catch (e) {
    const err = e instanceof IgApiError ? e : new IgApiError("transient", String(e));
    const attempts = post.status === "queued" ? post.attempts + 1 : post.attempts;

    if (err.kind === "auth") {
      await db.update(schema.posts).set({ lastError: "連携切れ" }).where(eq(schema.posts.id, post.id));
      await notifyOncePerDay(env, db, "auth", `Instagram の連携が切れたため投稿できません。管理画面から連携し直してください: ${env.APP_ORIGIN}/admin?tab=posts`, now);
      return true;
    }
    if (err.kind === "rate_limit") {
      await db.update(schema.posts).set({ lastError: `投稿数の上限: ${err.message}` }).where(eq(schema.posts.id, post.id));
      await notifyOncePerDay(env, db, "rate_limit", "Instagram の投稿数の上限に達しました。時間をおいて自動で再開します", now);
      return true;
    }
    // 画像の不備・一時的な障害など: 新しいコンテナで数回やり直し、それでもだめなら失敗
    const failed = attempts >= MAX_ATTEMPTS;
    await db
      .update(schema.posts)
      .set({
        status: failed ? "failed" : "queued",
        containerId: null,
        attempts,
        lastError: err.message.slice(0, 300),
        // やり直しは少し後にする（指数的に間隔を空ける）
        scheduledAt: failed ? post.scheduledAt : now + 5 * MINUTE * 2 ** (attempts - 1),
      })
      .where(eq(schema.posts.id, post.id));
    if (failed) {
      await notifyProblem(env, `ストーリーズの投稿に ${attempts} 回失敗しました（${err.message.slice(0, 120)}）: ${env.APP_ORIGIN}/admin?tab=posts`);
    }
    return false;
  }
}

/**
 * 自動ピック。設定した時刻（日本時間）・曜日に、「自動投稿に入れる」が選ばれ、まだ投稿していない写真から 1 枚選ぶ。
 * Cron は 15 分ごとなので、「時刻 ≦ 今 < 時刻 + 15 分」の枠で 1 回だけ実行する。
 */
export async function runAutopick(env: Env, db: DB, now = Date.now()) {
  const settings = await getSettings(db);
  if (!settings.autopickEnabled) return;
  const t = jst(now);
  if (!(JSON.parse(settings.autopickDays) as number[]).includes(t.weekday)) return;

  for (const time of JSON.parse(settings.autopickTimes) as string[]) {
    const [h, m] = time.split(":").map(Number);
    const slot = h * 60 + m;
    if (t.minutes < slot || t.minutes >= slot + 15) continue;
    const key = `autopick.${t.date}.${time}`;
    if (await getState(db, key)) continue;
    await setState(db, key, String(now));

    const candidates = await db
      .select({ id: schema.photos.id })
      .from(schema.photos)
      .where(
        and(
          eq(schema.photos.status, "approved"),
          // 人が「自動投稿に入れる」を選んだ写真だけ。ボツやストックのままの写真は出さない
          eq(schema.photos.autoPost, true),
          eq(schema.photos.format, "story"), // 通常投稿は人が選んだときだけ
          isNull(schema.photos.deletedAt),
          // 管理者が登録した写真は古くなっても使う
          or(eq(schema.photos.source, "library"), gte(schema.photos.takenAt, now - settings.freshnessDays * DAY)),
          notExists(db.select({ x: sql`1` }).from(schema.posts).where(eq(schema.posts.photoId, schema.photos.id))),
        ),
      )
      .all();
    if (candidates.length === 0) {
      console.log(`[autopick] ${time}: 候補なし`);
      continue;
    }
    const pick = candidates[crypto.getRandomValues(new Uint32Array(1))[0] % candidates.length];
    await db
      .insert(schema.posts)
      .values({ id: crypto.randomUUID(), photoId: pick.id, kind: "autopick", status: "queued", scheduledAt: now })
      .onConflictDoNothing();
  }
}

/** 長期トークンの自動更新。残り 30 日を切ったら 1 日 1 回まで更新を試す */
export async function refreshTokenIfNeeded(env: Env, db: DB, now = Date.now()) {
  const account = await loadAccount(env, db);
  if (!account?.token) return;
  if (account.tokenExpiresAt - now > 30 * DAY) return;
  if (account.tokenExpiresAt <= now) {
    await notifyOncePerDay(env, db, "token_expired", `Instagram の連携が切れています。管理画面から連携し直してください: ${env.APP_ORIGIN}/admin?tab=posts`, now);
    return;
  }
  const k = "ig.refresh.date";
  if ((await getState(db, k)) === jst(now).date) return;
  await setState(db, k, jst(now).date);
  try {
    const r = await refreshToken(env, account.token);
    await updateToken(env, db, r.token, r.expiresAt);
    console.log("[ig] token refreshed");
  } catch (e) {
    const days = Math.ceil((account.tokenExpiresAt - now) / DAY);
    await notifyProblem(env, `Instagram の連携の自動更新に失敗しました（あと ${days} 日で切れます）。管理画面から連携し直してください: ${env.APP_ORIGIN}/admin?tab=posts`);
    console.error("[ig] refresh failed", e instanceof Error ? e.message : e);
  }
}
