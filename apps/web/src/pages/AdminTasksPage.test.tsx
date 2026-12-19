import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { MemberTask } from "@app/shared";
import { expect, test, vi } from "vitest";
import { callsTo, me, mockApi, renderApp } from "../../test/fake-api";
import { memberTask, T1, T2 } from "../../test/tasks";
import { spokenText, visibleText } from "../../test/text";

// 運営用のタスク一覧（/admin/tasks）。fetch を差し替えて、本物の API には送らない。

const admin = { ...me, isAdmin: true };

/** GET /api/tasks の応答。truncated は、上限で切ったかどうか */
const taskList = (items: MemberTask[], truncated = false) => Response.json({ items, truncated });

test("募集中のタスクを先に並べ、種類・募集・参加人数・配点・締め切りと、参加者の画面への入口を出す", async () => {
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/tasks": () =>
      taskList([
        memberTask({
          id: T2,
          title: "イベントの写真",
          rewardPoints: 30,
          capacity: 5,
          participantCount: 5,
          closesAt: "2026-12-31T09:00:00.000Z",
          recruitmentStatus: "closed",
          closedReasons: ["capacity_reached"],
        }),
        memberTask({ id: T1, title: "README を書く", type: "growth", rewardPoints: 10 }),
      ]),
  });
  renderApp("/admin/tasks");

  expect(await screen.findByRole("heading", { level: 1, name: "タスク" })).toBeTruthy();
  expect(screen.getByRole("link", { name: "タスクを作成する" }).getAttribute("href")).toBe(
    "/admin/tasks/new",
  );
  const list = await screen.findByRole("list", { name: "タスクの一覧" });
  const rows = within(list).getAllByRole("listitem");
  // API は満員のタスクを先に返したが、募集中を先に出す（種類では分けない）
  expect(rows).toHaveLength(2);
  expect(rows[0]!.textContent).toMatch(/^README を書く種類/);
  expect(rows[1]!.textContent).toMatch(/^イベントの写真種類/);

  const photo = rows[1]!;
  expect(photo.textContent).toContain("種類貢献タスク");
  expect(photo.textContent).toContain("募集満員");
  expect(photo.textContent).toContain("参加人数5 / 5 人");
  expect(visibleText(photo)).toContain("配点30pt");
  expect(spokenText(photo)).toContain("配点30ポイント");
  expect(photo.textContent).toContain("締め切り2026年12月31日 18:00");
  // 同じ名前のリンクが並ぶので、読み上げではタスク名も添える
  expect(
    within(photo)
      .getByRole("link", { name: "参加者を見る（イベントの写真）" })
      .getAttribute("href"),
  ).toBe(`/admin/tasks/${T2}/participants`);
  expect(
    within(photo).getByRole("link", { name: "編集（イベントの写真）" }).getAttribute("href"),
  ).toBe(`/admin/tasks/${T2}/edit`);
  // メンバー用の「あなたの状態」は出さない
  expect(within(photo).queryByText("未参加")).toBeNull();

  // 成長タスクは締め切りを出さない
  const growth = rows[0]!;
  expect(growth.textContent).toContain("種類成長タスク");
  expect(growth.textContent).not.toContain("締め切り");
  expect(
    within(growth)
      .getByRole("link", { name: "参加者を見る（README を書く）" })
      .getAttribute("href"),
  ).toBe(`/admin/tasks/${T1}/participants`);
});

test("タスクがなければ、そのことを伝える", async () => {
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/tasks": () => taskList([]),
  });
  renderApp("/admin/tasks");
  expect(await screen.findByText("タスクはまだありません。")).toBeTruthy();
  expect(screen.queryByRole("list", { name: "タスクの一覧" })).toBeNull();
});

test("読み込めなければエラーを出し、「もう一度読み込む」で読み直す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let fail = true;
  const fetchMock = mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/tasks": () => (fail ? new Response(null, { status: 500 }) : taskList([memberTask()])),
  });
  renderApp("/admin/tasks");

  expect((await screen.findByRole("alert")).textContent).toContain("タスクを読み込めませんでした");
  fail = false;
  await userEvent.click(screen.getByRole("button", { name: "もう一度読み込む" }));
  expect(await screen.findByRole("list", { name: "タスクの一覧" })).toBeTruthy();
  expect(callsTo(fetchMock, "/api/tasks")).toHaveLength(2);
});

test("ログインの期限が切れていたら（401）、ログインし直す案内を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/tasks": () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
  });
  renderApp("/admin/tasks");

  expect((await screen.findByRole("alert")).textContent).toContain("ログインの期限が切れました");
  expect(screen.getByRole("button", { name: "ログインし直す" })).toBeTruthy();
});

test("運営画面のホームの「タスク」から、タスクの一覧と作成へ移れる", async () => {
  mockApi({ "GET /api/auth/me": () => Response.json({ user: admin }) });
  renderApp("/admin");
  const card = (await screen.findByRole("heading", { level: 2, name: "タスク" })).closest(
    "section",
  )!;
  expect(within(card).getByRole("link", { name: "タスクの一覧を見る" }).getAttribute("href")).toBe(
    "/admin/tasks",
  );
  expect(within(card).getByRole("link", { name: "タスクを作成する" }).getAttribute("href")).toBe(
    "/admin/tasks/new",
  );
});

test("上限で切ったときは、一覧のあとに案内を出す", async () => {
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/tasks": () => taskList([memberTask()], true),
  });
  renderApp("/admin/tasks");

  const list = await screen.findByRole("list", { name: "タスクの一覧" });
  const note = screen.getByText("新しい 200 件までを表示しています。");
  expect(list.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("クイズの行だけに「問題を編集」のリンクを出す（#75）", async () => {
  mockApi({
    "GET /api/auth/me": () => Response.json({ user: admin }),
    "GET /api/tasks": () =>
      taskList([
        memberTask({ id: T2, title: "ももポのクイズ", type: "growth", submissionMethod: "quiz" }),
        memberTask({ id: T1, title: "README を書く", type: "growth", submissionMethod: "site" }),
      ]),
  });
  renderApp("/admin/tasks");

  const list = await screen.findByRole("list", { name: "タスクの一覧" });
  const [quiz, site] = within(list).getAllByRole("listitem");
  expect(
    within(quiz!).getByRole("link", { name: "問題を編集（ももポのクイズ）" }).getAttribute("href"),
  ).toBe(`/admin/tasks/${T2}/quiz`);
  expect(within(site!).queryByRole("link", { name: /問題を編集/ })).toBeNull();
});
