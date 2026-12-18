import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { mockApi, renderApp } from "../../test/fake-api";
import { memberTask, myProgress } from "../../test/tasks";

// タスク一覧（/tasks）。fetch を差し替えて、本物の API には送らない。

/** 種類の枠（Card の section）を、見出しの名前で探す */
const section = (name: string) =>
  screen.getByRole("heading", { level: 2, name }).closest("section") as HTMLElement;

/** 一覧の 1 行を、タイトルのリンクから探す */
const itemOf = (scope: HTMLElement, title: string) =>
  within(scope).getByRole("link", { name: title }).closest("li") as HTMLElement;

test("種類ごとに分けて、タイトル・ポイント・募集・参加人数・締め切り・自分の状態を出す", async () => {
  mockApi({
    "GET /api/tasks": () =>
      Response.json([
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
  mockApi({ "GET /api/tasks": () => Response.json([memberTask({ type: "contribution" })]) });
  renderApp("/tasks");
  expect(await screen.findByText("いまは成長タスクがありません。")).toBeTruthy();
});

test("ヘッダーの「タスク」から開け、いまのページとして示す", async () => {
  mockApi({ "GET /api/tasks": () => Response.json([]) });
  renderApp("/tasks");
  const link = await screen.findByRole("link", { name: "タスク" });
  expect(link.getAttribute("href")).toBe("/tasks");
  expect(link.getAttribute("aria-current")).toBe("page");
});

test("読み込みに失敗したら、エラーとやり直しのボタンを出す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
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
    "GET /api/tasks": () => Response.json({ ok: false, error: "unauthorized" }, { status: 401 }),
  });
  renderApp("/tasks");
  expect((await screen.findByRole("alert")).textContent).toContain("ログインの期限が切れました");
});

test("上のタブで種類を絞り込め、絞り込みは URL に残る", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  mockApi({
    "GET /api/tasks": () =>
      Response.json([
        memberTask({ id: "c1", title: "イベントの写真" }),
        memberTask({ id: "g1", title: "GitHub に草を生やす", type: "growth" }),
      ]),
    // 横のランキングの小窓は、このテストでは見ない
    "GET /api/ranking": () => Response.json({ ok: false, error: "x" }, { status: 500 }),
  });
  renderApp("/tasks?type=growth");

  expect(await screen.findByRole("link", { name: "GitHub に草を生やす" })).toBeTruthy();
  // 成長タスクの枠だけを出す
  expect(screen.queryByRole("heading", { level: 2, name: "貢献タスク" })).toBeNull();
  expect(screen.queryByRole("link", { name: "イベントの写真" })).toBeNull();

  const filter = screen.getByRole("navigation", { name: "タスクの種類" });
  expect(
    within(filter).getByRole("link", { name: "成長タスク" }).getAttribute("aria-current"),
  ).toBe("page");
  expect(
    within(filter).getByRole("link", { name: "すべて" }).getAttribute("aria-current"),
  ).toBeNull();

  // 「すべて」に戻すと、どの種類も出る
  await userEvent.click(within(filter).getByRole("link", { name: "すべて" }));
  expect(await screen.findByRole("link", { name: "イベントの写真" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "成長タスク" })).toBeTruthy();
  expect(within(filter).getByRole("link", { name: "すべて" }).getAttribute("aria-current")).toBe(
    "page",
  );
});

test("知らない種類が URL に入っていたら、すべてを出す", async () => {
  mockApi({
    "GET /api/tasks": () => Response.json([memberTask({ id: "c1", title: "イベントの写真" })]),
    "GET /api/ranking": () => Response.json({ ok: false, error: "x" }, { status: 500 }),
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  renderApp("/tasks?type=unknown");

  expect(await screen.findByRole("link", { name: "イベントの写真" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "成長タスク" })).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "リアルタスク" })).toBeTruthy();
});
