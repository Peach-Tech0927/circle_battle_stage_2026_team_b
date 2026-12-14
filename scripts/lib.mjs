// セットアップ用スクリプトの共通部品。
// mac / Windows / Linux で同じように動かすため、シェルに頼らず Node だけで書いている。
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const rootDir = join(dirname(fileURLToPath(import.meta.url)), "..");
export const webDir = join(rootDir, "apps", "web");

const rootPackage = JSON.parse(readFileSync(join(rootDir, "package.json"), "utf8"));

/** package.json の engines.node（">=22.22.0" の形）から最低バージョンを取り出す */
const requiredNode = rootPackage.engines.node.replace(/^>=/, "");

export function step(message) {
  console.log(`\n▶ ${message}`);
}

export function fail(message) {
  console.error(`\n✖ ${message}\n`);
  process.exit(1);
}

function describeError(error) {
  return error.code ? `${error.code}: ${error.message}` : error.message;
}

function isOlder(current, required) {
  const a = current.split(".").map(Number);
  const b = required.split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  }
  return false;
}

/** Node が古ければ、直し方を表示して止める */
export function checkNode() {
  const current = process.versions.node;
  if (isOlder(current, requiredNode)) {
    fail(
      [
        `Node.js のバージョンが古いです（いま: ${current} / 必要: ${requiredNode} 以上）。`,
        "",
        "直し方:",
        "  1. https://nodejs.org/ja から LTS 版をインストールする",
        "  2. ターミナルを開き直して `node -v` でバージョンを確かめる",
        "  3. もう一度 `pnpm bootstrap` を実行する",
        "",
        "nvm や Volta を使っている場合は、このフォルダで Node 24 に切り替えてください。",
      ].join("\n"),
    );
  }
}

/**
 * pnpm の呼び出し方を決める。
 * `pnpm bootstrap` のように pnpm 経由で起動された場合は、同じ pnpm を使い回す。
 */
function pnpmCommand() {
  const execPath = process.env.npm_execpath;
  if (execPath && /pnpm/i.test(execPath)) {
    return /\.[cm]?js$/.test(execPath)
      ? { command: process.execPath, prefix: [execPath], shell: false }
      : { command: execPath, prefix: [], shell: false };
  }
  // Windows では pnpm.cmd を動かすためにシェル経由にする
  return { command: "pnpm", prefix: [], shell: process.platform === "win32" };
}

/** pnpm が入っているかを確かめる */
export function checkPnpm() {
  const { command, prefix, shell } = pnpmCommand();
  const result = spawnSync(command, [...prefix, "--version"], { shell, encoding: "utf8" });
  if (result.status !== 0) {
    fail(
      [
        "pnpm を実行できませんでした。",
        ...(result.error ? [`（原因: ${describeError(result.error)}）`] : []),
        "",
        "直し方:",
        "  1. `npm install -g pnpm` を実行する",
        "  2. ターミナルを開き直して `pnpm -v` で確かめる",
        "  3. もう一度 `pnpm bootstrap` を実行する",
      ].join("\n"),
    );
  }
}

/** pnpm を実行する。失敗したら、何をしていたかを表示して止める */
export function pnpm(args, { cwd = rootDir, env = {}, what } = {}) {
  const { command, prefix, shell } = pnpmCommand();
  const result = spawnSync(command, [...prefix, ...args], {
    cwd,
    shell,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (result.error) {
    // コマンド自体を起動できなかった場合（実行ファイルが見つからない、など）
    fail(
      `${what ?? `pnpm ${args.join(" ")}`} を開始できませんでした。\n原因: ${describeError(result.error)}`,
    );
  }
  // Ctrl + C で止めた場合は失敗ではないので、何も言わずに終わる
  if (result.signal === "SIGINT" || result.status === 130) {
    process.exit(0);
  }
  if (result.status !== 0) {
    fail(`${what ?? `pnpm ${args.join(" ")}`} に失敗しました。上のエラーを確認してください。`);
  }
}

/** ローカルの D1 に、まだ当たっていないマイグレーションを適用する */
export function migrateLocal() {
  pnpm(["exec", "wrangler", "d1", "migrations", "apply", "DB", "--local"], {
    cwd: webDir,
    // 「適用しますか？」の確認を出さずに進める
    env: { CI: "true" },
    what: "ローカル DB へのマイグレーション",
  });
}

export function isInstalled() {
  return existsSync(join(rootDir, "node_modules")) && existsSync(join(webDir, "node_modules"));
}
