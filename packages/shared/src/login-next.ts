// ログインのあとに戻る先（/login?next=…、/api/auth/login?next=…）の検証。
// 画面（RequireUser・LoginPage）と API（ログインの開始・コールバック）の両方でこの関数を通す。
// 外の URL や javascript: を受けると、ログインを入り口にしたオープンリダイレクトになるので、
// 同じサイトの中のページを指す相対パスだけを、URL として解析し直した形で返す。

/**
 * このパッケージの tsconfig の lib は ES2022 だけで、URL の型がない（lib は変えない決まり）。
 * 実行するのはブラウザ・Workers・Node のどれかで、どれにも URL があるので、ここで使う部分だけ型を書く。
 * モジュールの中の declare なので、ほかのファイルの URL の型には影響しない
 */
declare const URL: new (
  input: string,
  base: string,
) => { origin: string; pathname: string; search: string; hash: string };

/** 解析の基準にする、実在しない origin（.invalid は使われないことが決まっているドメイン） */
const BASE = "https://example.invalid";

/** 戻り先の長さの上限（文字数） */
export const LOGIN_NEXT_MAX = 512;

/** 戻り先に含めてはいけない文字。制御文字（C0・DEL・C1）、空白（全角なども含む）、バックスラッシュ */
// oxlint-disable-next-line no-control-regex -- 制御文字を断るのが目的
const FORBIDDEN = /[\u0000-\u001f\u007f-\u009f\s\\]/u;

/** 戻り先にしないパス。API と、ログインページ自身（戻ってもまたログインページになるだけ） */
function isExcludedPath(pathname: string): boolean {
  return (
    pathname.startsWith("//") ||
    pathname === "/api" ||
    pathname.startsWith("/api/") ||
    pathname === "/login" ||
    pathname.startsWith("/login/")
  );
}

/**
 * ログインのあとに戻る先として使ってよい値なら、URL として解析し直した「パス + クエリ + #」を返す。使えなければ null。
 * 呼び出し側は null のとき "/"（ホーム）へ移す。決まり:
 *   1. 文字列で 512 文字以内、"/" で始まり、制御文字・空白・"\" を含まない（解析し直して返す値も 512 文字以内）
 *   2. 実在しない origin を基準に URL として解析し、origin が基準のまま（外のサイトを指していない）
 *   3. 解析したパスが "//" で始まらない、/api/ でない、/login でない。
 *      %2F（/）や %5C（\）で書いた "//" も、どこかでデコードされたときに外を指さないよう、デコードしたパスでも確かめる
 */
export function safeNextPath(next: unknown): string | null {
  if (typeof next !== "string") return null;
  if (next.length > LOGIN_NEXT_MAX || !next.startsWith("/") || FORBIDDEN.test(next)) return null;

  let url: InstanceType<typeof URL>;
  try {
    url = new URL(next, BASE);
  } catch {
    return null;
  }
  if (url.origin !== BASE) return null;

  let decoded: string;
  try {
    decoded = decodeURIComponent(url.pathname);
  } catch {
    // %E3 だけのような壊れたエンコード
    return null;
  }
  if (isExcludedPath(url.pathname) || isExcludedPath(decoded) || decoded.includes("\\")) {
    return null;
  }
  // 解析し直すと日本語などがエンコードされて長くなるので、返す値でも長さを確かめる
  // （返した値をもう一度この関数に通しても、同じ値が返るようにするため）
  const normalized = url.pathname + url.search + url.hash;
  return normalized.length > LOGIN_NEXT_MAX ? null : normalized;
}

/**
 * ログインページの URL。戻り先が使える値で、ホーム以外なら ?next= を付ける（ホームならログインのあと既定で戻るので付けない）
 */
export function loginPagePath(next: unknown): string {
  const safe = safeNextPath(next);
  return safe && safe !== "/" ? `/login?next=${encodeURIComponent(safe)}` : "/login";
}

/** ログインを始める API の URL。戻り先が使える値で、ホーム以外なら ?next= を付ける */
export function loginStartPath(next: unknown): string {
  const safe = safeNextPath(next);
  return safe && safe !== "/"
    ? `/api/auth/login?next=${encodeURIComponent(safe)}`
    : "/api/auth/login";
}
