import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { api, ApiError, type User } from "../lib/api";
import { navigate } from "../lib/router";
import { Posts } from "./AdminPosts";
import { composeStory } from "../lib/image";

type Tab = "posts" | "invites" | "devices" | "members" | "settings";
const TABS: { id: Tab; label: string }[] = [
  { id: "posts", label: "投稿" },
  { id: "invites", label: "招待" },
  { id: "devices", label: "撮影者" },
  { id: "members", label: "メンバー" },
  { id: "settings", label: "設定" },
];

const formatDate = (ms: number) =>
  new Date(ms).toLocaleString("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

const messageOf = (e: unknown) => (e instanceof ApiError ? e.message : "エラーが発生しました");

/** 読み込み・エラー表示の共通処理 */
function useLoader<T>(fn: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const reload = useCallback(async () => {
    setError("");
    try {
      setData(await fn());
    } catch (e) {
      setError(messageOf(e));
    }
  }, [fn]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, setError, reload };
}

export function Admin({ user }: { user: User }) {
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(location.search).get("tab") as Tab) || "posts");
  const select = (t: Tab) => {
    setTab(t);
    history.replaceState(null, "", `/admin?tab=${t}`); // 再ログイン後に同じタブへ戻れるように
  };

  return (
    <main className="page stack">
      <div className="row spread">
        <h1 style={{ margin: 0 }}>管理</h1>
        <button type="button" className="link" onClick={() => navigate("/review")}>承認画面へ</button>
      </div>
      <div className="tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={tab === t.id ? "tab is-active" : "tab"}
            onClick={() => select(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>
      {tab === "posts" && (
        <>
          <Posts />
          <Library />
        </>
      )}
      {tab === "invites" && <Invites />}
      {tab === "devices" && <Devices />}
      {tab === "members" && <Members me={user} />}
      {tab === "settings" && <Settings />}
    </main>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="stack" style={{ gap: 12 }}>
      <h2 style={{ margin: "8px 0 0", fontSize: 18 }}>{title}</h2>
      {children}
    </section>
  );
}

// ---------------- 招待 ----------------

type ClubLinkData = { id: string; code: string; joinUrl: string; createdAt: number; joined: number };

/** 招待なしで参加できる設定のときの案内 */
function OpenJoinNotice() {
  const fetchSettings = useCallback(() => api<{ settings: { openJoin: boolean } }>("/admin/settings").then((r) => r.settings), []);
  const { data } = useLoader(fetchSettings);
  if (!data?.openJoin) return null;
  return (
    <p className="notice" style={{ margin: 0 }}>
      今は<strong>招待なしで参加できる</strong>設定です。アプリの URL（{location.origin}）を教えるだけで参加できるので、参加リンクは必要ありません。設定は「設定」タブで変えられます。
    </p>
  );
}

/** 部の参加リンク。部の LINE などに貼っておけば、新しい人はリンクを開くだけで参加できる */
function ClubLink() {
  const fetchLink = useCallback(() => api<{ link: ClubLinkData | null }>("/admin/club-link"), []);
  const { data, error, setError, reload } = useLoader(fetchLink);
  const link = data?.link;
  const [qr, setQr] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!link) return setQr("");
    QRCode.toDataURL(link.joinUrl, { width: 480, margin: 2, errorCorrectionLevel: "M" }).then(setQr);
  }, [link]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  }

  const create = () => {
    if (link && !confirm("参加リンクを作り直しますか？\n今のリンクは使えなくなります（参加済みの端末はそのまま使えます）。")) return;
    run(() => api("/admin/club-link", { method: "POST", body: {} }));
  };
  const stop = () => {
    if (!confirm("参加リンクを止めますか？\n新しい人は参加できなくなります（参加済みの端末はそのまま使えます）。")) return;
    run(() => api("/admin/club-link", { method: "DELETE" }));
  };
  async function share() {
    if (!link) return;
    const text = "テック部ストーリーズの撮影アプリです。リンクを開いて、案内どおりホーム画面に追加してください。";
    try {
      if (navigator.share) {
        await navigator.share({ title: "テック部 ストーリーズ", text, url: link.joinUrl });
        return;
      }
    } catch (e) {
      if (e instanceof DOMException && e.name === "AbortError") return;
    }
    await navigator.clipboard?.writeText(`${text}\n${link.joinUrl}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <Section title="部の参加リンク">
      <p className="small muted" style={{ margin: 0 }}>
        部の LINE グループや Discord に貼っておくリンクです。新しく入った人は、開いてホーム画面に追加し、名前を入れるだけで撮影できます。期限・人数の制限はありません。
      </p>
      {data === null ? null : link ? (
        <div className="card stack" style={{ alignItems: "center" }}>
          {qr && <img src={qr} alt="部の参加リンクの QR コード" style={{ width: 200, height: 200 }} />}
          <p className="small" style={{ margin: 0, wordBreak: "break-all", textAlign: "center" }}>{link.joinUrl}</p>
          <p className="small muted" style={{ margin: 0 }}>このリンクで参加中: {link.joined} 台</p>
          <button type="button" onClick={share} disabled={busy} style={{ alignSelf: "stretch" }}>
            {copied ? "コピーしました" : "リンクを送る（LINE など）"}
          </button>
          <div className="row" style={{ justifyContent: "center" }}>
            <button type="button" className="link" onClick={create} disabled={busy}>作り直す（漏れたとき）</button>
            <button type="button" className="link danger" onClick={stop} disabled={busy}>止める</button>
          </div>
        </div>
      ) : (
        <button type="button" onClick={create} disabled={busy}>{busy ? "作成中…" : "参加リンクを作る"}</button>
      )}
      <p className="small muted" style={{ margin: 0 }}>
        リンクを使っている間は、知らない人の写真がそのまま投稿されないよう「承認してから投稿」の設定がオンのままになります。
      </p>
      {error && <p className="error" role="alert">{error}</p>}
    </Section>
  );
}

type Invite = { id: string; expiresAt: number; maxUses: number | null; useCount: number; revokedAt: number | null };
type Issued = { code: string; joinUrl: string; qr: string; expiresAt: number };

function Invites() {
  const fetchInvites = useCallback(() => api<{ invites: Invite[] }>("/admin/invites").then((r) => r.invites), []);
  const { data: invites, error, setError, reload } = useLoader(fetchInvites);
  const [days, setDays] = useState(7);
  const [maxUses, setMaxUses] = useState("");
  const [issued, setIssued] = useState<Issued | null>(null);
  const [busy, setBusy] = useState(false);

  async function issue(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const res = await api<{ code: string; joinUrl: string; invite: { expiresAt: number } }>("/admin/invites", {
        body: { expiresInDays: days, ...(maxUses ? { maxUses: Number(maxUses) } : {}) },
      });
      const qr = await QRCode.toDataURL(res.joinUrl, { width: 480, margin: 2, errorCorrectionLevel: "M" });
      setIssued({ code: res.code, joinUrl: res.joinUrl, qr, expiresAt: res.invite.expiresAt });
      await reload();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    if (!confirm("この招待コードを無効にしますか？（参加済みの端末はそのまま使えます）")) return;
    try {
      await api(`/admin/invites/${id}`, { method: "DELETE" });
      await reload();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  const now = Date.now();
  const active = (invites ?? []).filter(
    (i) => !i.revokedAt && i.expiresAt > now && (i.maxUses === null || i.useCount < i.maxUses),
  );

  return (
    <>
      <OpenJoinNotice />
      <ClubLink />
      <Section title="一時的な招待（期限付き・部外の人に頼むときなど）">
        <form onSubmit={issue} className="stack">
          <div className="row">
            <label className="grow">
              有効期限
              <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                <option value={1}>1 日</option>
                <option value={7}>7 日</option>
                <option value={30}>30 日</option>
              </select>
            </label>
            <label className="grow">
              参加できる人数
              <input
                inputMode="numeric"
                placeholder="制限なし"
                value={maxUses}
                onChange={(e) => setMaxUses(e.target.value.replace(/\D/g, "").slice(0, 3))}
              />
            </label>
          </div>
          <button type="submit" disabled={busy}>{busy ? "発行中…" : "招待 QR を発行"}</button>
        </form>
        {issued && (
          <div className="card stack" style={{ alignItems: "center" }}>
            <img src={issued.qr} alt="招待 QR コード" style={{ width: 240, height: 240 }} />
            <p className="code">{issued.code.slice(0, 5)}-{issued.code.slice(5)}</p>
            <p className="small muted" style={{ margin: 0, textAlign: "center" }}>
              参加する人の iPhone の<strong>標準カメラ</strong>で読み取り、出てきたリンクを開いてもらいます。
              あとは画面の案内（ホーム画面に追加 → 名前を入力）どおりで参加できます。
              <br />
              {formatDate(issued.expiresAt)} まで有効。このコードはこの画面でしか表示されません。
            </p>
            <button type="button" className="secondary" onClick={() => navigator.clipboard?.writeText(issued.joinUrl)}>
              招待リンクをコピー
            </button>
          </div>
        )}
      </Section>
      {error && <p className="error" role="alert">{error}</p>}
      <Section title={`有効な招待（${active.length}）`}>
        {active.length === 0 && <p className="muted small">有効な招待はありません</p>}
        {active.map((i) => (
          <div key={i.id} className="list-row">
            <div>
              <div>{formatDate(i.expiresAt)} まで</div>
              <div className="small muted">参加 {i.useCount}{i.maxUses ? ` / ${i.maxUses}` : ""} 人</div>
            </div>
            <button type="button" className="link danger" onClick={() => revoke(i.id)}>無効にする</button>
          </div>
        ))}
      </Section>
    </>
  );
}

// ---------------- 撮影者の端末 ----------------

type Device = { id: string; name: string; createdAt: number; lastSeenAt: number | null; revokedAt: number | null; trusted: boolean };

function Devices() {
  const fetchDevices = useCallback(() => api<{ devices: Device[] }>("/admin/devices").then((r) => r.devices), []);
  const { data, error, setError, reload } = useLoader(fetchDevices);

  async function revoke(d: Device) {
    if (!confirm(`${d.name} さんの端末を無効にしますか？\nこの端末からは送れなくなります。`)) return;
    try {
      await api(`/admin/devices/${d.id}`, { method: "DELETE" });
      await reload();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  async function setTrusted(d: Device, trusted: boolean) {
    if (trusted && !confirm(`${d.name} さんを「信頼」にしますか？\nこの人が「ストーリーに投稿」を押すと、承認なしですぐ投稿されます。`)) return;
    try {
      await api(`/admin/devices/${d.id}`, { method: "PATCH", body: { trusted } });
      await reload();
    } catch (e) {
      setError(messageOf(e));
    }
  }

  const active = (data ?? []).filter((d) => !d.revokedAt);
  return (
    <Section title={`参加中の撮影者（${active.length}）`}>
      <p className="small muted" style={{ margin: 0 }}>
        「信頼」にした人の写真は、承認なしですぐストーリーに出ます。顔を知っている部員だけにしてください。それ以外の人の写真は承認待ちになります。
      </p>
      {error && <p className="error" role="alert">{error}</p>}
      {data && active.length === 0 && <p className="muted small">まだ誰も参加していません</p>}
      {active.map((d) => (
        <div key={d.id} className="list-row">
          <div>
            <div>
              {d.name}
              {d.trusted && <span className="badge">信頼</span>}
            </div>
            <div className="small muted">
              参加 {formatDate(d.createdAt)}・最終利用 {d.lastSeenAt ? formatDate(d.lastSeenAt) : "-"}
            </div>
          </div>
          <div className="row" style={{ gap: 12 }}>
            <button type="button" className="link" onClick={() => setTrusted(d, !d.trusted)}>
              {d.trusted ? "信頼を外す" : "信頼する"}
            </button>
            <button type="button" className="link danger" onClick={() => revoke(d)}>無効にする</button>
          </div>
        </div>
      ))}
    </Section>
  );
}

// ---------------- 自動投稿用の写真 ----------------

type LibraryPhoto = { id: string; uploadedAt: number; post: { status: string; scheduledAt: number; publishedAt: number | null } | null };

/** 告知画像などを登録しておき、日時指定、または自動投稿の時刻に出す */
function Library() {
  const fetchLibrary = useCallback(() => api<{ photos: LibraryPhoto[] }>("/admin/library").then((r) => r.photos), []);
  const { data, error, setError, reload } = useLoader(fetchLibrary);
  const fileRef = useRef<HTMLInputElement>(null);
  const [when, setWhen] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState("");

  async function upload(e: FormEvent) {
    e.preventDefault();
    const files = [...(fileRef.current?.files ?? [])];
    if (files.length === 0) return setError("写真を選んでください");
    const scheduledAt = when ? new Date(when).getTime() : null;
    if (scheduledAt !== null && files.length > 1) return setError("日時を指定するときは 1 枚ずつ登録してください");
    setBusy(true);
    setError("");
    setDone("");
    try {
      for (const f of files) {
        const img = await composeStory(f);
        const form = new FormData();
        form.append("image", img.blob, "image.jpg");
        form.append("thumb", img.thumb, "thumb.jpg");
        if (scheduledAt !== null) form.append("scheduledAt", String(scheduledAt));
        await api("/admin/library", { body: form });
      }
      setDone(scheduledAt ? `${formatDate(scheduledAt)} に投稿する予定で登録しました` : `${files.length} 枚を自動投稿の候補に登録しました`);
      if (fileRef.current) fileRef.current.value = "";
      setWhen("");
      await reload();
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(p: LibraryPhoto) {
    if (!confirm("この写真の登録を取り消しますか？")) return;
    try {
      await api(`/admin/library/${p.id}`, { method: "DELETE" });
      await reload();
    } catch (err) {
      setError(messageOf(err));
    }
  }

  const label = (p: LibraryPhoto) =>
    !p.post
      ? "自動投稿の候補"
      : p.post.status === "published"
        ? `投稿済み ${p.post.publishedAt ? formatDate(p.post.publishedAt) : ""}`
        : `${formatDate(p.post.scheduledAt)} に投稿予定`;

  return (
    <Section title="自動投稿する写真を登録">
      <p className="small muted" style={{ margin: 0 }}>
        告知画像などを登録できます。日時を入れるとその日時に、空のままなら「設定」の自動投稿の時刻に、部員の「ためておく」写真と一緒に候補になります。
      </p>
      <form onSubmit={upload} className="stack">
        <input ref={fileRef} type="file" accept="image/*" multiple />
        <label>
          投稿日時（空なら自動投稿の候補）
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} />
        </label>
        <button type="submit" disabled={busy}>{busy ? "登録中…" : "登録する"}</button>
      </form>
      {done && <p className="notice" role="status">{done}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      {(data ?? []).map((p) => (
        <div key={p.id} className="list-row">
          <div className="row" style={{ gap: 12 }}>
            <img src={`/api/review/photos/${p.id}/image?size=thumb`} alt="" width={45} height={80} style={{ borderRadius: 6, objectFit: "cover" }} />
            <span className="small">{label(p)}</span>
          </div>
          {p.post?.status !== "published" && (
            <button type="button" className="link danger" onClick={() => remove(p)}>取り消す</button>
          )}
        </div>
      ))}
    </Section>
  );
}

// ---------------- メンバー（承認者・管理者） ----------------

type Member = User & { createdAt: number; disabledAt: number | null };

function Members({ me }: { me: User }) {
  const fetchMembers = useCallback(() => api<{ users: Member[] }>("/admin/users").then((r) => r.users), []);
  const { data, error, setError, reload } = useLoader(fetchMembers);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [role, setRole] = useState<"approver" | "admin">("approver");
  const [notice, setNotice] = useState("");

  const run = async (fn: () => Promise<unknown>, done: string) => {
    setError("");
    try {
      await fn();
      setNotice(done);
      setTimeout(() => setNotice(""), 3000);
      await reload();
      return true;
    } catch (e) {
      setError(messageOf(e));
      return false;
    }
  };

  async function add(e: FormEvent) {
    e.preventDefault();
    if (await run(() => api("/admin/users", { body: { email, name, role } }), `${name} さんを追加しました`)) {
      setEmail("");
      setName("");
      setRole("approver");
    }
  }

  const active = (data ?? []).filter((u) => !u.disabledAt);
  return (
    <>
      <Section title={`メンバー（${active.length}）`}>
        {active.map((u) => (
          <div key={u.id} className="list-row">
            <div>
              <div>
                {u.name}
                {u.id === me.id && <span className="small muted">（あなた）</span>}
              </div>
              <div className="small muted">{u.email}</div>
            </div>
            <div className="stack" style={{ gap: 4, alignItems: "flex-end" }}>
              <select
                aria-label={`${u.name} さんの権限`}
                value={u.role}
                disabled={u.id === me.id}
                onChange={(e) =>
                  run(() => api(`/admin/users/${u.id}`, { method: "PATCH", body: { role: e.target.value } }), "権限を変更しました")
                }
              >
                <option value="approver">承認者</option>
                <option value="admin">管理者</option>
              </select>
              {u.id !== me.id && (
                <div className="row" style={{ gap: 12 }}>
                  <button
                    type="button"
                    className="link small"
                    onClick={() =>
                      confirm(`${u.name} さんのログインをすべて切りますか？（端末を失くしたときなど）`) &&
                      run(() => api(`/admin/users/${u.id}/revoke-sessions`, { method: "POST" }), "ログアウトさせました")
                    }
                  >
                    ログアウトさせる
                  </button>
                  <button
                    type="button"
                    className="link small danger"
                    onClick={() =>
                      confirm(`${u.name} さんを削除しますか？`) &&
                      run(() => api(`/admin/users/${u.id}`, { method: "DELETE" }), "削除しました")
                    }
                  >
                    削除
                  </button>
                </div>
              )}
            </div>
          </div>
        ))}
      </Section>
      {notice && <p className="notice" role="status">{notice}</p>}
      {error && <p className="error" role="alert">{error}</p>}
      <Section title="メンバーを追加">
        <form onSubmit={add} className="stack">
          <label>
            名前
            <input required maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label>
            メールアドレス
            <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label>
            権限
            <select value={role} onChange={(e) => setRole(e.target.value as "approver" | "admin")}>
              <option value="approver">承認者（写真の承認・却下だけ）</option>
              <option value="admin">管理者（招待・メンバー・設定も変更できる）</option>
            </select>
          </label>
          <button type="submit">追加</button>
          <p className="small muted" style={{ margin: 0 }}>
            追加した人には、ログイン画面の「はじめての方・パスワードを忘れた方」から、自分でパスワードを決めてもらってください（確認コードがメールで届きます）。
          </p>
        </form>
      </Section>
    </>
  );
}

// ---------------- 設定 ----------------

type SettingsData = {
  approvalRequired: boolean;
  openJoin: boolean;
  autopickEnabled: boolean;
  autopickTimes: string[];
  autopickDays: number[];
  freshnessDays: number;
  lateThresholdMinutes: number;
};
const DAY_LABELS = ["日", "月", "火", "水", "木", "金", "土"];

function Settings() {
  const fetchSettings = useCallback(() => api<{ settings: SettingsData }>("/admin/settings").then((r) => r.settings), []);
  const { data, error, setError } = useLoader(fetchSettings);
  const [form, setForm] = useState<SettingsData | null>(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (data) setForm(data);
  }, [data]);
  if (!form) return error ? <p className="error">{error}</p> : <p className="muted">読み込み中…</p>;

  const set = <K extends keyof SettingsData>(k: K, v: SettingsData[K]) => {
    setForm({ ...form, [k]: v });
    setSaved(false);
  };

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    if (data?.openJoin && !form.openJoin) {
      if (!confirm("オフにすると、新しく撮影者になる人には参加リンク（「招待」タブ）が必要になります。よろしいですか？")) return;
    }
    if (data?.approvalRequired && !form.approvalRequired) {
      if (!confirm("承認なしにすると、撮影した写真が確認なしで公式アカウントに出ます。よろしいですか？")) return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await api<{ settings: SettingsData }>("/admin/settings", { method: "PUT", body: form });
      setForm(res.settings);
      setSaved(true);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="stack">
      <Section title="投稿前の確認">
        <Toggle
          checked={form.approvalRequired}
          onChange={(v) => set("approvalRequired", v)}
          label="承認してから投稿する"
          help="オンにすると、承認者が確認した写真だけが投稿されます。誤投稿を防ぐため、オンをおすすめします。"
        />
      </Section>

      <Section title="撮影者の参加">
        <Toggle
          checked={form.openJoin}
          onChange={(v) => set("openJoin", v)}
          label="招待なしで参加できる"
          help="オンにすると、アプリを開いて名前を入れるだけで撮影者になれます。部外に広まった気配があればオフにして、「招待」タブの参加リンクで参加してもらいます。オンの間は「承認してから投稿する」を外せません。"
        />
      </Section>

      <Section title="自動投稿">
        <Toggle
          checked={form.autopickEnabled}
          onChange={(v) => set("autopickEnabled", v)}
          label="たまった写真から自動で投稿する"
          help="決めた時刻に、承認済みの写真から 1 枚を選んでストーリーズに出します。"
        />
        <fieldset className="stack" disabled={!form.autopickEnabled} style={{ border: 0, padding: 0, margin: 0, gap: 12 }}>
          <div className="stack" style={{ gap: 6 }}>
            <span style={{ fontWeight: 600 }}>投稿する時刻（日本時間）</span>
            {form.autopickTimes.map((t, i) => (
              <div key={i} className="row" style={{ alignItems: "center" }}>
                <input
                  type="time"
                  aria-label={`投稿時刻 ${i + 1}`}
                  value={t}
                  onChange={(e) => set("autopickTimes", form.autopickTimes.map((x, j) => (j === i ? e.target.value : x)))}
                />
                <button
                  type="button"
                  className="link danger"
                  onClick={() => set("autopickTimes", form.autopickTimes.filter((_, j) => j !== i))}
                >
                  削除
                </button>
              </div>
            ))}
            {form.autopickTimes.length < 6 && (
              <button type="button" className="link" style={{ alignSelf: "flex-start" }} onClick={() => set("autopickTimes", [...form.autopickTimes, "12:00"])}>
                ＋ 時刻を追加
              </button>
            )}
          </div>
          <div className="stack" style={{ gap: 6 }}>
            <span style={{ fontWeight: 600 }}>投稿する曜日</span>
            <div className="row" style={{ gap: 6 }}>
              {DAY_LABELS.map((label, d) => {
                const on = form.autopickDays.includes(d);
                return (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={on}
                    className={on ? "day is-on" : "day"}
                    onClick={() => set("autopickDays", on ? form.autopickDays.filter((x) => x !== d) : [...form.autopickDays, d])}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
          </div>
          <label>
            何日前までの写真を使うか
            <select value={form.freshnessDays} onChange={(e) => set("freshnessDays", Number(e.target.value))}>
              {[3, 7, 14, 30, 90].map((d) => <option key={d} value={d}>{d} 日以内</option>)}
            </select>
            <span className="small muted" style={{ fontWeight: 400 }}>古い写真がストーリーズに出ないようにします。</span>
          </label>
        </fieldset>
      </Section>

      {error && <p className="error" role="alert">{error}</p>}
      {saved && <p className="notice" role="status">保存しました</p>}
      <button type="submit" disabled={busy}>{busy ? "保存中…" : "保存"}</button>

      <Section title="通知">
        <p className="small muted" style={{ margin: 0 }}>
          承認待ち・投稿の失敗・毎朝の動作確認を Discord に送ります。届くか確かめるときに使ってください。
        </p>
        <NotifyTest />
      </Section>
    </form>
  );
}

function NotifyTest() {
  const [result, setResult] = useState("");
  async function send() {
    setResult("送信中…");
    try {
      const r = await api<{ configured: boolean }>("/admin/notify-test", { method: "POST" });
      setResult(r.configured ? "送りました。Discord を確認してください" : "通知先が未設定です（開発環境ではログに出ます）");
    } catch (e) {
      setResult(messageOf(e));
    }
  }
  return (
    <>
      <button type="button" className="secondary" onClick={send}>テスト通知を送る</button>
      {result && <p className="small" role="status">{result}</p>}
    </>
  );
}

function Toggle({ checked, onChange, label, help }: { checked: boolean; onChange: (v: boolean) => void; label: string; help: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span>
        <span style={{ display: "block" }}>{label}</span>
        <span className="small muted" style={{ fontWeight: 400 }}>{help}</span>
      </span>
    </label>
  );
}
