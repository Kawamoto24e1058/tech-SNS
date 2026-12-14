/**
 * Discord への通知（Webhook）。
 * DISCORD_WEBHOOK_URL が未設定の開発環境では、送らずにログへ出す。
 * メンションは DISCORD_ADMIN_MENTION（例: "<@123...>" や "<@&456...>"）に限り、
 * 本文中の @everyone などで意図しない人に通知が飛ばないよう allowed_mentions で絞る。
 */
export async function notifyDiscord(env: Env, content: string, opts: { mention?: boolean } = {}) {
  const mention = opts.mention ? (env.DISCORD_ADMIN_MENTION ?? "").trim() : "";
  const text = (mention ? `${mention} ` : "") + content;

  if (!env.DISCORD_WEBHOOK_URL) {
    console.log(`[discord:dev] ${text}`);
    return;
  }

  const users = [...mention.matchAll(/<@!?(\d+)>/g)].map((m) => m[1]);
  const roles = [...mention.matchAll(/<@&(\d+)>/g)].map((m) => m[1]);
  const res = await fetch(env.DISCORD_WEBHOOK_URL, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      content: text.slice(0, 2000),
      allowed_mentions: { parse: [], users, roles },
    }),
  });
  if (!res.ok) throw new Error(`discord webhook failed: ${res.status}`);
}
