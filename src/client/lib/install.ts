// ホーム画面への追加（PWA のインストール）。
// Android の Chrome などは「追加」ボタン 1 つで追加できる（beforeinstallprompt）。
// iPhone の Safari にはこの仕組みがないため、共有メニューからの手順を案内する。

type InstallPromptEvent = Event & { prompt: () => Promise<void>; userChoice: Promise<{ outcome: "accepted" | "dismissed" }> };

let deferred: InstallPromptEvent | null = null;
let installed = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

/** 起動直後に 1 回呼ぶ（イベントは起動直後に来るため、画面より先に受け取っておく） */
export function initInstall() {
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e as InstallPromptEvent;
    notify();
  });
  window.addEventListener("appinstalled", () => {
    deferred = null;
    installed = true;
    notify();
  });
  // 電波がない場所でもアプリを開けるようにする（開発中は使わない）
  if ("serviceWorker" in navigator && import.meta.env.PROD) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

export const canPromptInstall = () => deferred !== null;
export const justInstalled = () => installed;

export function subscribeInstall(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** 「ホーム画面に追加」の確認を出す。追加されたら true */
export async function promptInstall(): Promise<boolean> {
  if (!deferred) return false;
  const e = deferred;
  deferred = null;
  await e.prompt();
  const { outcome } = await e.userChoice;
  notify();
  return outcome === "accepted";
}
