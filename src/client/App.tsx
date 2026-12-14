import { useEffect, useState } from "react";
import { api, ApiError, type Device, type User } from "./lib/api";
import { clearDeviceToken, getDeviceToken } from "./lib/device";
import { navigate, Redirect, useLocation } from "./lib/router";
import { startUploader } from "./lib/uploadQueue";
import { Home } from "./pages/Home";
import { Join } from "./pages/Join";
import { Login } from "./pages/Login";
import { Review } from "./pages/Review";

type Boot = { user: User | null; device: Device | null };

/** 起動時に、ログイン中の人と端末の鍵の状態を確かめる */
async function boot(): Promise<Boot> {
  const [user, device] = await Promise.all([
    api<{ user: User | null }>("/auth/me").then((r) => r.user).catch(() => null),
    (async () => {
      if (!(await getDeviceToken())) return null;
      try {
        return (await api<{ device: Device }>("/devices/me", { device: true })).device;
      } catch (e) {
        // 管理者に無効化された鍵は消す（通信エラーのときは消さない）
        if (e instanceof ApiError && e.status === 401) await clearDeviceToken();
        return null;
      }
    })(),
  ]);
  return { user, device };
}

export function App() {
  const { path, search } = useLocation();
  const [state, setState] = useState<Boot | null>(null);

  useEffect(() => {
    boot().then((s) => {
      setState(s);
      // 参加済みの端末なら、前回送れなかった写真の再送を始める
      if (s.device) startUploader();
    });
  }, []);

  if (!state) return <main className="page muted">読み込み中…</main>;

  const setUser = (user: User | null) => setState((s) => ({ ...s!, user }));
  const setDevice = (device: Device | null) => setState((s) => ({ ...s!, device }));

  async function deviceRevoked() {
    await clearDeviceToken();
    setDevice(null);
    navigate("/join", true);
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
    case "/review":
      if (!state.user) return <Redirect to={`/login?next=${encodeURIComponent(path)}`} />;
      return <Review user={state.user} onLogout={logout} />;
    default:
      return <Home device={state.device} user={state.user} onDeviceRevoked={deviceRevoked} />;
  }
}
