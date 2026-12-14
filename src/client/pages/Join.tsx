import { useState, type FormEvent } from "react";
import { api, ApiError, type Device } from "../lib/api";
import { isIOS, isStandalone, setDeviceToken } from "../lib/device";
import { navigate } from "../lib/router";
import { startUploader } from "../lib/uploadQueue";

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

function AddToHomeGuide({ code }: { code: string }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }
  return (
    <main className="page">
      <h1>撮影者として参加</h1>
      <p>参加の前に、このページをホーム画面に追加してください。</p>
      {code && (
        <div className="card stack">
          <p className="small muted">あとで入力する招待コード</p>
          <p className="code">{code}</p>
          <button type="button" onClick={copy}>{copied ? "コピーしました" : "コードをコピー"}</button>
        </div>
      )}
      <ol className="steps">
        <li>画面下の <strong>共有ボタン</strong>（四角から矢印が出たマーク）を押す</li>
        <li><strong>「ホーム画面に追加」</strong>を選んで「追加」を押す</li>
        <li>ホーム画面にできたアイコンから開き、招待コードを入力する</li>
      </ol>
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
      <h1>撮影者として参加</h1>
      {revoked && (
        <p className="notice" role="status">
          この端末は使えなくなりました。管理者に新しい招待コードをもらってください。
        </p>
      )}
      <form onSubmit={submit} className="stack">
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
        <label>
          お名前（表示用）
          <input autoComplete="name" maxLength={40} required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button type="submit" disabled={busy || code.replace("-", "").length !== 10 || !name.trim()}>
          {busy ? "参加中…" : "参加する"}
        </button>
      </form>
      <p className="muted small">招待コードは管理者からもらってください。ログインやパスワードは不要です。</p>
    </main>
  );
}
