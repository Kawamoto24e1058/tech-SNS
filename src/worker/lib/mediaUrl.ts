import { hmacHex, safeEqual } from "./crypto";

// Meta が投稿時に画像を取りに来るための、期限付きの署名 URL。
// R2 を公開せず、Worker が署名を確かめてから画像を返す。
export const MEDIA_URL_TTL = 60 * 60 * 1000; // 1 時間

const sign = (secret: string, photoId: string, exp: number) =>
  hmacHex(secret, `media:${photoId}:${exp}`).then((h) => h.slice(0, 40));

export async function signedMediaUrl(env: Env, photoId: string, now = Date.now()) {
  const exp = now + MEDIA_URL_TTL;
  const sig = await sign(env.AUTH_SECRET, photoId, exp);
  return `${env.APP_ORIGIN}/api/media/${photoId}.jpg?exp=${exp}&sig=${sig}`;
}

export async function verifyMediaSignature(env: Env, photoId: string, exp: number, sig: string, now = Date.now()) {
  if (!Number.isFinite(exp) || exp < now || exp > now + MEDIA_URL_TTL + 60_000) return false;
  return safeEqual(sig, await sign(env.AUTH_SECRET, photoId, exp));
}
