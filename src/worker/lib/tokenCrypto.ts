// Instagram のアクセストークンを AES-GCM で暗号化して D1 に保存する。
// 鍵は AUTH_SECRET から HKDF で用途別に導出する（秘密情報の数を増やさないため）。
// AUTH_SECRET を変えると保存済みトークンは復号できなくなるので、再連携が必要になる。

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (u: Uint8Array) => btoa(String.fromCharCode(...u));
const unb64 = (s: string) => Uint8Array.from(atob(s), (ch) => ch.charCodeAt(0));

async function key(secret: string, purpose: string) {
  const base = await crypto.subtle.importKey("raw", enc.encode(secret), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: enc.encode("tech-sns"), info: enc.encode(purpose) },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

// purpose ごとに別の鍵になる（Instagram のトークン / 部の参加リンクのコード）
export async function encryptToken(secret: string, token: string, purpose = "ig-token-v1") {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await key(secret, purpose), enc.encode(token));
  return { ciphertext: b64(new Uint8Array(ct)), iv: b64(iv) };
}

export async function decryptToken(secret: string, ciphertext: string, iv: string, purpose = "ig-token-v1") {
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, await key(secret, purpose), unb64(ciphertext));
  return dec.decode(pt);
}
