// URL から来た ID（/tasks/:taskId、/users/:userId など）の形を確かめる。
// hono の hc は param をエンコードせずにパスへ埋め込むので、「..%2F」のような値を渡すと別の API を呼べてしまう。
// encodeURIComponent しても「..」は残るため、エンコードではなく形で弾く。

/**
 * ユーザーとタスクの ID に使ってよい文字。API は crypto.randomUUID() で発行するが、
 * 手元の D1 に入れたテスト用のデータ（test-member-1 など）も開けるよう、UUID に限らず安全な文字だけにする。
 * 「.」「/」「%」・空白・改行を含まないので、パスを差し替えたりクエリを足したりできない
 */
const ID_PATTERN = /^[0-9A-Za-z_-]{1,64}$/;

/**
 * URL から来た値が、ユーザー・タスクの ID の形か。
 * 形が違えば、その ID のユーザー・タスクはありえないので、API を呼ばずに「見つかりません」を出す
 */
export function isId(value: string): boolean {
  return ID_PATTERN.test(value);
}
