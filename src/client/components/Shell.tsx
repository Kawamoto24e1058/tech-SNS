import type { ReactNode } from "react";
import type { User } from "../lib/api";
import { navigate, useLocation } from "../lib/router";
import { IconCamera, IconGear, IconInbox, IconUser } from "./Icons";

/** ログインした人（承認者・管理者）の画面の枠。上にタイトル、下にタブバー */
export function Shell({ user, title, sub, right, children }: { user: User; title: string; sub?: string; right?: ReactNode; children: ReactNode }) {
  const { path } = useLocation();
  const items = [
    { to: "/review", label: "写真", icon: <IconInbox /> },
    { to: "/camera", label: "撮影", icon: <span className="icon-wrap"><IconCamera /></span>, cls: "nav-camera" },
    ...(user.role === "admin" ? [{ to: "/admin", label: "管理", icon: <IconGear /> }] : []),
    { to: "/account", label: "アカウント", icon: <IconUser /> },
  ];
  return (
    <>
      <main className="page has-nav stack">
        <header className="app-header">
          <div>
            <h1>{title}</h1>
            {sub && <div className="sub">{sub}</div>}
          </div>
          {right}
        </header>
        {children}
      </main>
      <nav className="bottom-nav" aria-label="画面の切り替え">
        {items.map((it) => (
          <button
            key={it.to}
            type="button"
            className={`${it.cls ?? ""}${path === it.to ? " is-active" : ""}`}
            aria-current={path === it.to ? "page" : undefined}
            onClick={() => navigate(it.to)}
          >
            {it.icon}
            {it.label}
          </button>
        ))}
      </nav>
    </>
  );
}
