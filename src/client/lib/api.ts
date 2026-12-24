import { getDeviceToken } from "./device";

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

type Options = { method?: string; body?: unknown; device?: boolean };

/** API 呼び出し。失敗時はサーバーの日本語メッセージを持つ ApiError を投げる */
export async function api<T>(path: string, opts: Options = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const isForm = opts.body instanceof FormData;
  if (opts.body !== undefined && !isForm) headers["content-type"] = "application/json";
  if (opts.device) {
    const token = await getDeviceToken();
    if (token) headers.authorization = `Bearer ${token}`;
  }

  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers,
      body: isForm ? (opts.body as FormData) : opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "network", "通信できません。電波の良い場所でもう一度お試しください");
  }

  const data = (await res.json().catch(() => ({}))) as { error?: { code: string; message: string } };
  if (!res.ok) {
    // 重要操作でログインから時間が経っていたら、再ログインして同じ画面に戻る
    if (data.error?.code === "reauth_required") {
      const next = encodeURIComponent(location.pathname + location.search);
      history.pushState(null, "", `/login?reason=reauth&next=${next}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    }
    throw new ApiError(res.status, data.error?.code ?? "unknown", data.error?.message ?? "エラーが発生しました");
  }
  return data as T;
}

export type User = { id: string; email: string; name: string; role: "admin" | "approver" };
export type Device = { id: string; name: string };
/** 撮影画面で案内に使う投稿ルール */
export type Rules = { approvalRequired: boolean; autopickEnabled: boolean; autopickTimes: string[]; trusted?: boolean };

/** 招待なしで参加できるか（読めなければ false 扱い＝招待コード欄を出す） */
export const fetchOpenJoin = () =>
  api<{ openJoin: boolean }>("/devices/join-info").then((r) => r.openJoin).catch(() => false);
