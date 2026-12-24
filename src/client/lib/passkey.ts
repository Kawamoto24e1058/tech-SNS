import {
  browserSupportsWebAuthn,
  platformAuthenticatorIsAvailable,
  startAuthentication,
  startRegistration,
} from "@simplewebauthn/browser";
import { api, ApiError, type User } from "./api";

/** この端末で Face ID / Touch ID などのパスキーが使えるか */
export async function passkeyAvailable(): Promise<boolean> {
  if (!browserSupportsWebAuthn()) return false;
  return platformAuthenticatorIsAvailable().catch(() => false);
}

/** キャンセルされたときは null を返す（エラーとして見せない） */
function cancelled(e: unknown) {
  return e instanceof Error && (e.name === "NotAllowedError" || e.name === "AbortError");
}

export async function loginWithPasskey(): Promise<User | null> {
  const optionsJSON = await api<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("/auth/passkey/login/options", { body: {} });
  let response;
  try {
    response = await startAuthentication({ optionsJSON });
  } catch (e) {
    if (cancelled(e)) return null;
    throw new ApiError(0, "passkey", "Face ID でログインできませんでした。メールのコードでログインしてください");
  }
  try {
    const { user } = await api<{ user: User }>("/auth/passkey/login/verify", { body: response });
    markPasskeyHere();
    return user;
  } catch (e) {
    // 管理者に消された・削除済みのときは、次からボタンを出さない
    if (e instanceof ApiError && e.code === "invalid_passkey") localStorage.removeItem(HERE_KEY);
    throw e;
  }
}

export async function registerPasskey(): Promise<boolean> {
  const optionsJSON = await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/auth/passkey/register/options", { body: {} });
  let response;
  try {
    response = await startRegistration({ optionsJSON });
  } catch (e) {
    if (cancelled(e)) return false;
    if (e instanceof Error && e.name === "InvalidStateError") {
      throw new ApiError(0, "passkey", "この端末はすでに登録されています");
    }
    throw new ApiError(0, "passkey", "Face ID を登録できませんでした");
  }
  await api("/auth/passkey/register/verify", { body: response });
  markPasskeyHere();
  return true;
}

export type Passkey = { id: string; name: string; createdAt: number; lastUsedAt: number | null };

// この端末で Face ID を登録・使用したことがあるか（ログイン画面にボタンを出すかの目安）
const HERE_KEY = "passkey-here";
export const hasPasskeyHere = () => localStorage.getItem(HERE_KEY) === "1";
const markPasskeyHere = () => localStorage.setItem(HERE_KEY, "1");
