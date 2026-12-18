// URL から来た ID（/tasks/:taskId、/users/:userId など）の形を確かめる。
// hono の hc は param をエンコードせずにパスへ埋め込むので、「..%2F」のような値を渡すと別の API を呼べてしまう。
// encodeURIComponent しても「..」は残るため、エンコードではなく形で弾く。

/** ユーザーとタスクの ID の形。どちらも API が crypto.randomUUID() で発行する UUID */
const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * URL から来た値が、ユーザー・タスクの ID の形か。
 * 形が違えば、その ID のユーザー・タスクはありえないので、API を呼ばずに「見つかりません」を出す
 */
export function isId(value: string): boolean {
  return ID_PATTERN.test(value);
}
