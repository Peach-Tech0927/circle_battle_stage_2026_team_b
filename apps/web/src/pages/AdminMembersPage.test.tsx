import type { AdminMember } from "@app/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { callsTo, deferred, me, mockApi, renderApp } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";

// 運営のメンバーの画面（/admin/members）。一覧と、無効化（確認つき）・解除、運営にする操作と外す操作（どちらも確認つき）

const admin = { ...me, isAdmin: true };

const member = (id: string, overrides: Partial<AdminMember> = {}): AdminMember => ({
  id,
  githubUsername: `${id}-gh`,
  name: null,
  avatarUrl: null,
  isAdmin: false,
  isConfiguredAdmin: false,
  disabledAt: null,
  ...overrides,
});

const self: AdminMember = {
  ...member(admin.id),
  githubUsername: admin.githubUsername,
  name: admin.name,
  isAdmin: true,
};

/** その人の行（li）。ヘッダーにもログイン中の名前（とナビの一覧）が出るので、本文の一覧の中から探す */
function rowOf(name: string): HTMLElement {
  const li = within(screen.getByRole("main")).getAllByText(name)[0]?.closest("li");
  if (!li) throw new Error(`${name} の行がありません`);
  return li;
}

/** 一覧を返す API。items は呼ばれた時点の値を返す */
function serve(items: { current: AdminMember[] }) {
  return {
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/admin/members": () => Response.json({ items: items.current }),
  };
}

test("名前・GitHub 名・運営かどうか・状態を出す。自分にはボタンを出さない", async () => {
  const items = {
    current: [
      self,
      member("u1", { name: "桃 太郎" }),
      member("u2", { isAdmin: true, disabledAt: "2026-12-10T00:00:00.000Z" }),
    ],
  };
  mockApi(serve(items));
  renderApp("/admin/members");

  expect(await screen.findByRole("heading", { name: "メンバー（3 人）" })).toBeTruthy();

  const taro = rowOf("桃 太郎");
  // 名前はメンバー画面と同じく、そのユーザーのページへのリンク（無効な人のページも開ける）
  expect(within(taro).getByRole("link", { name: "桃 太郎" }).getAttribute("href")).toBe(
    "/users/u1",
  );
  expect(within(taro).getByText("u1-gh")).toBeTruthy();
  expect(within(taro).getByText("有効")).toBeTruthy();
  expect(within(taro).queryByText("運営")).toBeNull();
  expect(within(taro).getByRole("button", { name: "無効にする（桃 太郎 さん）" })).toBeTruthy();

  // 表示名がない人は GitHub 名を出す
  const u2 = rowOf("u2-gh");
  expect(within(u2).getByText("運営")).toBeTruthy();
  expect(within(u2).getByText("無効")).toBeTruthy();
  expect(within(u2).getByRole("link", { name: "u2-gh" }).getAttribute("href")).toBe("/users/u2");
  // 日本時間。メンバー画面と同じ書き方
  expect(within(u2).getByText("2026年12月10日 09:00")).toBeTruthy();
  expect(within(u2).getByRole("button", { name: "有効に戻す（u2-gh さん）" })).toBeTruthy();

  const mine = rowOf("自分");
  expect(within(mine).queryByRole("button")).toBeNull();
  expect(
    within(mine).getByText("自分自身は、無効にすることも、運営から外すこともできません。"),
  ).toBeTruthy();
});

const DISABLED_AT = "2026-12-10T00:00:00.000Z";
const CONFIGURED = "この人はサーバーの設定で運営に決まっているので、";

