import { useCallback, useEffect, useRef, useState } from "react";
import { api, type Device, type Rules } from "../lib/api";
import { composeStory, STORY_H, STORY_W, type ComposedImage } from "../lib/image";
import { navigate } from "../lib/router";
import { enqueue, subscribe, type QueueState } from "../lib/uploadQueue";
import { IconFlip, IconImages } from "../components/Icons";

// original: 端末に保存するための元画像（ライブカメラで撮った写真は写真アプリに残らないため）
type Shot = { image: ComposedImage; url: string; takenAt: number; original: Blob; canSave: boolean };

const GUIDE_KEY = "camera-guide-seen";

/** 投稿ルールを、撮る人向けの一文にする */
function ruleText(rules: Rules | null) {
  const approval = rules?.approvalRequired ?? true;
  return {
    approval,
    post: approval ? "承認されたら、すぐストーリーに出ます" : "すぐストーリーに出ます",
    // ストックは自動では出ない。承認する人が「自動投稿に入れる」を選んだものだけが出る
    keep: "自動では出ません。承認する人が使うか決めます",
    posted: approval ? "送りました。承認されたらストーリーに出ます" : "投稿しました",
    kept: "ストックに保存しました",
  };
}

type CameraState = "starting" | "live" | "unavailable";

/** アプリの中で動くカメラ（getUserMedia）。使えない端末では標準カメラに切り替える */
function useLiveCamera(active: boolean) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [state, setState] = useState<CameraState>("starting");
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [resume, setResume] = useState(0);

  const stop = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => {
    if (!active) return stop();
    if (!navigator.mediaDevices?.getUserMedia) {
      setState("unavailable");
      return;
    }
    let cancelled = false;
    setState("starting");
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1920 } },
      })
      .then(async (stream) => {
        if (cancelled) return stream.getTracks().forEach((t) => t.stop());
        stop();
        streamRef.current = stream;
        const v = videoRef.current;
        if (v) {
          v.srcObject = stream;
          await v.play().catch(() => {});
        }
        setState("live");
      })
      .catch(() => {
        if (!cancelled) setState("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [active, facing, resume, stop]);

  // アプリを裏に回したらカメラを止める（電池とプライバシーのため）。戻ったら再開
  useEffect(() => {
    const onVis = () => {
      if (document.hidden) stop();
      else if (active && !streamRef.current) setResume((n) => n + 1);
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [active, stop]);

  useEffect(() => stop, [stop]);

  /** 画面の枠（9:16）と同じ範囲を切り出して撮る */
  async function capture(): Promise<Blob> {
    const v = videoRef.current!;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const ratio = STORY_W / STORY_H;
    const sw = vw / vh > ratio ? vh * ratio : vw;
    const sh = vw / vh > ratio ? vh : vw / ratio;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(sw);
    canvas.height = Math.round(sh);
    const ctx = canvas.getContext("2d")!;
    if (facing === "user") {
      // 自撮りは画面と同じ向き（鏡写し）で保存する
      ctx.translate(canvas.width, 0);
      ctx.scale(-1, 1);
    }
    ctx.drawImage(v, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("capture"))), "image/jpeg", 0.92));
  }

  const flip = () => setFacing((f) => (f === "environment" ? "user" : "environment"));
  return { videoRef, state, facing, capture, flip };
}

export function Camera({ device, rules: initialRules, onRevoked }: { device: Device; rules: Rules | null; onRevoked: () => void }) {
  const fileRef = useRef<HTMLInputElement>(null);
  const libraryRef = useRef<HTMLInputElement>(null);
  const [shot, setShot] = useState<Shot | null>(null);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [queue, setQueue] = useState<QueueState | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [flash, setFlash] = useState("");
  const [menu, setMenu] = useState(false);
  const [rules, setRules] = useState<Rules | null>(initialRules);
  const [guide, setGuide] = useState<"first" | "help" | null>(() => (localStorage.getItem(GUIDE_KEY) !== "1" ? "first" : null));
  const cam = useLiveCamera(!shot && !guide && !menu);

  // 参加した直後や、管理者が「信頼」を変えたときに備えて、開くたびに投稿ルールを読み直す
  useEffect(() => {
    api<{ rules: Rules }>("/devices/me", { device: true }).then((r) => setRules(r.rules)).catch(() => {});
  }, []);
  const text = ruleText(rules);

  useEffect(() => subscribe(setQueue), []);
  useEffect(() => {
    if (queue?.deviceRevoked) onRevoked();
  }, [queue?.deviceRevoked, onRevoked]);
  useEffect(() => {
    const on = () => setOnline(true);
    const off = () => setOnline(false);
    window.addEventListener("online", on);
    window.addEventListener("offline", off);
    return () => {
      window.removeEventListener("online", on);
      window.removeEventListener("offline", off);
    };
  }, []);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  async function load(blob: Blob | undefined, takenAt: number, canSave: boolean) {
    if (!blob) return;
    setError("");
    setBusy(true);
    setSaved(false);
    try {
      const image = await composeStory(blob);
      setShot({ image, url: URL.createObjectURL(image.blob), takenAt, original: blob, canSave });
    } catch {
      setError("写真を読み込めませんでした。もう一度撮影してください");
    } finally {
      setBusy(false);
      if (fileRef.current) fileRef.current.value = "";
      if (libraryRef.current) libraryRef.current.value = "";
    }
  }

  async function shoot() {
    if (cam.state !== "live") return fileRef.current?.click();
    try {
      await load(await cam.capture(), Date.now(), true);
    } catch {
      setError("撮影できませんでした。もう一度お試しください");
    }
  }

  /** 元の写真を写真アプリに保存する（共有メニューの「画像を保存」） */
  async function saveOriginal() {
    if (!shot) return;
    const file = new File([shot.original], `photo-${shot.takenAt}.jpg`, { type: "image/jpeg" });
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
    try {
      if (nav.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        setSaved(true);
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
    const a = document.createElement("a");
    a.href = URL.createObjectURL(file);
    a.download = file.name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    setSaved(true);
  }

  async function send(post: boolean) {
    if (!shot) return;
    await enqueue(shot.image.blob, shot.image.thumb, shot.takenAt, post);
    setShot(null);
    setFlash(post ? text.posted : text.kept);
    setTimeout(() => setFlash(""), 3500);
  }

  const closeGuide = () => {
    localStorage.setItem(GUIDE_KEY, "1");
    setGuide(null);
  };

  if (guide) return <Guide rules={rules} first={guide === "first"} onClose={closeGuide} />;

  const hiddenInputs = (
    <>
      <input ref={fileRef} type="file" accept="image/*" capture="environment" hidden onChange={(e) => load(e.target.files?.[0], Date.now(), true)} />
      <input
        ref={libraryRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          load(f, f?.lastModified || Date.now(), false);
        }}
      />
    </>
  );

  // ---- 撮った写真の確認 ----
  if (shot) {
    return (
      <main className="cam">
        <div className="cam-frame">
          <img className="cam-media" src={shot.url} alt="撮影した写真（ストーリーズでの見え方）" />
        </div>
        <div className="cam-sheet">
          <button type="button" className="two-line" onClick={() => send(true)}>
            ストーリーに投稿
            <span className="btn-sub">{text.post}</span>
          </button>
          <button type="button" className="secondary two-line cam-secondary" onClick={() => send(false)}>
            ストックに保存
            <span className="btn-sub">{text.keep}</span>
          </button>
          <div className="row spread">
            <button type="button" className="link cam-link" onClick={() => setShot(null)}>‹ 撮り直す</button>
            {shot.canSave && (
              <button type="button" className="link cam-link" onClick={saveOriginal}>
                {saved ? "保存しました" : "端末にも保存"}
              </button>
            )}
          </div>
        </div>
      </main>
    );
  }

  // ---- メニュー ----
  if (menu) {
    return (
      <main className="page stack">
        <button type="button" className="back" onClick={() => setMenu(false)}>‹ カメラに戻る</button>
        <h1 className="screen-title">メニュー</h1>
        <p className="muted small" style={{ margin: 0 }}>{device.name} さんとして参加中</p>
        <button type="button" className="secondary" onClick={() => { setMenu(false); libraryRef.current?.click(); }}>撮った写真から選ぶ</button>
        <button type="button" className="secondary" onClick={() => { setMenu(false); fileRef.current?.click(); }}>iPhone のカメラで撮る</button>
        <button type="button" className="secondary" onClick={() => { setMenu(false); setGuide("help"); }}>使い方</button>
        <button type="button" className="secondary" onClick={() => navigate("/review")}>承認・管理（ログイン）</button>
        <QueueStatus queue={queue} online={online} />
        {hiddenInputs}
      </main>
    );
  }

  // ---- カメラ（アプリのホーム） ----
  return (
    <main className="cam">
      <div className="cam-top">
        <span className="cam-name">{device.name}</span>
        <button type="button" className="cam-pill" onClick={() => setMenu(true)} aria-label="メニュー">メニュー</button>
      </div>
      <div className="cam-frame">
        <video ref={cam.videoRef} className={`cam-media${cam.facing === "user" ? " mirrored" : ""}`} playsInline muted autoPlay style={{ visibility: cam.state === "live" ? "visible" : "hidden" }} />
        {cam.state === "starting" && <p className="cam-msg">カメラを準備しています…</p>}
        {cam.state === "unavailable" && (
          <p className="cam-msg">
            この画面ではカメラを直接使えませんでした。
            <br />
            下のボタンで iPhone のカメラが開きます。
          </p>
        )}
        {(flash || error || !online || (queue && queue.pending > 0)) && (
          <div className="cam-toast" role="status">
            {error || flash || (!online ? "電波なし: つながったら自動で送ります" : `送信待ち ${queue!.pending} 枚`)}
          </div>
        )}
      </div>
      <div className="cam-controls">
        <button type="button" className="cam-round" onClick={() => libraryRef.current?.click()} aria-label="撮った写真から選ぶ">
          <IconImages />
        </button>
        <button type="button" className={`cam-shutter${busy ? " is-busy" : ""}`} onClick={shoot} disabled={busy} aria-label="撮影する" />
        <button type="button" className="cam-round" onClick={cam.flip} disabled={cam.state !== "live"} aria-label="カメラを切り替える">
          <IconFlip />
        </button>
      </div>
      {hiddenInputs}
    </main>
  );
}

/** はじめて開いたとき（と「使い方」）の説明 */
function Guide({ rules, first, onClose }: { rules: Rules | null; first: boolean; onClose: () => void }) {
  const text = ruleText(rules);
  return (
    <main className="page stack">
      {!first && <button type="button" className="back" onClick={onClose}>‹ カメラに戻る</button>}
      <h1 className="screen-title">使い方</h1>
      <ol className="guide">
        <li>
          <strong>丸いボタンで撮る</strong>
          <span>アプリを開くとすぐカメラです。前に撮った写真は左下のボタンから。</span>
        </li>
        <li>
          <strong>「ストーリーに投稿」を押す</strong>
          <span>{text.post}。電波がなくても、つながったら自動で送ります。</span>
        </li>
        <li>
          <strong>迷ったら「ストックに保存」</strong>
          <span>{text.keep}。ボツにされた写真が勝手に出ることはありません。</span>
        </li>
      </ol>
      <p className="muted small" style={{ margin: 0 }}>写った人が嫌がる写真や、個人情報が写った写真は送らないでください。</p>
      {first && (
        <p className="muted small" style={{ margin: 0 }}>
          このあと「カメラへのアクセス」を聞かれたら「許可」を押してください。
        </p>
      )}
      <button type="button" onClick={onClose}>{first ? "はじめる" : "カメラに戻る"}</button>
    </main>
  );
}

function QueueStatus({ queue, online }: { queue: QueueState | null; online: boolean }) {
  if (!queue) return null;
  const lines: string[] = [];
  if (!online) lines.push("電波がありません。写真は端末に保存し、つながったら自動で送ります");
  if (queue.pending > 0) lines.push(`未送信 ${queue.pending} 枚${queue.uploading ? "（送信中）" : ""}`);
  else if (queue.lastResult) {
    lines.push(
      queue.lastResult.duplicate
        ? "この写真は送信済みです"
        : queue.lastResult.status === "pending"
          ? "送信済み。承認されると投稿されます"
          : "送信済み",
    );
  }
  if (queue.rejected > 0) lines.push(`送れなかった写真が ${queue.rejected} 枚あります`);
  if (lines.length === 0) return null;
  return (
    <div className="card small" data-testid="queue-status">
      {lines.map((l) => <p key={l} style={{ margin: 0 }}>{l}</p>)}
    </div>
  );
}
