import { del, get, set } from "idb-keyval";

// 端末の鍵は IndexedDB に置く（将来 Service Worker からの再送でも読めるように）
const KEY = "device-token";

export const getDeviceToken = () => get<string>(KEY);
export const setDeviceToken = (token: string) => set(KEY, token);
export const clearDeviceToken = () => del(KEY);

/** ホーム画面から起動しているか */
export function isStandalone(): boolean {
  return (
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

/** iPhone / iPad の Safari か（iPadOS はデスクトップ扱いの UA になるため タッチ判定も併用） */
export function isIOS(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) || (ua.includes("Macintosh") && navigator.maxTouchPoints > 1);
}
