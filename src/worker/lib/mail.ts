/**
 * ワンタイムコードのメール送信（Resend）。
 * RESEND_API_KEY が未設定の開発環境では、送らずにログへ出す。
 */
export async function sendOtpMail(env: Env, to: string, code: string): Promise<void> {
  const subject = `ログインコード: ${code}`;
  const text = [
    `ログインコードは ${code} です。`,
    "10 分以内に入力してください。",
    "",
    "心当たりがない場合は、このメールを無視してください。",
  ].join("\n");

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
    // 宛先やコードはログに残さない
    throw new Error(`mail send failed: ${res.status}`);
  }
}