test.each<[string, Partial<AdminMember>, string[], string | null]>([
  ["有効なメンバー", {}, ["無効にする", "運営にする"], null],
  [
    "無効なメンバー",
    { disabledAt: DISABLED_AT },
    ["有効に戻す"],
    "無効な人は運営にできません。先に有効に戻してください。",
  ],
  ["運営", { isAdmin: true }, ["無効にする", "運営から外す"], null],
  ["無効な運営", { isAdmin: true, disabledAt: DISABLED_AT }, ["有効に戻す", "運営から外す"], null],
  [
    "設定の運営",
    { isAdmin: true, isConfiguredAdmin: true },
    [],
    `${CONFIGURED}無効にすることも、運営から外すこともできません。`,
  ],
  [
    "無効な設定の運営",
    { isAdmin: true, isConfiguredAdmin: true, disabledAt: DISABLED_AT },
    ["有効に戻す"],
    `${CONFIGURED}運営から外すことはできません。`,
  ],
  [
    "設定の運営で、まだ運営でない人",
    { isConfiguredAdmin: true },
    ["運営にする"],
    `${CONFIGURED}無効にすることはできません。`,
  ],
  [
    "設定の運営で、まだ運営でなく、無効な人",
    { isConfiguredAdmin: true, disabledAt: DISABLED_AT },
    ["有効に戻す"],
    "無効な人は運営にできません。先に有効に戻してください。",
  ],
])("行の出し分け: %s", async (_label, overrides, buttons, reason) => {
  mockApi(serve({ current: [self, member("u1", { name: "桃 太郎", ...overrides })] }));
  renderApp("/admin/members");
  await screen.findByRole("heading", { name: "メンバー（2 人）" });
  const row = rowOf("桃 太郎");
  expect(
    within(row)
      .queryAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(buttons.map((name) => `${name}（桃 太郎 さん）`));
  const reasons = within(row).queryAllByText(/できません/);
  expect(reasons.map((el) => el.textContent)).toEqual(reason === null ? [] : [reason]);
});

test("運営にするときは行の中で確認し、確定したら結果を出して一覧を読み直す", async () => {
  const items = { current: [self, member("u1", { name: "桃 太郎" })] };
  const pending = deferred<Response>();
  const fetchMock = mockApi({
    ...serve(items),
    "POST /api/admin/members/u1/grant-admin": () => pending.promise,
  });
  renderApp("/admin/members");

  const opener = await screen.findByRole("button", { name: "運営にする（桃 太郎 さん）" });
  await userEvent.click(opener);
  const question = "桃 太郎 さんを運営にしますか？";
  expect(document.activeElement?.textContent).toBe(question);
  // やめたら送らず、押したボタンへ戻る
  await userEvent.keyboard("{Escape}");
  expect(document.activeElement).toBe(opener);
  expect(callsTo(fetchMock, "/api/admin/members/u1/grant-admin")).toHaveLength(0);

  await userEvent.click(opener);
  const confirm = screen.getByRole("group", { name: question });
  expect(
    within(confirm).getByText(
      "タスクの作成、提出物の承認、メンバーの管理など、運営の画面のすべてを使えるようになります。",
    ),
  ).toBeTruthy();
  await userEvent.click(within(confirm).getByRole("button", { name: "運営にする" }));
  expect(within(confirm).getByRole("button", { name: "送信中…" })).toBeTruthy();

  const granted = member("u1", { name: "桃 太郎", isAdmin: true });
  items.current = [self, granted];
  pending.resolve(Response.json({ ok: true, member: granted }));
  const result = await findResult("運営にしました");
  expect(describedText(result)).toBe(
    "桃 太郎 さんを運営にしました。本人には、お知らせで伝わります。",
  );
  expect(await screen.findByRole("button", { name: "運営から外す（桃 太郎 さん）" })).toBeTruthy();
  expect(within(rowOf("桃 太郎")).getByText("運営")).toBeTruthy();
  expect(callsTo(fetchMock, "/api/admin/members/u1/grant-admin")).toHaveLength(1);
});

test.each([
  [
    "有効な運営",
    null,
    "運営の画面を使えなくなります。メンバーとしては今までどおり使えます。",
    "運営にする（桃 太郎 さん）",
  ],
  // 無効な人はメンバーとしても使えないので、「今までどおり使えます」とは書かない
  ["無効な運営", DISABLED_AT, "運営の画面を使えなくなります。", "有効に戻す（桃 太郎 さん）"],
])("%sを運営から外す", async (_label, disabledAt, detail, buttonAfter) => {
  const items = { current: [self, member("u1", { name: "桃 太郎", isAdmin: true, disabledAt })] };
  mockApi({
    ...serve(items),
    "POST /api/admin/members/u1/revoke-admin": () => {
      const revoked = member("u1", { name: "桃 太郎", disabledAt });
      items.current = [self, revoked];
      return Response.json({ ok: true, member: revoked });
    },
  });
  renderApp("/admin/members");
  await userEvent.click(
    await screen.findByRole("button", { name: "運営から外す（桃 太郎 さん）" }),
  );
  const confirm = screen.getByRole("group", { name: "桃 太郎 さんを運営から外しますか？" });
  expect(within(confirm).getByText(detail)).toBeTruthy();
  await userEvent.click(within(confirm).getByRole("button", { name: "運営から外す" }));
  const result = await findResult("運営から外しました");
  expect(describedText(result)).toBe("桃 太郎 さんを運営から外しました。");
  await waitFor(() => expect(within(rowOf("桃 太郎")).queryByText("運営")).toBeNull());
  expect(screen.getByRole("button", { name: buttonAfter })).toBeTruthy();
});

test.each<[string, string, Partial<AdminMember>, number, string, string, string, boolean]>([
  // [送る API, 押すボタン, 相手, ステータス, error, 結果の題, 結果の文, 読み直すか]
  [
    "grant-admin",
    "運営にする",
    {},
    409,
    "already_admin",
    "運営にできませんでした",
    "この人はすでに運営になっています。最新の一覧を読み込み直しました。",
    true,
  ],
  [
    "grant-admin",
    "運営にする",
    {},
    409,
    "member_disabled",
    "運営にできませんでした",
    "無効な人は運営にできません。先に有効に戻してください。最新の一覧を読み込み直しました。",
    true,
  ],
  [
    "revoke-admin",
    "運営から外す",
    { isAdmin: true },
    409,
    "not_admin",
    "運営から外せませんでした",
    "この人はすでに運営ではありません。最新の一覧を読み込み直しました。",
    true,
  ],
  [
    "revoke-admin",
    "運営から外す",
    { isAdmin: true },
    400,
    "cannot_revoke_configured_admin",
    "運営から外せませんでした",
    "この人はサーバーの設定で運営に決まっているので、運営から外せません。最新の一覧を読み込み直しました。",
    true,
  ],
  [
    "revoke-admin",
    "運営から外す",
    { isAdmin: true },
    400,
    "cannot_revoke_self",
    "運営から外せませんでした",
    "自分自身は運営から外せません。最新の一覧を読み込み直しました。",
    true,
  ],
  [
    "disable",
    "無効にする",
    { isAdmin: true },
    400,
    "cannot_disable_configured_admin",
    "無効にできませんでした",
    "この人はサーバーの設定で運営に決まっているので、無効にできません。最新の一覧を読み込み直しました。",
    true,
  ],
  [
    "revoke-admin",
    "運営から外す",
    { isAdmin: true },
    403,
    "forbidden",
    "運営から外せませんでした",
    "この操作は運営のみ利用できます。",
    false,
  ],
])(
  "%s が断られたとき（%s・%o・%i %s）",
  async (path, button, overrides, status, error, title, message, reloads) => {
    const fetchMock = mockApi({
      ...serve({ current: [self, member("u1", overrides)] }),
      [`POST /api/admin/members/u1/${path}`]: () => Response.json({ ok: false, error }, { status }),
    });
    renderApp("/admin/members");
    await userEvent.click(await screen.findByRole("button", { name: `${button}（u1-gh さん）` }));
    // 確認の中の確定ボタン（やめるではないほう）
    const confirm = screen.getByRole("group", { name: /しますか？|外しますか？/ });
    await userEvent.click(within(confirm).getAllByRole("button")[0]!);
    expect(describedText(await findResult(title))).toBe(message);
    await waitFor(() =>
      expect(callsTo(fetchMock, "/api/admin/members")).toHaveLength(reloads ? 2 : 1),
    );
  },
);

test("無効にするときは行の中で確認し、確定したら結果を出して一覧を読み直す", async () => {
  const items = { current: [self, member("u1", { name: "桃 太郎" })] };
  const pending = deferred<Response>();
  const fetchMock = mockApi({
    ...serve(items),
    "POST /api/admin/members/u1/disable": () => pending.promise,
  });
  renderApp("/admin/members");

  const opener = await screen.findByRole("button", { name: "無効にする（桃 太郎 さん）" });
  await userEvent.click(opener);
  const confirm = screen.getByRole("group", { name: "桃 太郎 さんを無効にしますか？" });
  expect(
    within(confirm).getByText(
      "ログイン中のセッションは切れ、参加中・承認待ちのタスクから外れます。獲得済みのポイントは残ります。有効に戻しても、外れたタスクは戻りません。",
    ),
  ).toBeTruthy();
  // 確認の中の問いかけにフォーカスが移る（確定のボタンではない）
  expect(document.activeElement?.textContent).toBe("桃 太郎 さんを無効にしますか？");
  // 無効化では理由を入れない（#65）
  expect(within(confirm).queryByRole("textbox")).toBeNull();
  // まだ送らない
  expect(callsTo(fetchMock, "/api/admin/members/u1/disable")).toHaveLength(0);

  await userEvent.click(within(confirm).getByRole("button", { name: "無効化を確定する" }));
  expect(within(confirm).getByRole("button", { name: "送信中…" })).toBeTruthy();

  const disabled = member("u1", { name: "桃 太郎", disabledAt: new Date().toISOString() });
  items.current = [self, disabled];
  pending.resolve(Response.json({ ok: true, member: disabled }));

  const result = await findResult("無効にしました");
  expect(describedText(result)).toBe(
    "桃 太郎 さんを無効にしました。ログイン中のセッションを切り、参加中・承認待ちのタスクから外しました。",
  );
  await waitFor(() => expect(within(rowOf("桃 太郎")).getByText("無効")).toBeTruthy());
  expect(screen.queryByRole("group", { name: "桃 太郎 さんを無効にしますか？" })).toBeNull();
  expect(callsTo(fetchMock, "/api/admin/members/u1/disable")).toHaveLength(1);
});

test("確認をやめたら送らず、押したボタンへフォーカスを戻す", async () => {
  const fetchMock = mockApi(serve({ current: [self, member("u1", { name: "桃 太郎" })] }));
  renderApp("/admin/members");

  const opener = await screen.findByRole("button", { name: "無効にする（桃 太郎 さん）" });
  await userEvent.click(opener);
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("group", { name: "桃 太郎 さんを無効にしますか？" })).toBeNull();
  expect(document.activeElement).toBe(opener);
  expect(callsTo(fetchMock, "/api/admin/members/u1/disable")).toHaveLength(0);
});

