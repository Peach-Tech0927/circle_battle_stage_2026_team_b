import type { MemberTask, MemberTaskList, RankingResponse } from "@app/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { mockApi, renderApp } from "../../test/fake-api";
import { memberTask, myProgress } from "../../test/tasks";

// タスク一覧（/tasks）。fetch を差し替えて、本物の API には送らない。

/** 横の今週のランキングの小窓には、だれもいない今週を返す（小窓の中身は MemberHomePage.test.tsx で確かめる） */
const emptyRanking = () =>
  Response.json({
    period: "week",
    weekStart: "2026-12-13T15:00:00.000Z",
    nextWeekStart: "2026-12-20T15:00:00.000Z",
    entries: [],
    truncated: false,
    me: { rank: null, points: 0 },
  } satisfies RankingResponse);

/** GET /api/tasks の応答。truncated を省くと、上限で切っていない一覧 */
const taskList = (items: MemberTask[], truncated = false) =>
  Response.json({ items, truncated } satisfies MemberTaskList);

/** 種類の枠（TypeSection の section）を、見出しの名前で探す */
const section = (name: string) =>
  screen.getByRole("heading", { level: 2, name }).closest("section") as HTMLElement;

/** 一覧の 1 行を、タイトルのリンクから探す */
const itemOf = (scope: HTMLElement, title: string) =>
  within(scope).getByRole("link", { name: title }).closest("li") as HTMLElement;

test("種類ごとに分けて、タイトル・ポイント・募集・参加人数・締め切り・自分の状態を出す", async () => {
  mockApi({
    "GET /api/ranking": emptyRanking,
    "GET /api/tasks": () =>
      taskList([
        memberTask({
          id: "c1",
          title: "イベントの写真",
          rewardPoints: 30,
          capacity: 5,
          participantCount: 3,
          closesAt: "2026-12-31T09:00:00.000Z",
          myProgress: myProgress("submitted"),
        }),
        memberTask({
          id: "c2",
          title: "紹介文を書く",
          capacity: 1,
          participantCount: 1,
          recruitmentStatus: "closed",
          closedReasons: ["capacity_reached"],
        }),
        memberTask({ id: "g1", title: "GitHub に草を生やす", type: "growth", participantCount: 4 }),
      ]),
  });
  renderApp("/tasks");

  await screen.findByRole("link", { name: "イベントの写真" });
  const contribution = section("貢献タスク");
  const photo = itemOf(contribution, "イベントの写真");
  expect(within(photo).getByRole("link", { name: "イベントの写真" }).getAttribute("href")).toBe(
    "/tasks/c1",
  );
  expect(photo.textContent).toContain("30pt");
  expect(photo.textContent).toContain("募集中");
  expect(photo.textContent).toContain("3 / 5 人");
  expect(photo.textContent).toContain("2026年12月31日 18:00");
  expect(photo.textContent).toContain("承認待ち");

  const full = itemOf(contribution, "紹介文を書く");
  expect(full.textContent).toContain("満員");
  expect(full.textContent).toContain("1 / 1 人");
  expect(full.textContent).toContain("未参加");

  // 成長タスクは別の枠に出し、締め切りの欄はない
  const growth = section("成長タスク");
  const grass = itemOf(growth, "GitHub に草を生やす");
  expect(grass.textContent).toContain("4 人");
  expect(grass.textContent).not.toContain("締め切り");
  expect(within(growth).queryByText("イベントの写真")).toBeNull();

  // リアルタスクは 0 件でも枠を置き、準備中と出す
  expect(within(section("リアルタスク")).getByText("準備中です。")).toBeTruthy();
});

test("タスクがない種類は、ないことを言葉で出す", async () => {
  mockApi({
    "GET /api/ranking": emptyRanking,
    "GET /api/tasks": () => taskList([memberTask({ type: "contribution" })]),
  });
  renderApp("/tasks");
  expect(await screen.findByText("いまは成長タスクがありません。")).toBeTruthy();
});

test("ヘッダーの「タスク」から開け、いまのページとして示す", async () => {
  mockApi({
    "GET /api/ranking": emptyRanking,
    "GET /api/tasks": () => taskList([]),
  });
  renderApp("/tasks");
  const link = await screen.findByRole("link", { name: "タスク" });
  expect(link.getAttribute("href")).toBe("/tasks");
  expect(link.getAttribute("aria-current")).toBe("page");
});

