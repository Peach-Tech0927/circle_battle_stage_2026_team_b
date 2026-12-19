// 探索的テスト用に、ローカルの D1 へ入れる「ログイン済みのユーザー」の SQL を作る。
// 本物のログインと同じく、Cookie には生の値、sessions.id にはその SHA-256（16 進）を入れる
// （apps/api/src/auth/session.ts、apps/api/test/helpers.ts の login() と同じ形）。
//
// 使い方: node make-login.mjs <ユーザー名> <admin|member> <GitHub の数値 ID（ほかと重ならない値）>
//   1 行目に「-- Cookie: session=…」、続けて SQL を出す。
//   出力をファイルに保存し、開発サーバーを起動したチェックアウトの apps/web で
//   pnpm exec wrangler d1 execute momopo-db --local --file <そのファイル>
//   を実行する。--remote は付けない。
//
// 同じ引数で何度実行してもよい。ユーザーがすでにいれば作らず、新しいセッションだけを足す
// （期限が切れたとき、ログアウトを押してしまったときの作り直し用）。
// すでにいるユーザーの権限（is_admin）は変えない。権限を変えるときは UPDATE する。
// 同じ GitHub の ID を別のユーザー名が使っていると、セッションは 1 行も入らない
// （よその人のセッションを作らないため）。wrangler の出力で、変わった行があるかを確かめること。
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
const githubId = Number(githubIdArg);
const now = new Date().toISOString();
// セッションの期限は UNIX 秒。本物のログインと同じく 14 日先にする（apps/api/src/auth/session.ts の SESSION_IDLE_SECONDS）。
// 作ってから 1 日たつまでは、使っても延長されない（延長の Set-Cookie が出ない）
const expiresAt = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 14;
const isAdmin = role === "admin" ? 1 : 0;

console.log(`-- Cookie: session=${token}`);
// すでに同じ github_id の行があれば、何もしない（UNIQUE(github_id) で失敗させない）
console.log(
  `INSERT OR IGNORE INTO users (id, github_id, github_username, name, avatar_url, is_admin, created_at, updated_at) ` +
    `VALUES ('${randomUUID()}', ${githubId}, '${name}', NULL, NULL, ${isAdmin}, '${now}', '${now}');`,
);
// ユーザーの ID は DB から引く（前からいるユーザーの ID は、上で作った値とは違うため）
console.log(
  `INSERT INTO sessions (id, user_id, expires_at, created_at) ` +
    `SELECT '${sessionId}', id, ${expiresAt}, '${now}' FROM users ` +
    `WHERE github_id = ${githubId} AND github_username = '${name}';`,
);
