// 偽の Meta（Instagram API）サーバー。テスト専用。使い方は README を参照
import http from "node:http";
const PORT = 8789;
const IG_USER = "17841400000000";
const state = { mode: "ok", calls: [], containers: {}, validTokens: new Set(), n: 0 };
const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const metaErr = (res, code, status = 400, msg = "error") => json(res, status, { error: { message: msg, code } });
const readBody = (req) => new Promise((r) => { let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => r(new URLSearchParams(b))); });

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  const q = url.searchParams;
  const p = url.pathname.replace(/^\/v\d+\.\d+/, "");
  const body = req.method === "POST" ? await readBody(req) : new URLSearchParams();
  const token = q.get("access_token") || body.get("access_token");
  const log = (what, extra = {}) => state.calls.push({ what, ...extra });

  if (p === "/__mode") { state.mode = q.get("m"); return json(res, 200, { mode: state.mode }); }
  if (p === "/__log") return json(res, 200, state.calls);

  if (p === "/oauth/authorize") {
    log("authorize", { scope: q.get("scope") });
    const back = new URL(q.get("redirect_uri"));
    back.searchParams.set("code", "CODE123#_");
    back.searchParams.set("state", q.get("state"));
    res.writeHead(302, { location: back.toString() }); return res.end();
  }
  if (p === "/oauth/access_token") {
    log("token_exchange", { code: body.get("code"), secretOk: body.get("client_secret") === "sec" });
    if (body.get("code") !== "CODE123" || body.get("client_secret") !== "sec") return metaErr(res, 100, 400, "bad code");
    return json(res, 200, { data: [{ access_token: "short-token", user_id: 999, permissions: "instagram_business_basic" }] });
  }
  if (p === "/access_token") {
    log("long_token");
    const t = `long-${++state.n}`; state.validTokens.add(t);
    return json(res, 200, { access_token: t, token_type: "bearer", expires_in: 5184000 });
  }
  if (p === "/refresh_access_token") {
    log("refresh", { tokenValid: state.validTokens.has(token) });
    const t = `long-${++state.n}`; state.validTokens.add(t);
    return json(res, 200, { access_token: t, token_type: "bearer", expires_in: 5184000 });
  }
  // ここから先はトークン必須
  if (state.mode === "auth" || !state.validTokens.has(token)) { log("auth_error", { path: p }); return metaErr(res, 190, 400, "Invalid OAuth access token"); }
  if (p === "/me") return json(res, 200, { user_id: IG_USER, username: "momoyama_tech" });

  if (p === `/${IG_USER}/media` && req.method === "POST") {
    if (state.mode === "ratelimit") { log("media_ratelimit"); return metaErr(res, 9, 400, "Application request limit reached"); }
    if (state.mode === "fail") { log("media_fail"); return metaErr(res, 100, 400, "Only photo or video can be accepted as media type."); }
    // 本物と同じく image_url から画像を取りに行く
    const imageUrl = body.get("image_url");
    let fetched = 0, ctype = "";
    try { const r = await fetch(imageUrl); fetched = r.status; ctype = r.headers.get("content-type"); await r.arrayBuffer(); } catch { fetched = -1; }
    log("media_create", { mediaType: body.get("media_type"), fetched, ctype });
    if (fetched !== 200 || ctype !== "image/jpeg") return metaErr(res, 9004, 400, "The media could not be fetched from this uri");
    const id = `C${++state.n}`; state.containers[id] = { polls: 0 };
    return json(res, 200, { id });
  }
  if (state.containers[p.slice(1)] && q.get("fields") === "status_code") {
    const c = state.containers[p.slice(1)];
    c.polls++;
    const status = c.polls === 1 ? "IN_PROGRESS" : "FINISHED";
    log("status", { status });
    return json(res, 200, { status_code: status, id: p.slice(1) });
  }
  if (p === `/${IG_USER}/media_publish`) {
    log("publish", { creation: body.get("creation_id") });
    return json(res, 200, { id: `M${++state.n}` });
  }
  log("unknown", { path: p }); json(res, 404, { error: { message: "unknown", code: 803 } });
}).listen(PORT, () => console.log("mock meta on", PORT));
