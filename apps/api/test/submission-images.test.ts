import type { MemberTaskDetail, MyProgress, Submission, Task } from "@app/shared";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { describe, expect, test, vi } from "vitest";
import { progress, submissionImages, submissions } from "../src/db/schema";
import { app } from "../src/index";
import { editWithImages, submitWithImages } from "../src/tasks/submission-images";
import { insertGrant, type LoggedIn, loginAsAdmin, loginAsMember, send, sendJson } from "./helpers";

// サイトで提出するタスクの画像の添付（#75 の PR 2）。multipart での判定の依頼と修正、種類・枚数・大きさの検証、
// 読み出しの認可とヘッダー、辞退・非承認・無効化・タスクの削除での削除（失敗した操作では消えないこと）、
// batch が 0 行のときと例外のときの R2 の後始末を確かめる。
// 応答のあとの R2 の削除（waitUntil）は、テスト用の executionCtx で受け取り、終わるまで待つ。

const db = drizzle(env.DB);
const bucket = env.SUBMISSION_IMAGES;

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff, 0xe0];
const WEBP = [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50];
const GIF = [0x47, 0x49, 0x46, 0x38, 0x39, 0x61];

/** 先頭が signature で、全体が size バイトの中身 */
function bytes(signature: number[], size = 64) {
  const data = new Uint8Array(size);
  data.set(signature);
  return data;
}

const png = (name = "photo.png", size = 64) =>
  new File([bytes(PNG, size)], name, { type: "image/png" });

/** waitUntil に渡された promise を貯める、テスト用の executionCtx */
function fakeExecutionContext() {
  const pending: Promise<unknown>[] = [];
  const ctx = {
    waitUntil: (promise: Promise<unknown>) => {
      pending.push(promise);
    },
    passThroughOnException: () => {},
    props: {},
  };
  return { ctx, settle: () => Promise.all(pending) };
}

/** API にリクエストを送り、応答のあとの処理（R2 の削除）が終わるまで待つ */
async function call(path: string, init: RequestInit) {
  const { ctx, settle } = fakeExecutionContext();
  const res = await app.request(path, init, env, ctx);
  await settle();
  return res;
}

/** フォームを作る。images は同じ名前で複数、keepImageIds も同じ名前で複数入れる */
function form(fields: {
  body?: string;
  images?: File[];
  keepImageIds?: string[];
  revision?: number | string;
  extra?: Record<string, string>;
}) {
  const data = new FormData();
  if (fields.body !== undefined) data.append("body", fields.body);
  for (const file of fields.images ?? []) data.append("images", file);
  for (const id of fields.keepImageIds ?? []) data.append("keepImageIds", id);
  if (fields.revision !== undefined) data.append("revision", String(fields.revision));
  for (const [key, value] of Object.entries(fields.extra ?? {})) data.append(key, value);
  return data;
}

const submitForm = (taskId: string, cookie: string, data: FormData) =>
  call(`/api/tasks/${taskId}/participation/submission`, {
    method: "POST",
    headers: { Cookie: cookie },
    body: data,
  });
const editForm = (taskId: string, cookie: string, data: FormData) =>
  call(`/api/tasks/${taskId}/participation/submission`, {
    method: "PUT",
    headers: { Cookie: cookie },
    body: data,
  });
const post = (path: string, cookie: string) =>
  call(path, { method: "POST", headers: { Cookie: cookie } });
const remove = (path: string, cookie: string) =>
  call(path, { method: "DELETE", headers: { Cookie: cookie } });
const readImage = (imageId: string, cookie?: string) =>
  send("GET", `/api/submission-images/${imageId}`, cookie);

const growthInput = {
  title: "作品の写真を撮る",
  description: "作ったものの写真を撮って提出する",
  rewardPoints: 20,
  status: "open",
  capacity: null,
  closesAt: null,
  type: "growth",
};

async function createTask(submissionMethod: "site" | "discord" = "site") {
  const { cookie } = await loginAsAdmin();
  const res = await sendJson(
    "POST",
    "/api/admin/tasks",
    { ...growthInput, submissionMethod },
    cookie,
  );
  expect(res.status).toBe(201);
  return (await res.json()) as Task;
}

/** サイトで提出するタスクに参加した状態 */
async function joined(submissionMethod: "site" | "discord" = "site") {
  const task = await createTask(submissionMethod);
  const member = await loginAsMember();
  const res = await sendJson("POST", `/api/tasks/${task.id}/participation`, {}, member.cookie);
  expect(res.status).toBe(201);
  return { task, member, progressId: ((await res.json()) as MyProgress).id };
}

