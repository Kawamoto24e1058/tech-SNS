import type { Device, User } from "../lib/api";
import { navigate, Redirect } from "../lib/router";
import { Camera } from "./Camera";

/** 入口。端末の鍵があれば撮影画面、ログイン済みなら承認画面へ */
export function Home({
  device,
  user,
  onDeviceRevoked,
}: {
  device: Device | null;
  user: User | null;
  onDeviceRevoked: () => void;
}) {
  if (device) return <Camera device={device} onRevoked={onDeviceRevoked} />;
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
