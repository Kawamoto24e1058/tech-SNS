// ローカル開発用: migrations/*.sql を、開発サーバーが作ったローカル D1（SQLite）に適用する。
// cf CLI の `d1 migrations apply --local` は DB の ID が必須のため、その代わりに使う。
// 適用記録は wrangler / cf と同じ d1_migrations テーブルに残す。
// 使い方: 一度 `npm run dev` で起動して DB ファイルを作ってから `npm run db:migrate:local`
import { DatabaseSync } from "node:sqlite";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const stateDir = ".cloudflare/state/v3/d1/miniflare-D1DatabaseObject";
if (!existsSync(stateDir)) {
  console.error("ローカル D1 がまだありません。先に `npm run dev` を一度起動してください。");
  process.exit(1);
}
const dbFiles = readdirSync(stateDir).filter((f) => f.endsWith(".sqlite") && f !== "metadata.sqlite");
const migrations = readdirSync("migrations").filter((f) => f.endsWith(".sql")).sort();

for (const file of dbFiles) {
  const db = new DatabaseSync(join(stateDir, file));
  db.exec(`CREATE TABLE IF NOT EXISTS d1_migrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE,
    applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  )`);
  const applied = new Set(db.prepare("SELECT name FROM d1_migrations").all().map((r) => r.name));
  for (const name of migrations) {
    if (applied.has(name)) continue;
    db.exec("BEGIN");
    try {
      db.exec(readFileSync(join("migrations", name), "utf8"));
      db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(name);
      db.exec("COMMIT");
      console.log(`applied ${name} -> ${file}`);
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  db.close();
}
console.log("done");
