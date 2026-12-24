import { useEffect, useState } from "react";
import { fetchOpenJoin, type Device, type Rules, type User } from "../lib/api";
import { navigate, Redirect } from "../lib/router";
import { Camera } from "./Camera";

/** 入口。参加済みの端末なら撮影画面、ログイン済みなら承認画面、どちらでもなければ案内 */
export function Home({
  device,
  rules,
  user,
  onDeviceRevoked,
}: {
  device: Device | null;
  rules: Rules | null;
  user: User | null;
  onDeviceRevoked: () => void;
}) {
  if (device) return <Camera device={device} rules={rules} onRevoked={onDeviceRevoked} />;
  if (user) return <Redirect to="/review" />;
  return <Start />;
}

function Start() {
  const [openJoin, setOpenJoin] = useState<boolean | null>(null);
  useEffect(() => {
    fetchOpenJoin().then(setOpenJoin);
  }, []);
  return (
    <main className="page stack">
      <header className="hero">
        <img src="/apple-touch-icon.png" alt="" width={64} height={64} className="hero-icon" />
        <h1 style={{ margin: 0 }}>テック部 ストーリーズ</h1>
        <p className="muted" style={{ margin: 0 }}>
          撮った写真が、確認のあと部の Instagram ストーリーズに投稿されます。
        </p>
      </header>

      <ol className="flow" aria-label="投稿までの流れ">
        <li><strong>撮る</strong><span>部員がこのアプリで撮影して送る</span></li>
        <li><strong>確認</strong><span>承認者が出してよいかチェック</span></li>
        <li><strong>投稿</strong><span>決まった時刻にストーリーズへ</span></li>
      </ol>

      <section className="card stack">
        <h2 className="card-title">写真を撮る人</h2>
        {openJoin ? (
          <>
            <p className="small" style={{ margin: 0 }}>名前を入れるだけで始められます。ログインは不要です。</p>
            <button type="button" onClick={() => navigate("/join")}>撮影をはじめる</button>
          </>
        ) : (
          <>
            <p className="small" style={{ margin: 0 }}>
              部の LINE グループや Discord にある<strong>参加リンク</strong>を開いてください（管理者の QR を読み取っても OK）。ログインは不要です。
            </p>
            <button type="button" className="secondary" onClick={() => navigate("/join")}>
              招待コードを手で入力する
            </button>
          </>
        )}
      </section>

      <section className="card stack">
        <h2 className="card-title">確認する人・管理者</h2>
        <p className="small" style={{ margin: 0 }}>写真の承認や、招待・設定の管理をします。</p>
        <button type="button" className={openJoin ? "secondary" : undefined} onClick={() => navigate("/login")}>ログイン</button>
      </section>
    </main>
  );
}
