import type { Context } from "hono";

export const normalizeEmail = (v: unknown) =>
  typeof v === "string" ? v.trim().toLowerCase() : "";

export const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 254;

/** JSON 本文を読む。壊れていれば空オブジェクト */
export async function readJson(c: Context): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export const err = (c: Context, status: 400 | 401 | 403 | 404 | 409 | 429 | 502, code: string, message: string) =>
  c.json({ error: { code, message } }, status);
