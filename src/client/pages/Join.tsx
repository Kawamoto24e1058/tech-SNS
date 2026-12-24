import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, fetchOpenJoin, type Device } from "../lib/api";
import { isIOS, isStandalone, setDeviceToken } from "../lib/device";
import { navigate } from "../lib/router";
import { startUploader } from "../lib/uploadQueue";
import { canPromptInstall, justInstalled, promptInstall, subscribeInstall } from "../lib/install";

const formatCode = (v: string) => {
  const s = v.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);
  return s.length > 5 ? `${s.slice(0, 5)}-${s.slice(5)}` : s;
};

export function Join({ search, onJoined }: { search: string; onJoined: (d: Device) => void }) {
  const params = new URLSearchParams(search);
  const codeFromUrl = formatCode(params.get("code") ?? "");
  const revoked = params.get("revoked") === "1";

  // iPhone の Safari で開いた場合は、先にホーム画面への追加を案内する。
  // Safari とホーム画面のアプリは保存領域が別のため、Safari で参加しても鍵がアプリに引き継がれない。
  if (isIOS() && !isStandalone()) return <AddToHomeGuide code={codeFromUrl} />;
  return <JoinForm initialCode={codeFromUrl} onJoined={onJoined} revoked={revoked} />;
}

/** LINE・Instagram などのアプリ内ブラウザ（ホーム画面に追加できない） */
const isInAppBrowser = () => /Line\/|Instagram|FBAN|FBAV|Twitter|MicroMessenger/i.test(navigator.userAgent);

function AddToHomeGuide({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);

  // ホーム画面に追加したアプリが、招待コード入りの画面から始まるようにする
  useEffect(() => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]');
    if (!link) return;
    const original = link.href;
    link.href = code ? `/api/manifest?join=${encodeURIComponent(code.replace("-", ""))}` : "/api/manifest?start=join";
    return () => { link.href = original; };
  }, [code]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  if (isInAppBrowser()) {
    return (
      <main className="page stack">
        <button type="button" className="back" onClick={() => navigate("/")}>‹ ホーム</button>
        <h1>Safari で開いてください</h1>
        <p>このアプリは Safari から使います。</p>
        <ol className="steps">
          <li>画面の右下か右上にある <strong>「…」や共有マーク</strong> を押す</li>
          <li><strong>「Safari で開く」</strong>（または「ブラウザで開く」）を選ぶ</li>
        </ol>
        <p className="muted small">うまくいかないときは、iPhone の標準カメラで招待 QR を読み取り直してください。</p>
      </main>
    );
  }

  return (
    <main className="page stack">
      <button type="button" className="back" onClick={() => navigate("/")}>‹ ホーム</button>
      <h1>撮影者として参加</h1>
      <p style={{ margin: 0 }}>
        まず、このアプリを<strong>ホーム画面に追加</strong>します（1 回だけ・30 秒）。
      </p>
      <ol className="steps big-steps">
        <li>
          <strong>共有ボタン</strong>
          <span className="share-icon" aria-hidden="true">⬆︎</span>
          を押す
          <span className="muted small">（四角から上向きの矢印が出たマーク。見当たらないときは、右下の「…」→「共有」）</span>
        </li>
        <li>
          メニューを下にスクロールして <strong>「ホーム画面に追加」</strong> を押し、右上の <strong>「追加」</strong>
          <span className="muted small">（「Web アプリとして開く」が出たらオンのまま）</span>
        </li>
        <li>
          ホーム画面にできた <strong>カメラのアイコン</strong> を開く
          <span className="muted small">（名前を入れたら完了です）</span>
        </li>
      </ol>
      {code && (
        <details className="card">
          <summary className="small">招待コードが入っていなかったとき</summary>
          <div className="stack" style={{ marginTop: 12 }}>
            <p className="code">{code}</p>
            <button type="button" className="secondary" onClick={copy}>{copied ? "コピーしました" : "コードをコピー"}</button>
          </div>
        </details>
      )}
      <p className="muted small" style={{ margin: 0 }}>
        ホーム画面から開くと、全画面で使え、撮った写真も消えにくくなります。
      </p>
    </main>
  );
}

function JoinForm({
  initialCode,
  onJoined,
  revoked,
}: {
  initialCode: string;
  onJoined: (d: Device) => void;
  revoked: boolean;
}) {
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState("");
  // 招待なしで参加できる設定なら、招待コード欄は出さない（リンクから来た人はコードも一緒に送る）
  const [openJoin, setOpenJoin] = useState<boolean | null>(null);
  useEffect(() => {
    fetchOpenJoin().then(setOpenJoin);
  }, []);
  const showCode = openJoin === false;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const res = await api<{ device: Device; token: string }>("/devices/join", { body: { code, name } });
      await setDeviceToken(res.token);
      onJoined(res.device);
      startUploader();
      navigate("/", true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "エラーが発生しました");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="page">
      <button type="button" className="back" onClick={() => navigate("/")}>‹ ホーム</button>
      <h1>撮影者として参加</h1>
      <InstallOffer />
      <p className="muted" style={{ marginTop: 0 }}>あと少しです。名前を入れると、すぐ撮影できます。</p>
      {revoked && (
        <p className="notice" role="status">
          この端末は使えなくなりました。心当たりがないときは管理者に確認してください。
        </p>
      )}
      <form onSubmit={submit} className="stack">
        {showCode && (
        <label>
            招待コード
            <input
              autoCapitalize="characters"
              autoComplete="off"
              placeholder="XXXXX-XXXXX"
              required
              value={code}
              onChange={(e) => setCode(formatCode(e.target.value))}
            />
          </label>
        )}
        <label>
          お名前（承認する人に表示されます）
          <input autoComplete="name" maxLength={40} required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={busy || openJoin === null || (showCode && code.replace("-", "").length !== 10) || !name.trim()}>
          {busy ? "参加中…" : "参加する"}
        </button>
      </form>
      <p className="muted small">
        {showCode ? "招待コードは管理者の画面の「招待」で発行されます。" : ""}ログインやパスワードは不要です。
      </p>
    </main>
  );
}

/** Android の Chrome など、ボタンだけでホーム画面に追加できるブラウザ向けの案内 */
function InstallOffer() {
  const [, rerender] = useState(0);
  useEffect(() => subscribeInstall(() => rerender((n) => n + 1)), []);
  if (isStandalone()) return null;
  if (justInstalled()) {
    return <p className="notice">ホーム画面に追加しました。このまま参加しても、ホーム画面のアイコンから開いても使えます。</p>;
  }
  if (!canPromptInstall()) return null;
  return (
    <div className="card stack" style={{ marginBottom: 16 }}>
      <p className="small" style={{ margin: 0 }}>ホーム画面に追加すると、アプリのようにすぐ開けます。</p>
      <button type="button" className="secondary" onClick={() => promptInstall()}>ホーム画面に追加</button>
    </div>
  );
}