test("読み込みに失敗したら、エラーとやり直しのボタンを出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/ranking": emptyRanking,
    "GET /api/tasks": () =>
      Response.json({ ok: false, error: "internal_server_error" }, { status: 500 }),
  });
  renderApp("/tasks");
  expect((await screen.findByRole("alert")).textContent).toContain("タスクを読み込めませんでした");
  expect(screen.getByRole("button", { name: "もう一度読み込む" })).toBeTruthy();
});

test("ログインの期限が切れていたら（401）、ログインし直す案内を出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/ranking": emptyRanking,
    "GET /api/tasks": () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
  });
  renderApp("/tasks");
  expect((await screen.findByRole("alert")).textContent).toContain("ログインの期限が切れました");
});

test("上のタブで種類を絞り込め、絞り込みは URL に残る", async () => {
  mockApi({
    "GET /api/ranking": emptyRanking,
    "GET /api/tasks": () =>
      taskList([
        memberTask({ id: "c1", title: "イベントの写真" }),
        memberTask({ id: "g1", title: "GitHub に草を生やす", type: "growth" }),
      ]),
  });
  renderApp("/tasks?type=growth");

  expect(await screen.findByRole("link", { name: "GitHub に草を生やす" })).toBeTruthy();
  // 成長タスクの枠だけを出す
  expect(screen.queryByRole("heading", { level: 2, name: "貢献タスク" })).toBeNull();
  expect(screen.queryByRole("link", { name: "イベントの写真" })).toBeNull();

  const filter = screen.getByRole("navigation", { name: "タスクの種類" });
  const tab = (name: string) => within(filter).getByRole("link", { name });
  // どのタブも、種類を URL の ?type= に入れたリンクにする
  expect(
    within(filter)
      .getAllByRole("link")
      .map((link) => link.getAttribute("href")),
  ).toEqual(["/tasks", "/tasks?type=growth", "/tasks?type=contribution", "/tasks?type=real"]);
  expect(tab("成長タスク").getAttribute("aria-current")).toBe("page");
  expect(tab("すべて").getAttribute("aria-current")).toBeNull();

  // 「すべて」に戻すと、どの種類も出る
  await userEvent.click(tab("すべて"));
  expect(await screen.findByRole("link", { name: "イベントの写真" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "成長タスク" })).toBeTruthy();
  expect(tab("すべて").getAttribute("aria-current")).toBe("page");

  // 種類のタブを押すと、その種類だけになる
  await userEvent.click(tab("貢献タスク"));
  expect(await screen.findByRole("heading", { level: 2, name: "貢献タスク" })).toBeTruthy();
  expect(screen.queryByRole("link", { name: "GitHub に草を生やす" })).toBeNull();
  expect(tab("貢献タスク").getAttribute("aria-current")).toBe("page");
});

test("知らない種類が URL に入っていたら、すべてを出す", async () => {
  mockApi({
    "GET /api/ranking": emptyRanking,
    "GET /api/tasks": () => taskList([memberTask({ id: "c1", title: "イベントの写真" })]),
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  renderApp("/tasks?type=unknown");

  expect(await screen.findByRole("link", { name: "イベントの写真" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "成長タスク" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "リアルタスク" })).toBeTruthy();
});

test("上限で切った一覧なら、種類で絞り込んでいても、一覧の下に新しい順で切ったことを出す", async () => {
  mockApi({
    "GET /api/ranking": emptyRanking,
    "GET /api/tasks": () =>
      taskList(
        [
          memberTask({ id: "c1", title: "イベントの写真" }),
          memberTask({ id: "g1", title: "GitHub に草を生やす", type: "growth" }),
        ],
        true,
      ),
  });
  renderApp("/tasks?type=growth");

  const link = await screen.findByRole("link", { name: "GitHub に草を生やす" });
  const note = screen.getByText("新しい 200 件までを表示しています。");
  // 一覧のあとに置く
  expect(link.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

test("上限で切っていない一覧なら、件数の案内は出さない", async () => {
  mockApi({
    "GET /api/ranking": emptyRanking,
    "GET /api/tasks": () => taskList([memberTask({ id: "c1", title: "イベントの写真" })]),
  });
  renderApp("/tasks");

  expect(await screen.findByRole("link", { name: "イベントの写真" })).toBeTruthy();
  expect(screen.queryByText(/件までを表示しています/)).toBeNull();
});
