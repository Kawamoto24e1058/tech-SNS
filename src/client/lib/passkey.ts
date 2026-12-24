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
  const { user } = await api<{ user: User }>("/auth/passkey/login/verify", { body: response });
  return user;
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
  return true;
}

export type Passkey = { id: string; name: string; createdAt: number; lastUsedAt: number | null };

// 「あとで」を選んだ人に毎回聞かないための印（端末ごと）
const DECLINED_KEY = "passkey-setup-declined";
export const setupDeclined = () => localStorage.getItem(DECLINED_KEY) === "1";
export const declineSetup = () => localStorage.setItem(DECLINED_KEY, "1");
