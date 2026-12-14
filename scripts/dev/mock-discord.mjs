// 偽の Discord Webhook。届いた本文を 1 行ずつファイルに追記する。使い方: node scripts/dev/mock-discord.mjs /tmp/discord.jsonl
import http from "node:http";
import { appendFileSync } from "node:fs";
http.createServer((req, res) => {
  let b = ""; req.on("data", (c) => (b += c)); req.on("end", () => {
    appendFileSync(process.argv[2], b + "\n"); res.writeHead(204); res.end();
  });
}).listen(8788);
