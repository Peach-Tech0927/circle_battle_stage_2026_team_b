// 探索的テスト用に、ローカルの D1 へ入れる「ログイン済みのユーザー」の SQL を作る。
// 本物のログインと同じく、Cookie には生の値、sessions.id にはその SHA-256（16 進）を入れる
// （apps/api/src/auth/session.ts、apps/api/test/helpers.ts の login() と同じ形）。
//
// 使い方: node make-login.mjs <ユーザー名> <admin|member> <GitHub の数値 ID（ほかと重ならない値）>
//   1 行目に「-- Cookie: session=…」、2 行目に INSERT 文を出す。
//   出力をファイルに保存し、apps/web で
//   pnpm exec wrangler d1 execute peachtech-app-db --local --file <そのファイル>
//   を実行する。--remote は付けない。
import { createHash, randomBytes, randomUUID } from "node:crypto";

const [name, role, githubIdArg] = process.argv.slice(2);
if (!name || !["admin", "member"].includes(role ?? "") || !/^\d+$/.test(githubIdArg ?? "")) {
  console.error("使い方: node make-login.mjs <ユーザー名> <admin|member> <GitHub の数値 ID>");
  process.exit(1);
}
if (!/^[A-Za-z0-9-]+$/.test(name)) {
  console.error("ユーザー名は英数字とハイフンだけにしてください（SQL にそのまま入れるため）");
  process.exit(1);
}

const token = randomBytes(32).toString("base64url");
const sessionId = createHash("sha256").update(token).digest("hex");
const userId = randomUUID();
const now = new Date().toISOString();
// セッションの期限は UNIX 秒。テストの途中で切れないよう 1 日先にする
const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60 * 24;
const isAdmin = role === "admin" ? 1 : 0;

console.log(`-- Cookie: session=${token}  (user id: ${userId})`);
console.log(
  `INSERT INTO users (id, github_id, github_username, name, avatar_url, is_admin, created_at, updated_at) ` +
    `VALUES ('${userId}', ${Number(githubIdArg)}, '${name}', NULL, NULL, ${isAdmin}, '${now}', '${now}'); ` +
    `INSERT INTO sessions (id, user_id, expires_at, created_at) ` +
    `VALUES ('${sessionId}', '${userId}', ${expiresAt}, '${now}');`,
);
