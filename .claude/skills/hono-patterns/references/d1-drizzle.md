# D1 と drizzle の書き方

SKILL.md の「7. D1 と drizzle」の詳しい版。DB に書き込む処理、batch、raw SQL、マイグレーションを書くときに読む。

## 目次

1. drizzle の取り出し方
2. batch で 1 つのトランザクションにする
3. 条件付き書き込みと 409
4. INSERT … SELECT で「条件を満たすときだけ足す」
5. raw SQL（prepare と bind）
6. batch の列名の取り違え
7. 制約違反を 409 にする
8. カーソルで続きを取る
9. テーブルを変えるとき

## 1. drizzle の取り出し方

ハンドラの中で `drizzle(c.env.DB)` を作る。モジュールの一番上で作って持ち回らない（env はリクエストごとに渡される）。
ロジックのファイルには `DrizzleD1Database`（drizzle）か `D1Database`（raw SQL）を引数で渡す。

```ts
import { drizzle } from "drizzle-orm/d1";
const db = drizzle(c.env.DB);
```

## 2. batch で 1 つのトランザクションにする

D1 には対話的なトランザクションがない。複数の文を不可分にしたいときは `db.batch([...])` に並べる。
batch は順に流れ、途中で失敗すると全部取り消される。結果は文の数だけ配列で返る。

既存の例:

- `auth/session.ts` の `startSession`: 期限切れの掃除・古いセッションの削除・新しいセッションの追加を 1 回で。途中で失敗しても「古いのだけ消えた」状態にならない。
- `points/routes.ts`: ランキングと本人の合計を同じ時点の台帳から読む（読み取りどうしでも、別々に読むと食い違うことがある）。
- `tasks/admin-routes.ts` の削除: 「台帳に記録がなければ進捗を消す → 同じ条件でタスクを消す → 残っているかを読む」。

## 3. 条件付き書き込みと 409

状態を変える書き込みは、「いまの状態がこれなら変える」を WHERE に入れた 1 文にする。
先に SELECT してから UPDATE すると、そのあいだに別のリクエスト（もう 1 人の運営、別のタブ）が入る。

例外: 今の値と合わせた検証が必要なとき（タスクの部分更新で、送った値と DB の値を合わせて「成長タスクは定員なし」を見る）は、先に読んでよい。そのかわり読んだ `updatedAt` を UPDATE の WHERE に入れ、0 行なら同じ batch の読み取りで、行がなければ 404、残っていれば 409（`edit_conflict`）にする（`tasks/task-edit.ts` の `editTask`・`writeTaskEdit`）。新しい `updatedAt` は必ず前の値より進める（同じミリ秒なら 1 ミリ秒後）。

0 行だったら成功にせず、**同じ batch の中で**理由を読む。書き込みの直後の状態が読めるので、判定がずれない。

```ts
// apps/api/src/tasks/participation.ts の transition を簡単にしたもの
const results = await db.batch([
  db
    .prepare(
      `UPDATE progress SET status = ?1, updated_at = ?2
       WHERE task_id = ?3 AND user_id = ?4 AND status IN (?5)
       RETURNING *`,
    )
    .bind("submitted", now, taskId, userId, "in_progress"),
  // 0 行だったときの理由を調べる読み取り
  db.prepare("SELECT 1 FROM tasks WHERE id = ?1").bind(taskId),
  db
    .prepare(
      "SELECT status FROM progress WHERE task_id = ?1 AND user_id = ?2 AND status != 'released'",
    )
    .bind(taskId, userId),
]);
// 1 文目に行があれば成功。なければ: タスクがない → 404、参加していない → 409 not_participating、
// 状態が違う → 409 invalid_transition（いまの status を付ける）
```

drizzle で書くときも同じ。`.returning({ id: ... })` の長さで変わったかを見る（承認の非承認 `reject` を参照）。

理由の見分け方の決まり:

- 対象がない → 404 `not_found`
- 自分の分など、権限の問題 → 403（`own_progress`）
- 状態が合わない・先を越された → 409（`invalid_state` など。いまの `status` を付けると画面が案内を出せる）

## 4. INSERT … SELECT で「条件を満たすときだけ足す」

「定員に空きがあるときだけ参加」「承認待ちで、有効な付与がないときだけ台帳に足す」のように、
足すかどうかの条件がほかの行に依存するときは、`INSERT … SELECT … WHERE` にして条件を文の中に入れる。
D1 は書き込みを 1 つずつ流すので、最後の 1 枠に 2 人が同時に来ても入るのは 1 人だけになる。

- raw SQL の例: `tasks/participation.ts` の `join`（募集中・定員・締め切り・未参加を 1 文で確かめる）
- drizzle の例: `tasks/admin-approval-routes.ts` の `approveStatements`・`reverseStatements`
  - `db.insert(table).select(db.select({...}).from(...).where(...))`
  - select の列は**表の定義と同じ並び**にする（drizzle の決まり）。定数は ``sql`${value}`.as("列名")`` で入れる
  - 2 文目（状態の更新）は「この batch で足した行があるとき」だけ動くよう、今回発行した行 ID の `exists` を条件にする。前からある行で更新されないようにするため
