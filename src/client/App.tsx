import { useEffect, useState } from "react";
import { api, ApiError, type Device, type Rules, type User } from "./lib/api";
import { clearDeviceToken, getDeviceToken } from "./lib/device";
import { navigate, Redirect, useLocation } from "./lib/router";
import { startUploader } from "./lib/uploadQueue";
import { Home } from "./pages/Home";
import { Join } from "./pages/Join";
import { Login } from "./pages/Login";
import { Review } from "./pages/Review";
import { Admin } from "./pages/Admin";
import { Account } from "./pages/Account";

const DEVICE_CACHE = "device-info";

type Boot = { user: User | null; device: Device | null; rules: Rules | null; deviceRevoked?: boolean };

/** 起動時に、ログイン中の人と端末の鍵の状態を確かめる */
async function boot(): Promise<Boot> {
  let deviceRevoked = false;
  let rules: Rules | null = null;
  const [user, device] = await Promise.all([
    api<{ user: User | null }>("/auth/me").then((r) => r.user).catch(() => null),
    (async () => {
      if (!(await getDeviceToken())) return null;
      try {
        const me = await api<{ device: Device; rules: Rules }>("/devices/me", { device: true });
        rules = me.rules;
        // 電波がない場所で開いても撮影画面を出せるよう、端末情報を覚えておく
        localStorage.setItem(DEVICE_CACHE, JSON.stringify(me));
        return me.device;
      } catch (e) {
        // 管理者に無効化された鍵は消す（通信エラーのときは消さない）
        if (e instanceof ApiError && e.status === 401) {
          await clearDeviceToken();
          localStorage.removeItem(DEVICE_CACHE);
          deviceRevoked = true;
          return null;
        }
        // 通信できないときは前回の情報で撮影画面を開く（写真は端末に貯めて、つながったら送る）
        try {
          const cached = JSON.parse(localStorage.getItem(DEVICE_CACHE) ?? "null") as { device: Device; rules: Rules } | null;
          rules = cached?.rules ?? null;
          return cached?.device ?? null;
        } catch {
          return null;
        }
      }
    })(),
  ]);
  return { user, device, rules, deviceRevoked };
}

export function App() {
  const { path, search } = useLocation();
  const [state, setState] = useState<Boot | null>(null);

  useEffect(() => {
    boot().then((s) => {
      setState(s);
      // 参加済みの端末なら、前回送れなかった写真の再送を始める
      if (s.device) startUploader();
      // 管理者に無効化された端末は、理由を伝えて参加画面へ
      if (s.deviceRevoked && !s.user) navigate("/join?revoked=1", true);
    });
  }, []);

  if (!state) return <main className="page muted">読み込み中…</main>;

  const setUser = (user: User | null) => setState((s) => ({ ...s!, user }));
  const setDevice = (device: Device | null) => setState((s) => ({ ...s!, device }));

  async function deviceRevoked() {
    await clearDeviceToken();
    localStorage.removeItem(DEVICE_CACHE);
    setDevice(null);
    navigate("/join?revoked=1", true);
  }

  async function logout() {
    await api("/auth/logout", { method: "POST" }).catch(() => {});
    setUser(null);
    navigate("/login", true);
  }

  switch (path) {
    case "/login":
      return <Login search={search} onLogin={setUser} />;
    case "/join":
      return <Join search={search} onJoined={setDevice} />;
    case "/camera":
      // 承認者・管理者が撮影するときの入口。まだ参加していなければ参加画面へ
      if (!state.device) return <Redirect to="/join" />;
      return <Home device={state.device} rules={state.rules} user={state.user} onDeviceRevoked={deviceRevoked} />;
    case "/review":
      if (!state.user) return <Redirect to={`/login?next=${encodeURIComponent(path)}`} />;
      return <Review user={state.user} onLogout={logout} />;
    case "/account":
      if (!state.user) return <Redirect to={`/login?next=${encodeURIComponent(path)}`} />;
      return <Account user={state.user} />;
    case "/admin":
      if (!state.user) return <Redirect to={`/login?next=${encodeURIComponent(path + search)}`} />;
      if (state.user.role !== "admin") return <Redirect to="/review" />;
      return <Admin user={state.user} />;
    default:
      return <Home device={state.device} rules={state.rules} user={state.user} onDeviceRevoked={deviceRevoked} />;
  }
}
