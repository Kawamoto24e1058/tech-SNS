import type { Device, User } from "../lib/api";
import { navigate, Redirect } from "../lib/router";

/** 入口。端末の鍵があれば撮影画面、ログイン済みなら承認画面へ */
export function Home({ device, user }: { device: Device | null; user: User | null }) {
  if (device) {
    return (
      <main className="page">
        <h1>撮影</h1>
        <p>{device.name} さんとして参加中です。</p>
        <p className="muted">撮影画面は準備中です。</p>
      </main>
    );
  }
  if (user) return <Redirect to="/review" />;
  return (
    <main className="page stack">
      <h1>テック部 ストーリーズ</h1>
      <button type="button" onClick={() => navigate("/join")}>撮影者として参加する</button>
      <button type="button" className="secondary" onClick={() => navigate("/login")}>
        承認者・管理者のログイン
      </button>
    </main>
  );
}