- 順番に意味がある。承認では「台帳に足す → 足せたら状態を変える」の順にする。逆にすると、状態を先に変えたせいで「承認待ちのときだけ」の条件に合わず、台帳に 1 行も入らない。

## 5. raw SQL（prepare と bind）

drizzle で書きにくい SQL（相関サブクエリの多い INSERT … SELECT、行値の比較など）は raw SQL でよい。

- 値は必ず `.bind(...)` で渡す。番号付きの `?1` を使うと、同じ値を何度も使える（`join` を参照）。
- IN の中身が可変のときは、プレースホルダーを数だけ作って bind する（`transition` の `fromList`）。値を文字列でつながない。
- 結果の列名は DB のまま（`task_id`）。型を付けて camelCase に直す関数を 1 か所に置く（`toMyProgress`）。
- drizzle の `` sql`...${value}` `` も値はバインドされる。`sql.raw()` は定数の一覧（`schema.ts` の `sqlStringList`）のように、利用者の入力が入らないものにだけ使う。

## 6. batch の列名の取り違え

D1 の batch に入れた drizzle の select は、結果を列名をキーにしたオブジェクトで受け取る。
join して `progress.id` と `users.id` のような同じ名前の列を並べると、片方の値で上書きされる。

```ts
// apps/api/src/tasks/admin-approval-routes.ts の参加者の一覧から
progressId: sql<string>`${progress.id}`.as("progress_id"),
status: sql<"in_progress" | "submitted" | "completed">`${progress.status}`.as("progress_status"),
user: { id: sql<string>`${users.id}`.as("user_id"), githubUsername: users.githubUsername },
```

batch に入れない select でも、あとで batch に入れても崩れないよう別名を付けておく（`tasks/member-tasks.ts`）。
テストで「別の行の値が混ざっていないか」を確かめる。

## 7. 制約違反を 409 にする

同時に押された 2 つ目が、一意制約や外部キーに止められることがある。batch ごと取り消されているので何も変わっていない。
500 にせず 409 で返す。見分ける関数はすでにあるので、それを使う。

```ts
import { isUniqueError } from "./admin-approval-routes";   // "UNIQUE constraint failed"
import { isForeignKeyError } from "./admin-routes";         // "FOREIGN KEY constraint failed"

try {
  await db.batch([...]);
} catch (error) {
  if (isUniqueError(error)) return c.json({ ok: false, error: "already_granted" }, 409);
  console.error("承認に失敗しました", error);
  return c.json({ ok: false, error: "internal_server_error" }, 500);
}
```

どちらも drizzle が包んだ `cause` を深さ 5 までたどる。別のファイルで使うなら、3 つ目を書かずに共通の場所へ移す。

DB の CHECK と一意制約は「最後の砦」。API の検証をすり抜けたときに壊れた行を入れないためのもので、
利用者向けのエラーは、その前に API で項目ごとに 400 を返す（`tasks/task-edit.ts` の編集で `growthLimitIssues` を先に見ているのが例）。

## 8. カーソルで続きを取る

一覧の続きは「何件目から（OFFSET）」ではなく、最後の行の `created_at` と `id` で区切る。
途中で行が増えたり消えたりしても、重複や抜けが出ない。

- 既存の部品: `points/queries.ts` の `encodeCursor`・`decodeCursor`・`toPage`、`packages/shared` の `pointCursorSchema`・`pointPageQuerySchema`・`POINT_PAGE_SIZE`
- 1 件多く読んで、続きがあるかを決める（`toPage`）
- 比較は行値で書く: ``sql`(${t.createdAt}, ${t.id}) < (${c.createdAt}, ${c.id})` ``。`a < ? OR (a = ? AND b < ?)` の形だと索引を途中から使えない
- 並びと同じ列の索引を作る（`point_entries_created_at_id_idx`）

## 9. テーブルを変えるとき

1. `apps/api/src/db/schema.ts` を直す。値の一覧（状態など）は `packages/shared` の定数（`TASK_STATUSES` など）から作り、CHECK にも同じ定数を使う
2. `pnpm db:generate` で `apps/api/drizzle/` に SQL と `meta/` を作る
3. `pnpm db:migrate:local` で手元の DB に流す
4. SQL と `meta/` を両方コミットする
5. 適用済みのマイグレーションは書き換えない。直すときは新しいマイグレーションを足す
6. SQLite では CHECK が参照している列をそのまま落とせない。表を作り直して入れ替える（`0004_point_entries.sql` が例）
7. 行が入った状態から流すテストが要るときは、`apps/api/test/migration-0004.test.ts` のように `MIGRATION_DB` を使う
