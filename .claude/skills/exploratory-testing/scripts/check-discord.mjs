// 手元の開発サーバーが Discord に投稿する設定になっていないかを調べる。値は表示しない。
//
// 使い方: node check-discord.mjs <開発サーバーを起動したチェックアウトの apps/web>
//   終了コード 0: Webhook の URL は入っていない（判定依頼・承認を試してよい）
//   終了コード 1: 入っている、または判断できない（.dev.vars が無い・読めない場合を含む。試す前に利用者に確認する）
//
// 迷ったら「入っている」とみなす。本物のチャンネルに投稿してしまうほうが困るため。
// .dev.vars のほか、環境別のファイル（.dev.vars.◯◯）、.env の類、wrangler.jsonc も見る。
// `KEY = 値`、`export KEY=値`、引用符つきの値も「入っている」と数える。
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) {
  console.error("使い方: node check-discord.mjs <apps/web のパス>");
  process.exit(1);
}

/** 値が入っているとみなす行の数を返す。読めない行・あいまいな行も数える */
function suspiciousLines(text) {
  let count = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#") || line.startsWith("//")) continue;
    if (!/discord/i.test(line)) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) {
      // KEY=値 の形として読めないのに discord を含む行。判断できないので数える
      count++;
      continue;
    }
    // 引用符と、値のあとのコメントを取り除いて、空かどうかを見る
    const value = m[2]
      .replace(/(^|\s)#.*$/, "")
      .trim()
      .replace(/^(["'`])(.*)\1$/, "$2")
      .trim();
    if (value !== "") count++;
  }
  return count;
}

let names;
try {
  names = readdirSync(dir);
} catch {
  console.log(
    `判断できません: ${dir} を読めません。Discord に投稿する設定があるものとして扱ってください。`,
  );
  process.exit(1);
}
if (!names.includes("wrangler.jsonc")) {
  console.log(
    `判断できません: ${dir} に wrangler.jsonc がありません。apps/web のパスを渡してください。`,
  );
  process.exit(1);
}

const targets = names.filter(
  (n) => (/^\.dev\.vars(\..+)?$/.test(n) || /^\.env(\..+)?$/.test(n)) && !n.endsWith(".example"),
);
if (targets.length === 0) {
  // pnpm bootstrap を済ませたチェックアウトには必ず .dev.vars がある。無いのは、たいてい別のフォルダを渡している
  console.log(
    `判断できません: ${dir} に .dev.vars がありません。開発サーバーを起動したチェックアウトの apps/web を渡してください。`,
  );
  process.exit(1);
}
let found = false;
for (const name of [...targets, "wrangler.jsonc"]) {
  let count;
  try {
    count = suspiciousLines(readFileSync(join(dir, name), "utf8"));
  } catch {
    console.log(`${name}: 読めません（入っているものとして扱う）`);
    found = true;
    continue;
  }
  if (count > 0) {
    console.log(`${name}: Discord の設定らしい行が ${count} 行あります`);
    found = true;
  }
}

if (found) {
  console.log(
    "→ 判定依頼・承認を試す前に、利用者に確認してください（本物のチャンネルに投稿されます）。",
  );
  process.exit(1);
}
console.log(
  `Discord の Webhook の URL は入っていません（見たファイル: ${[...targets, "wrangler.jsonc"].join("、")}）。`,
);
