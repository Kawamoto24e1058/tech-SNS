import { LogLevel, WorkerMailer } from "worker-mailer";

/**
 * ワンタイムコードのメール送信。優先順:
 * 1. SMTP（SMTP_USER / SMTP_PASS。既定は Gmail のアプリパスワード）… 無料・誰にでも届く
 * 2. Resend（RESEND_API_KEY）… 独自ドメインを取ったらこちらに切り替える想定
 * 3. どちらも未設定なら送らずにログへ出す（開発用）
 */
export async function sendOtpMail(env: Env, to: string, code: string): Promise<void> {
  const subject = `確認コード: ${code}`;
  const text = [
    `パスワード設定用の確認コードは ${code} です。`,
    "10 分以内に、画面に入力してパスワードを決めてください。",
    "",
    "心当たりがない場合は、このメールを無視してください。",
  ].join("\n");

  // 管理画面から貼り付けたときの前後の空白や、アプリパスワードの区切りスペースを取り除く
  const smtpUser = (env.SMTP_USER ?? "").trim();
  const smtpPass = (env.SMTP_PASS ?? "").replace(/\s+/g, "");
  if (smtpUser && smtpPass) {
    // SMTP_HOST は "host" か "host:port"。465 番は最初から TLS、それ以外は STARTTLS
    const [host, portStr] = (env.SMTP_HOST || "smtp.gmail.com").split(":");
    const port = Number(portStr || 465);
    await WorkerMailer.send(
      {
        host,
        port,
        secure: port === 465,
        credentials: { username: smtpUser, password: smtpPass },
        authType: ["plain", "login"],
        logLevel: LogLevel.NONE, // 認証情報や宛先をログに出さない
        socketTimeoutMs: 15_000,
        responseTimeoutMs: 15_000,
      },
      {
        // Gmail は送信元をログインしたアカウントに書き換えるので、アドレスは SMTP_USER に合わせる
        from: { name: senderName(env.MAIL_FROM), email: smtpUser },
        to: { email: to },
        subject,
        text,
      },
    ).catch((e: unknown) => {
      // 原因（SMTP サーバーの応答）だけ残す。宛先・コード・パスワードは出さない
      const reason = (e instanceof Error ? e.message : String(e)).replace(/[^\s@]+@[^\s@]+/g, "<addr>").slice(0, 300);
      console.error(`[mail:smtp] send failed: ${reason}`);
      throw new Error("mail send failed: smtp");
    });
    return;
  }

  if (!env.RESEND_API_KEY) {
    console.log(`[mail:dev] to=${to} code=${code}`);
    return;
  }

  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ from: env.MAIL_FROM, to: [to], subject, text }),
  });
  if (!res.ok) {
    throw new Error(`mail send failed: ${res.status}`);
  }
}

/** "テック部 <a@b>" → "テック部"。名前だけの指定もそのまま使う */
function senderName(mailFrom: string | undefined): string {
  const v = (mailFrom ?? "").trim();
  const name = v.includes("<") ? v.slice(0, v.indexOf("<")).trim().replace(/^"|"$/g, "") : v;
  return name || "写真投稿アプリ";
}
