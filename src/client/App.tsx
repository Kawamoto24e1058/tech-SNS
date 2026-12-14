import { useEffect, useState } from "react";

export function App() {
  const [status, setStatus] = useState("確認中…");

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json() as Promise<{ ok: boolean }>)
      .then((d) => setStatus(d.ok ? "API 接続 OK" : "API 異常"))
      .catch(() => setStatus("API に接続できません"));
  }, []);

  return (
    <main style={{ fontFamily: "system-ui", padding: 24 }}>
      <h1>テック部 ストーリーズ</h1>
      <p>{status}</p>
    </main>
  );
}