test("有効に戻すのは確認なしで送る", async () => {
  const items = { current: [self, member("u1", { disabledAt: "2026-12-10T00:00:00.000Z" })] };
  mockApi({
    ...serve(items),
    "POST /api/admin/members/u1/enable": () => {
      items.current = [self, member("u1")];
      return Response.json({ ok: true, member: member("u1") });
    },
  });
  renderApp("/admin/members");

  await userEvent.click(await screen.findByRole("button", { name: "有効に戻す（u1-gh さん）" }));
  const result = await findResult("有効に戻しました");
  expect(describedText(result)).toBe("u1-gh さんを有効に戻しました。次からログインできます。");
  expect(await screen.findByRole("button", { name: "無効にする（u1-gh さん）" })).toBeTruthy();
});

test("ほかの運営が先に無効にしていたら（409）、その旨を出して読み直す", async () => {
  const items = { current: [self, member("u1", { name: "桃 太郎" })] };
  mockApi({
    ...serve(items),
    "POST /api/admin/members/u1/disable": () => {
      items.current = [
        self,
        member("u1", { name: "桃 太郎", disabledAt: new Date().toISOString() }),
      ];
      return Response.json({ ok: false, error: "already_disabled" }, { status: 409 });
    },
  });
  renderApp("/admin/members");

  await userEvent.click(await screen.findByRole("button", { name: "無効にする（桃 太郎 さん）" }));
  await userEvent.click(screen.getByRole("button", { name: "無効化を確定する" }));
  const result = await findResult("無効にできませんでした");
  expect(describedText(result)).toBe(
    "ほかの運営が先に無効にしています。最新の一覧を読み込み直しました。",
  );
  expect(await screen.findByRole("button", { name: "有効に戻す（桃 太郎 さん）" })).toBeTruthy();
});