/** 画像つきで判定を依頼した状態 */
async function submittedWithImages(images: File[] = [png("1.png"), png("2.png")]) {
  const state = await joined();
  const res = await submitForm(
    state.task.id,
    state.member.cookie,
    form({ body: "見てください", images }),
  );
  expect(res.status).toBe(200);
  return { ...state, detail: await detailOf(state.task.id, state.member) };
}

async function detailOf(taskId: string, member: LoggedIn) {
  return (await (
    await send("GET", `/api/tasks/${taskId}`, member.cookie)
  ).json()) as MemberTaskDetail;
}

const imageRows = (progressId: string) =>
  db
    .select()
    .from(submissionImages)
    .where(eq(submissionImages.progressId, progressId))
    .orderBy(submissionImages.position);

/** R2 にあるその進捗のオブジェクトのキー */
async function objectKeys(progressId: string) {
  const listed = await bucket.list({ prefix: `submissions/${progressId}/` });
  return listed.objects.map((object) => object.key).sort();
}

const keysOf = (progressId: string, ids: string[]) =>
  ids.map((id) => `submissions/${progressId}/${id}`).sort();

describe("画像の種類の見分け（先頭のバイト）", () => {
  test.each([
    ["PNG", PNG, "image/png"],
    ["JPEG", JPEG, "image/jpeg"],
    ["WebP", WEBP, "image/webp"],
  ])(
    "%s は、申告された種類や拡張子が違っても、中身の種類で保存する",
    async (_, signature, expected) => {
      const { task, member, progressId } = await joined();
      // 申告は GIF・拡張子は .txt でも、中身で見分ける
      const file = new File([bytes(signature)], "note.txt", { type: "image/gif" });
      const res = await submitForm(task.id, member.cookie, form({ body: "内容", images: [file] }));
      expect(res.status).toBe(200);
      const [row] = await imageRows(progressId);
      expect(row?.contentType).toBe(expected);
      const object = await bucket.head(`submissions/${progressId}/${row?.id}`);
      expect(object?.httpMetadata?.contentType).toBe(expected);
    },
  );

  test("中身が GIF なら、.png・image/png と申告していても 400。R2 にも D1 にも何も残らず、状態も変わらない", async () => {
    const { task, member, progressId } = await joined();
    const fake = new File([bytes(GIF)], "photo.png", { type: "image/png" });
    const res = await submitForm(
      task.id,
      member.cookie,
      form({ body: "内容", images: [png("ok.png"), fake] }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: { path: unknown[] }[] };
    expect(body.error).toBe("invalid_input");
    expect(body.issues.map((issue) => issue.path)).toEqual([["images", 1]]);
    expect(await imageRows(progressId)).toEqual([]);
    expect(await objectKeys(progressId)).toEqual([]);
    const [row] = await db.select().from(progress).where(eq(progress.id, progressId));
    expect(row?.status).toBe("in_progress");
  });
});

describe("枚数と大きさの境界", () => {
  test("3 枚は通り、並びの順に保存する", async () => {
    const { detail, progressId } = await submittedWithImages([
      png("a.png"),
      png("b.png"),
      png("c.png"),
    ]);
    const rows = await imageRows(progressId);
    expect(rows.map((row) => row.position)).toEqual([0, 1, 2]);
    expect(detail.submission?.images.map((image) => image.id)).toEqual(rows.map((row) => row.id));
    expect(detail.submission?.images[0]).toEqual({
      id: rows[0]?.id,
      contentType: "image/png",
      byteSize: 64,
    });
  });

  test("4 枚は 400（images）", async () => {
    const { task, member, progressId } = await joined();
    const res = await submitForm(
      task.id,
      member.cookie,
      form({ body: "内容", images: [png(), png(), png(), png()] }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: unknown[] }[] };
    expect(body.issues.map((issue) => issue.path)).toEqual([["images"]]);
    expect(await objectKeys(progressId)).toEqual([]);
  });

  test("ちょうど 5MB は通り、1 バイト超えると 400（images の何枚目か）", async () => {
    const limit = 5 * 1024 * 1024;
    const ok = await joined();
    expect(
      (
        await submitForm(
          ok.task.id,
          ok.member.cookie,
          form({ body: "内容", images: [png("max.png", limit)] }),
        )
      ).status,
    ).toBe(200);
    expect((await imageRows(ok.progressId))[0]?.byteSize).toBe(limit);

    const over = await joined();
    const res = await submitForm(
      over.task.id,
      over.member.cookie,
      form({ body: "内容", images: [png("ok.png"), png("over.png", limit + 1)] }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: unknown[] }[] };
    expect(body.issues.map((issue) => issue.path)).toEqual([["images", 1]]);
    expect(await objectKeys(over.progressId)).toEqual([]);
  });

  test("空のファイルは 400", async () => {
    const { task, member } = await joined();
    const res = await submitForm(
      task.id,
      member.cookie,
      form({ body: "内容", images: [new File([], "empty.png", { type: "image/png" })] }),
    );
    expect(res.status).toBe(400);
  });

  test("本文（multipart）が 16MB を超えたら 413", async () => {
    const { task, member } = await joined();
    const big = new File([new Uint8Array(16 * 1024 * 1024 + 1)], "big.png");
    const res = await submitForm(task.id, member.cookie, form({ body: "内容", images: [big] }));
    expect(res.status).toBe(413);
    expect(await res.json()).toEqual({ ok: false, error: "payload_too_large" });
  });

  test("JSON の本文はいままでどおり 64KB まで", async () => {
    const { task, member } = await joined();
    const res = await sendJson(
      "POST",
      `/api/tasks/${task.id}/participation/submission`,
      { body: "あ".repeat(70 * 1024) },
      member.cookie,
    );
    expect(res.status).toBe(413);
  });

  test("知らない欄・文字列の images・本文の重なりは 400", async () => {
    const { task, member } = await joined();
    for (const data of [
      form({ body: "内容", extra: { note: "x" } }),
      form({ body: "内容", extra: { images: "not-a-file" } }),
      (() => {
        const twice = form({ body: "1" });
        twice.append("body", "2");
        return twice;
      })(),
    ]) {
      const res = await submitForm(task.id, member.cookie, data);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("invalid_input");
    }
  });
});

describe("判定の依頼（POST、multipart）", () => {
  test("画像つきで承認待ちになり、本文と画像を保存する。運営の詳細にも出る", async () => {
    const { task, progressId, detail } = await submittedWithImages();
    expect(detail.myProgress?.status).toBe("submitted");
    expect(detail.submission?.body).toBe("見てください");
    expect(detail.submission?.revision).toBe(1);
    const ids = detail.submission?.images.map((image) => image.id) ?? [];
    expect(ids).toHaveLength(2);
    expect(await objectKeys(progressId)).toEqual(keysOf(progressId, ids));

    const admin = await loginAsAdmin();
    const adminDetail = (await (
      await send("GET", `/api/admin/progress/${progressId}/submission`, admin.cookie)
    ).json()) as { submission: Submission; task: { id: string } };
    expect(adminDetail.task.id).toBe(task.id);
    expect(adminDetail.submission.images.map((image) => image.id)).toEqual(ids);
  });

  test("画像なしの multipart でも提出できる", async () => {
    const { task, member, progressId } = await joined();
    const res = await submitForm(task.id, member.cookie, form({ body: "文だけ" }));
    expect(res.status).toBe(200);
    expect((await detailOf(task.id, member)).submission).toMatchObject({
      body: "文だけ",
      images: [],
    });
    expect(await imageRows(progressId)).toEqual([]);
  });

  test("本文がなければ 400（body）", async () => {
    const { task, member } = await joined();
    const res = await submitForm(task.id, member.cookie, form({ images: [png()] }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: unknown[] }[] };
    expect(body.issues.map((issue) => issue.path)).toEqual([["body"]]);
  });

  test("Discord で提出するタスクに画像を送ると 400（images）", async () => {
    const { task, member } = await joined("discord");
    const res = await submitForm(task.id, member.cookie, form({ images: [png()] }));
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: unknown[] }[] };
    expect(body.issues.map((issue) => issue.path)).toEqual([["images"]]);
  });

  test("参加していなければ 409 not_participating。R2 に何も置かない", async () => {
    const task = await createTask();
    const member = await loginAsMember();
    const res = await submitForm(task.id, member.cookie, form({ body: "内容", images: [png()] }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("not_participating");
  });

  test("承認待ちのときは 409 invalid_transition。画像は増えない", async () => {
    const { task, member, progressId } = await submittedWithImages([png()]);
    const before = await objectKeys(progressId);
    const res = await submitForm(
      task.id,
      member.cookie,
      form({ body: "もう一度", images: [png()] }),
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_transition");
    expect(await objectKeys(progressId)).toEqual(before);
  });

  test("取り下げたあとの出し直しで、残す画像と新しい画像に置き換え、残さなかった画像を R2 から消す。版は進む", async () => {
    const { task, member, progressId, detail } = await submittedWithImages([
      png("1.png"),
      png("2.png"),
    ]);
    const [first, second] = detail.submission?.images.map((image) => image.id) ?? [];
    expect(
      (await remove(`/api/tasks/${task.id}/participation/submission`, member.cookie)).status,
    ).toBe(200);
    // 取り下げても画像は残る
    expect(await objectKeys(progressId)).toEqual(keysOf(progressId, [first!, second!]));

    const res = await submitForm(
      task.id,
      member.cookie,
      form({ body: "出し直し", keepImageIds: [second!], images: [png("3.png")] }),
    );
    expect(res.status).toBe(200);
    const after = await detailOf(task.id, member);
    const ids = after.submission?.images.map((image) => image.id) ?? [];
    expect(after.submission?.revision).toBe(2);
    expect(ids[0]).toBe(second);
    expect(ids).toHaveLength(2);
    expect(ids).not.toContain(first);
    expect(await objectKeys(progressId)).toEqual(keysOf(progressId, ids));
  });

  test("出し直しで、いまの提出物にない画像を残そうとすると 409 edit_conflict。何も置かない", async () => {
    const { task, member, progressId } = await submittedWithImages([png()]);
    await remove(`/api/tasks/${task.id}/participation/submission`, member.cookie);
    const before = await objectKeys(progressId);
    const res = await submitForm(
      task.id,
      member.cookie,
      form({ body: "出し直し", keepImageIds: [crypto.randomUUID()], images: [png()] }),
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("edit_conflict");
    expect(await objectKeys(progressId)).toEqual(before);
  });

  test("JSON の出し直しは、添付してある画像を変えない", async () => {
    const { task, member, detail } = await submittedWithImages([png()]);
    await remove(`/api/tasks/${task.id}/participation/submission`, member.cookie);
    const res = await sendJson(
      "POST",
      `/api/tasks/${task.id}/participation/submission`,
      { body: "文だけ直した" },
      member.cookie,
    );
    expect(res.status).toBe(200);
    const after = await detailOf(task.id, member);
    expect(after.submission?.images).toEqual(detail.submission?.images);
    expect(after.submission?.revision).toBe(2);
  });
});

describe("修正（PUT、multipart）", () => {
  test("残す画像と新しい画像に差し替え、版を進め、残さなかった画像を R2 から消す", async () => {
    const { task, member, progressId, detail } = await submittedWithImages([
      png("1.png"),
      png("2.png"),
    ]);
    const [first, second] = detail.submission?.images.map((image) => image.id) ?? [];
    const res = await editForm(
      task.id,
      member.cookie,
      form({ body: "直した", keepImageIds: [second!], images: [png("3.png")], revision: 1 }),
    );
    expect(res.status).toBe(200);
    const saved = (await res.json()) as Submission;
    expect(saved.body).toBe("直した");
    expect(saved.revision).toBe(2);
    expect(saved.images.map((image) => image.id)[0]).toBe(second);
    expect(saved.images).toHaveLength(2);
    expect(saved.images.map((image) => image.id)).not.toContain(first);
    expect((await imageRows(progressId)).map((row) => row.position)).toEqual([0, 1]);
    expect(await objectKeys(progressId)).toEqual(
      keysOf(
        progressId,
        saved.images.map((image) => image.id),
      ),
    );
  });

  test("全部外すこともできる", async () => {
    const { task, member, progressId } = await submittedWithImages([png()]);
    const res = await editForm(task.id, member.cookie, form({ body: "画像なしに", revision: 1 }));
    expect(res.status).toBe(200);
    expect(((await res.json()) as Submission).images).toEqual([]);
    expect(await objectKeys(progressId)).toEqual([]);
  });

  test("読んだ版と違えば 409 edit_conflict。R2 にも D1 にも何も足さない", async () => {
    const { task, member, progressId, detail } = await submittedWithImages([png()]);
    // 別のタブで直した（版が 2 になった）
    expect(
      (
        await sendJson(
          "PUT",
          `/api/tasks/${task.id}/participation/submission`,
          { body: "別のタブ" },
          member.cookie,
        )
      ).status,
    ).toBe(200);
    const before = await objectKeys(progressId);
    const res = await editForm(
      task.id,
      member.cookie,
      form({ body: "古い画面から", images: [png()], revision: 1 }),
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("edit_conflict");
    expect(await objectKeys(progressId)).toEqual(before);
    const after = await detailOf(task.id, member);
    expect(after.submission?.body).toBe("別のタブ");
    expect(after.submission?.images).toEqual(detail.submission?.images);
  });

  test("版が合っていて、残す画像がいまの提出物にないなら 400（keepImageIds）", async () => {
    const { task, member } = await submittedWithImages([png()]);
    const res = await editForm(
      task.id,
      member.cookie,
      form({ body: "直した", keepImageIds: [crypto.randomUUID()], revision: 1 }),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { issues: { path: unknown[] }[] };
    expect(body.issues.map((issue) => issue.path)).toEqual([["keepImageIds"]]);
  });

  test("残す画像と新しい画像の合計が 4 枚なら 400、同じ ID を 2 回残すのも 400", async () => {
    const { task, member, detail } = await submittedWithImages([png(), png()]);
    const ids = detail.submission?.images.map((image) => image.id) ?? [];
    for (const data of [
      form({ body: "直した", keepImageIds: ids, images: [png(), png()], revision: 1 }),
      form({ body: "直した", keepImageIds: [ids[0]!, ids[0]!], revision: 1 }),
    ]) {
      expect((await editForm(task.id, member.cookie, data)).status).toBe(400);
    }
  });

  test.each([
    ["版がない", {}],
    ["版が数字でない", { revision: "1e3" }],
    ["版が 0", { revision: "0" }],
  ])("%s は 400", async (_, extra) => {
    const { task, member } = await submittedWithImages([png()]);
    const data = form({ body: "直した", ...extra });
    expect((await editForm(task.id, member.cookie, data)).status).toBe(400);
  });

  test("JSON の修正は、添付してある画像を変えずに版を進め、応答に画像を載せる", async () => {
    const { task, member, detail } = await submittedWithImages([png()]);
    const res = await sendJson(
      "PUT",
      `/api/tasks/${task.id}/participation/submission`,
      { body: "文だけ" },
      member.cookie,
    );
    expect(res.status).toBe(200);
    const saved = (await res.json()) as Submission;
    expect(saved.revision).toBe(2);
    expect(saved.images).toEqual(detail.submission?.images);
  });

  test("画像を差し替えると版が進むので、運営が見ていた版での承認は 409 submission_changed", async () => {
    const { task, member, progressId } = await submittedWithImages([png()]);
    const admin = await loginAsAdmin();
    await editForm(
      task.id,
      member.cookie,
      form({ body: "見てください", images: [png()], revision: 1 }),
    );
    const res = await sendJson(
      "POST",
      `/api/admin/progress/${progressId}/approve`,
      { submissionRevision: 1 },
      admin.cookie,
    );
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("submission_changed");
  });

  test("承認待ちでなければ 409 invalid_transition", async () => {
    const { task, member } = await joined();
    const res = await editForm(task.id, member.cookie, form({ body: "直した", revision: 1 }));
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("invalid_transition");
  });
});

describe("GET /api/submission-images/:imageId（読み出し）", () => {
  test("本人は読める。保存した種類と、キャッシュさせない・中身を推測させないヘッダーを付ける", async () => {
    const { member, detail } = await submittedWithImages([
      new File([bytes(JPEG, 100)], "x.png", { type: "image/png" }),
    ]);
    const image = detail.submission!.images[0]!;
    const res = await readImage(image.id, member.cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/jpeg");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.length).toBe(100);
    expect(Array.from(body.subarray(0, 4))).toEqual(JPEG);
  });

  test("未ログインは 401", async () => {
    const { detail } = await submittedWithImages([png()]);
    const res = await readImage(detail.submission!.images[0]!.id);
    expect(res.status).toBe(401);
  });

  test("ほかのメンバーは 404", async () => {
    const { detail } = await submittedWithImages([png()]);
    const other = await loginAsMember();
    expect((await readImage(detail.submission!.images[0]!.id, other.cookie)).status).toBe(404);
  });

  test("運営は承認待ちと完了の提出物を読め、取り下げて参加中に戻ったものは 404", async () => {
    const { task, member, progressId, detail } = await submittedWithImages([png()]);
    const imageId = detail.submission!.images[0]!.id;
    const admin = await loginAsAdmin();
    const ok = await readImage(imageId, admin.cookie);
    expect(ok.status).toBe(200);
    await ok.arrayBuffer();

    await remove(`/api/tasks/${task.id}/participation/submission`, member.cookie);
    expect((await readImage(imageId, admin.cookie)).status).toBe(404);
    // 本人は、取り下げたあとも読める（入力欄で残すかを選ぶため）
    const own = await readImage(imageId, member.cookie);
    expect(own.status).toBe(200);
    await own.arrayBuffer();

    await submitForm(task.id, member.cookie, form({ body: "出し直し", keepImageIds: [imageId] }));
    const approved = await sendJson(
      "POST",
      `/api/admin/progress/${progressId}/approve`,
      { submissionRevision: 2 },
      admin.cookie,
    );
    expect(approved.status).toBe(200);
    const completed = await readImage(imageId, admin.cookie);
    expect(completed.status).toBe(200);
    await completed.arrayBuffer();
  });

  test("外れた進捗の画像は、本人にも運営にも 404（行が残っていても）", async () => {
    const { member, progressId, detail } = await submittedWithImages([png()]);
    const imageId = detail.submission!.images[0]!.id;
    // 行を残したまま外れた状態にする（ふつうは外すときに画像の行も消す）
    await db
      .update(progress)
      .set({ status: "released", releasedReason: "admin" })
      .where(eq(progress.id, progressId));
    const admin = await loginAsAdmin();
    expect((await readImage(imageId, member.cookie)).status).toBe(404);
    expect((await readImage(imageId, admin.cookie)).status).toBe(404);
  });

  test("ない ID は 404", async () => {
    const member = await loginAsMember();
    expect((await readImage(crypto.randomUUID(), member.cookie)).status).toBe(404);
  });
});

describe("削除: 辞退・非承認・無効化・タスクの削除", () => {
  test("辞退すると、画像の行も R2 のオブジェクトも消える", async () => {
    const { task, member, progressId } = await submittedWithImages();
    expect((await remove(`/api/tasks/${task.id}/participation`, member.cookie)).status).toBe(200);
    expect(await imageRows(progressId)).toEqual([]);
    expect(await objectKeys(progressId)).toEqual([]);
  });

  test("非承認にすると消える", async () => {
    const { progressId } = await submittedWithImages();
    const admin = await loginAsAdmin();
    expect((await post(`/api/admin/progress/${progressId}/reject`, admin.cookie)).status).toBe(200);
    expect(await imageRows(progressId)).toEqual([]);
    expect(await objectKeys(progressId)).toEqual([]);
  });

  test("メンバーを無効にすると消える", async () => {
    const { member, progressId } = await submittedWithImages();
    const admin = await loginAsAdmin();
    expect((await post(`/api/admin/members/${member.user.id}/disable`, admin.cookie)).status).toBe(
      200,
    );
    expect(await imageRows(progressId)).toEqual([]);
    expect(await objectKeys(progressId)).toEqual([]);
  });

  test("タスクを削除すると消える", async () => {
    const { task, progressId } = await submittedWithImages();
    const admin = await loginAsAdmin();
    expect((await remove(`/api/admin/tasks/${task.id}`, admin.cookie)).status).toBe(204);
    expect(await imageRows(progressId)).toEqual([]);
    expect(await objectKeys(progressId)).toEqual([]);
  });

  test("取り下げと承認では残る", async () => {
    const { task, member, progressId } = await submittedWithImages();
    const keys = await objectKeys(progressId);
    await remove(`/api/tasks/${task.id}/participation/submission`, member.cookie);
    await submitForm(
      task.id,
      member.cookie,
      form({
        body: "出し直し",
        keepImageIds: (await imageRows(progressId)).map((row) => row.id),
      }),
    );
    const admin = await loginAsAdmin();
    const res = await sendJson(
      "POST",
      `/api/admin/progress/${progressId}/approve`,
      { submissionRevision: 2 },
      admin.cookie,
    );
    expect(res.status).toBe(200);
    expect(await imageRows(progressId)).toHaveLength(2);
    expect(await objectKeys(progressId)).toEqual(keys);
  });

  describe("失敗した操作では、本文・画像の行・R2 のどれも消えない", () => {
    async function expectKept(progressId: string, keys: string[]) {
      expect(await imageRows(progressId)).toHaveLength(keys.length);
      expect(await objectKeys(progressId)).toEqual(keys);
      const [row] = await db
        .select()
        .from(submissions)
        .where(eq(submissions.progressId, progressId));
      expect(row).toBeDefined();
    }

    test("完了した進捗の非承認（409）", async () => {
      const { progressId } = await submittedWithImages();
      const keys = await objectKeys(progressId);
      const admin = await loginAsAdmin();
      await sendJson(
        "POST",
        `/api/admin/progress/${progressId}/approve`,
        { submissionRevision: 1 },
        admin.cookie,
      );
      expect((await post(`/api/admin/progress/${progressId}/reject`, admin.cookie)).status).toBe(
        409,
      );
      await expectKept(progressId, keys);
    });

    test("自分の分の非承認（403）", async () => {
      const task = await createTask();
      const admin = await loginAsAdmin();
      const joinRes = await sendJson(
        "POST",
        `/api/tasks/${task.id}/participation`,
        {},
        admin.cookie,
      );
      const progressId = ((await joinRes.json()) as MyProgress).id;
      await submitForm(task.id, admin.cookie, form({ body: "運営の提出", images: [png()] }));
      const keys = await objectKeys(progressId);
      expect(keys).toHaveLength(1);
      expect((await post(`/api/admin/progress/${progressId}/reject`, admin.cookie)).status).toBe(
        403,
      );
      await expectKept(progressId, keys);
    });

    test("完了してからの辞退（409）", async () => {
      const { task, member, progressId } = await submittedWithImages();
      const keys = await objectKeys(progressId);
      const admin = await loginAsAdmin();
      await sendJson(
        "POST",
        `/api/admin/progress/${progressId}/approve`,
        { submissionRevision: 1 },
        admin.cookie,
      );
      expect((await remove(`/api/tasks/${task.id}/participation`, member.cookie)).status).toBe(409);
      await expectKept(progressId, keys);
    });

    test("台帳に記録があって消せないタスクの削除（409）", async () => {
      const { task, progressId } = await submittedWithImages();
      const keys = await objectKeys(progressId);
      const [row] = await db.select().from(progress).where(eq(progress.id, progressId));
      await insertGrant(row!);
      const admin = await loginAsAdmin();
      expect((await remove(`/api/admin/tasks/${task.id}`, admin.cookie)).status).toBe(409);
      await expectKept(progressId, keys);
    });

    test("運営が自分自身を無効にしようとした（400）。運営の提出物は残る", async () => {
      const task = await createTask();
      const admin = await loginAsAdmin();
      const joinRes = await sendJson(
        "POST",
        `/api/tasks/${task.id}/participation`,
        {},
        admin.cookie,
      );
      const progressId = ((await joinRes.json()) as MyProgress).id;
      await submitForm(task.id, admin.cookie, form({ body: "運営の提出", images: [png()] }));
      const keys = await objectKeys(progressId);
      expect((await post(`/api/admin/members/${admin.user.id}/disable`, admin.cookie)).status).toBe(
        400,
      );
      await expectKept(progressId, keys);
    });
  });
});

describe("R2 の後始末", () => {
  /** 2 回目の batch（書き込み）の直前に before を流す D1。読んだあとに状態が変わった場面を作る */
  function interfering(before: () => unknown) {
    let calls = 0;
    return new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch") {
          return async (statements: Parameters<typeof target.batch>[0]) => {
            calls += 1;
            if (calls === 2) await before();
            return target.batch(statements);
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }

  test("判定の依頼の batch が 0 行だった（読んだあとに辞退された）ら、置いたオブジェクトを消す", async () => {
    const { task, member, progressId } = await joined();
    const result = await submitWithImages({
      db: interfering(() => remove(`/api/tasks/${task.id}/participation`, member.cookie)),
      bucket,
      taskId: task.id,
      userId: member.user.id,
      body: "内容",
      images: [{ file: png(), contentType: "image/png", byteSize: 64 }],
      keepImageIds: [],
      now: new Date().toISOString(),
    });
    expect(result).toEqual({ error: "not_participating" });
    expect(await objectKeys(progressId)).toEqual([]);
    expect(await imageRows(progressId)).toEqual([]);
  });

  test("読んだあとに辞退 → 参加し直しが入っても、新しい進捗に画像を付けない（409 edit_conflict）", async () => {
    const { task, member, progressId } = await joined();
    let rejoined = "";
    const result = await submitWithImages({
      db: interfering(async () => {
        await remove(`/api/tasks/${task.id}/participation`, member.cookie);
        const res = await sendJson(
          "POST",
          `/api/tasks/${task.id}/participation`,
          {},
          member.cookie,
        );
        rejoined = ((await res.json()) as MyProgress).id;
      }),
      bucket,
      taskId: task.id,
      userId: member.user.id,
      body: "内容",
      images: [{ file: png(), contentType: "image/png", byteSize: 64 }],
      keepImageIds: [],
      now: new Date().toISOString(),
    });
    expect(result).toEqual({ error: "edit_conflict" });
    expect(await objectKeys(progressId)).toEqual([]);
    expect(await imageRows(rejoined)).toEqual([]);
    const [row] = await db.select().from(progress).where(eq(progress.id, rejoined));
    expect(row?.status).toBe("in_progress");
  });

  test("修正の batch が 0 行だった（読んだあとに別のタブで直された）ら、置いたオブジェクトを消し、前の画像は残す", async () => {
    const { task, member, progressId } = await submittedWithImages([png()]);
    const keys = await objectKeys(progressId);
    const result = await editWithImages({
      db: interfering(() =>
        sendJson(
          "PUT",
          `/api/tasks/${task.id}/participation/submission`,
          { body: "別のタブ" },
          member.cookie,
        ),
      ),
      bucket,
      taskId: task.id,
      userId: member.user.id,
      body: "古い画面から",
      images: [{ file: png(), contentType: "image/png", byteSize: 64 }],
      keepImageIds: [],
      revision: 1,
      now: new Date().toISOString(),
    });
    expect(result).toEqual({ error: "edit_conflict" });
    expect(await objectKeys(progressId)).toEqual(keys);
    expect(await imageRows(progressId)).toHaveLength(1);
  });

  test("batch が例外を投げ、画像の行が D1 に無いと確かめられたら、置いたオブジェクトを消す", async () => {
    const { task, member, progressId } = await joined();
    let calls = 0;
    const failing = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch") {
          return async (statements: Parameters<typeof target.batch>[0]) => {
            calls += 1;
            if (calls === 2) throw new Error("D1 が落ちた");
            return target.batch(statements);
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(
      submitWithImages({
        db: failing,
        bucket,
        taskId: task.id,
        userId: member.user.id,
        body: "内容",
        images: [{ file: png(), contentType: "image/png", byteSize: 64 }],
        keepImageIds: [],
        now: new Date().toISOString(),
      }),
    ).rejects.toThrow("D1 が落ちた");
    expect(await objectKeys(progressId)).toEqual([]);
  });

  test("batch が書き込んだあとで例外になった（応答が届かなかった）ときは、行があるので消さない", async () => {
    const { task, member, progressId } = await joined();
    let calls = 0;
    const lost = new Proxy(env.DB, {
      get(target, key) {
        if (key === "batch") {
          return async (statements: Parameters<typeof target.batch>[0]) => {
            calls += 1;
            const results = await target.batch(statements);
            if (calls === 2) throw new Error("応答が届かなかった");
            return results;
          };
        }
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await expect(
      submitWithImages({
        db: lost,
        bucket,
        taskId: task.id,
        userId: member.user.id,
        body: "内容",
        images: [{ file: png(), contentType: "image/png", byteSize: 64 }],
        keepImageIds: [],
        now: new Date().toISOString(),
      }),
    ).rejects.toThrow("応答が届かなかった");
    const rows = await imageRows(progressId);
    expect(rows).toHaveLength(1);
    expect(await objectKeys(progressId)).toEqual(keysOf(progressId, [rows[0]!.id]));
  });

  test("R2 からの削除に失敗しても、辞退は成功のまま（ログに残す）", async () => {
    const { task, member, progressId } = await submittedWithImages([png()]);
    const spy = vi.spyOn(env.SUBMISSION_IMAGES, "delete").mockRejectedValueOnce(new Error("R2"));
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect((await remove(`/api/tasks/${task.id}/participation`, member.cookie)).status).toBe(200);
      expect(logged).toHaveBeenCalledWith("提出物の画像を R2 から消せませんでした", "Error");
      expect(await imageRows(progressId)).toEqual([]);
    } finally {
      spy.mockRestore();
      logged.mockRestore();
    }
  });
});
