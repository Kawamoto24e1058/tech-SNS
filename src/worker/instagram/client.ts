/**
 * Instagram API（Instagram Login 方式）の呼び出し。
 * エンドポイントとパラメーターは Meta の公式ドキュメントに基づく想定で、実機検証で確かめる前提。
 * 接続先は環境変数で差し替えられる（テストでは偽の Meta サーバーにつなぐ）。
 *
 * 注意: アクセストークンを含む URL や応答はログに出さない。
 */

export type IgErrorKind = "auth" | "rate_limit" | "transient" | "invalid";

export class IgApiError extends Error {
  constructor(
    public kind: IgErrorKind,
    message: string,
    public code?: number,
  ) {
    super(message);
  }
}

const graphBase = (env: Env) => {
  const base = (env.IG_GRAPH_BASE || "https://graph.instagram.com").replace(/\/$/, "");
  return env.IG_API_VERSION ? `${base}/${env.IG_API_VERSION}` : base;
};
const graphRoot = (env: Env) => (env.IG_GRAPH_BASE || "https://graph.instagram.com").replace(/\/$/, "");
const oauthBase = (env: Env) => (env.IG_OAUTH_BASE || "https://www.instagram.com").replace(/\/$/, "");
const tokenBase = (env: Env) => (env.IG_TOKEN_BASE || "https://api.instagram.com").replace(/\/$/, "");

type MetaError = { error?: { message?: string; code?: number; error_subcode?: number; is_transient?: boolean } };

function classify(status: number, body: MetaError): IgApiError {
  const e = body.error ?? {};
  const code = e.code;
  const msg = e.message ?? `HTTP ${status}`;
  if (code === 190 || status === 401) return new IgApiError("auth", msg, code);
  // 4/17/32/613: 呼び出し回数の上限, 9: 投稿数の上限など
  if ([4, 9, 17, 32, 613].includes(code ?? -1) || status === 429) return new IgApiError("rate_limit", msg, code);
  if (status >= 500 || e.is_transient) return new IgApiError("transient", msg, code);
  return new IgApiError("invalid", msg, code);
}

async function call<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new IgApiError("transient", "Instagram に接続できませんでした");
  }
  const body = (await res.json().catch(() => ({}))) as T & MetaError;
  if (!res.ok || (body as MetaError).error) throw classify(res.status, body);
  return body;
}

const form = (params: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams(params).toString(),
});

// ---------- 連携（OAuth） ----------

export const IG_SCOPES = ["instagram_business_basic", "instagram_business_content_publish"];

export function authorizeUrl(env: Env, redirectUri: string, state: string) {
  const q = new URLSearchParams({
    client_id: env.IG_APP_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: IG_SCOPES.join(","),
    state,
  });
  return `${oauthBase(env)}/oauth/authorize?${q}`;
}

/** 認可コード → 短期トークン → 長期トークン（約 60 日）。アカウント情報も取る */
export async function exchangeCode(env: Env, code: string, redirectUri: string) {
  type Short = { access_token?: string; user_id?: number | string; data?: { access_token: string; user_id: number | string }[] };
  const short = await call<Short>(
    `${tokenBase(env)}/oauth/access_token`,
    form({
      client_id: env.IG_APP_ID,
      client_secret: env.IG_APP_SECRET,
      grant_type: "authorization_code",
      redirect_uri: redirectUri,
      code,
    }),
  );
  const shortToken = short.access_token ?? short.data?.[0]?.access_token;
  if (!shortToken) throw new IgApiError("invalid", "トークンを取得できませんでした");

  const long = await call<{ access_token: string; expires_in: number }>(
    `${graphRoot(env)}/access_token?` +
      new URLSearchParams({ grant_type: "ig_exchange_token", client_secret: env.IG_APP_SECRET, access_token: shortToken }),
  );
  const me = await getMe(env, long.access_token);
  return { token: long.access_token, expiresAt: Date.now() + long.expires_in * 1000, ...me };
}

export async function getMe(env: Env, token: string) {
  const me = await call<{ user_id: string | number; username: string }>(
    `${graphBase(env)}/me?` + new URLSearchParams({ fields: "user_id,username", access_token: token }),
  );
  return { igUserId: String(me.user_id), username: me.username };
}

/** 長期トークンの更新（発行から 24 時間以上・期限内であること） */
export async function refreshToken(env: Env, token: string) {
  const r = await call<{ access_token: string; expires_in: number }>(
    `${graphRoot(env)}/refresh_access_token?` +
      new URLSearchParams({ grant_type: "ig_refresh_token", access_token: token }),
  );
  return { token: r.access_token, expiresAt: Date.now() + r.expires_in * 1000 };
}

// ---------- 投稿 ----------

/** ストーリーズのメディアコンテナを作る（Meta が image_url から画像を取りに来る） */
export async function createStoryContainer(env: Env, igUserId: string, token: string, imageUrl: string) {
  const r = await call<{ id: string }>(
    `${graphBase(env)}/${igUserId}/media`,
    form({ image_url: imageUrl, media_type: "STORIES", access_token: token }),
  );
  return r.id;
}

/** 通常投稿（フィード）の写真 1 枚 */
export async function createFeedContainer(env: Env, igUserId: string, token: string, imageUrl: string, caption: string) {
  const r = await call<{ id: string }>(
    `${graphBase(env)}/${igUserId}/media`,
    form({ image_url: imageUrl, caption, access_token: token }),
  );
  return r.id;
}

export type ContainerStatus = "FINISHED" | "IN_PROGRESS" | "ERROR" | "EXPIRED" | "PUBLISHED";

export async function getContainerStatus(env: Env, containerId: string, token: string) {
  const r = await call<{ status_code: ContainerStatus }>(
    `${graphBase(env)}/${containerId}?` + new URLSearchParams({ fields: "status_code", access_token: token }),
  );
  return r.status_code;
}

export async function publishContainer(env: Env, igUserId: string, token: string, containerId: string) {
  const r = await call<{ id: string }>(
    `${graphBase(env)}/${igUserId}/media_publish`,
    form({ creation_id: containerId, access_token: token }),
  );
  return r.id;
}