test("無効化で 401 なら、ログインし直す案内を出す", async () => {
  mockApi({
    ...serve({ current: [self, member("u1", { name: "桃 太郎" })] }),
    "POST /api/admin/members/u1/disable": () =>
      Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
  });
  renderApp("/admin/members");

  await userEvent.click(await screen.findByRole("button", { name: "無効にする（桃 太郎 さん）" }));
  await userEvent.click(screen.getByRole("button", { name: "無効化を確定する" }));
  const result = await findResult("ログインの期限が切れました");
  expect(describedText(result)).toBe("ログインし直してください。");
  expect(within(result).getByRole("button", { name: "ログインし直す" })).toBeTruthy();
});

test("無効化で 429（操作が多すぎる）なら、少し待つよう案内する", async () => {
  mockApi({
    ...serve({ current: [self, member("u1", { name: "桃 太郎" })] }),
    "POST /api/admin/members/u1/disable": () =>
      Response.json({ ok: false, error: "rate_limited" }, { status: 429 }),
  });
  renderApp("/admin/members");

  await userEvent.click(await screen.findByRole("button", { name: "無効にする（桃 太郎 さん）" }));
  await userEvent.click(screen.getByRole("button", { name: "無効化を確定する" }));
  const result = await findResult("無効にできませんでした");
  expect(describedText(result)).toBe("操作が多すぎます。少し待ってからもう一度お試しください。");
});

test("一覧の読み込みで 401 なら、ログインし直す案内を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/admin/members": () =>
      Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
  });
  renderApp("/admin/members");
  expect(await screen.findByText("ログインの期限が切れました")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "もう一度読み込む" })).toBeNull();
});

test("運営ホームからメンバーの画面へ移れる", async () => {
  mockApi(serve({ current: [self] }));
  renderApp("/admin");
  await userEvent.click(await screen.findByRole("link", { name: "メンバーを見る" }));
  expect(await screen.findByRole("heading", { name: "メンバー", level: 1 })).toBeTruthy();
});
