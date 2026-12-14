import type { User } from "../lib/api";

export function Review({ user, onLogout }: { user: User; onLogout: () => void }) {
  return (
    <main className="page stack">
      <h1>承認</h1>
      <p>
        {user.name} さん（{user.role === "admin" ? "管理者" : "承認者"}）でログイン中です。
      </p>
      <p className="muted">承認画面は準備中です。</p>
      <button type="button" className="secondary" onClick={onLogout}>ログアウト</button>
    </main>
  );
}
