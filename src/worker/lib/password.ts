/**
 * パスワードの保存と照合。
 * PBKDF2-SHA256（Workers の上限 10 万回）に、さらにサーバーの秘密鍵（AUTH_SECRET）で HMAC を掛ける。
 * DB だけが漏れても、秘密鍵がなければ総当たりできない。
 */
const ITERATIONS = 100_000;
const enc = new TextEncoder();

const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function derive(secret: string, password: string, salt: Uint8Array, iterations: number) {
  const base = await crypto.subtle.importKey("raw", enc.encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, base, 256));
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, bits));
}

export async function hashPassword(secret: string, password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(await derive(secret, password, salt, ITERATIONS))}`;
}

export async function verifyPassword(secret: string, password: string, stored: string | null): Promise<boolean> {
  // 未設定・存在しない人でも同じだけ時間をかけ、登録の有無を推測させない
  const [kind, iter, salt, hash] = (stored ?? "").split("$");
  const ok = kind === "pbkdf2" && !!salt && !!hash && Number(iter) > 0 && Number(iter) <= ITERATIONS;
  const actual = await derive(secret, password, ok ? unb64(salt) : new Uint8Array(16), ok ? Number(iter) : ITERATIONS);
  if (!ok) return false;
  const expected = unb64(hash);
  return actual.byteLength === expected.byteLength && crypto.subtle.timingSafeEqual(actual, expected);
}

// よく使われるパスワード（ごく一部）。長さの条件と合わせて弾く
const COMMON = new Set([
  "password", "password1", "password123", "12345678", "123456789", "1234567890", "qwertyui", "qwerty123",
  "11111111", "00000000", "abcd1234", "iloveyou", "asdfghjk", "aaaaaaaa", "88888888", "abc12345",
  "momoyama", "techsns1", "passw0rd",
]);

/** 使えないパスワードなら理由（日本語）を返す */
export function passwordProblem(password: string, email: string): string | null {
  if (password.length < 8) return "パスワードは 8 文字以上にしてください";
  if (password.length > 128) return "パスワードは 128 文字以内にしてください";
  const lower = password.toLowerCase();
  if (COMMON.has(lower) || /^(.)\1+$/.test(password)) return "推測されやすいパスワードです。別のものにしてください";
  const local = email.split("@")[0]?.toLowerCase();
  if (local && local.length >= 3 && lower.includes(local)) return "メールアドレスを含まないパスワードにしてください";
  return null;
}
