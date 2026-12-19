import type { AdminSubmissionDetail } from "@app/shared";
import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { type Handler, me, renderApp } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";
import { visibleText } from "../../test/text";
import { callsOf, mockApiInOrder } from "../../test/tasks";

// 提出物の詳細（/admin/submissions/:progressId、#75）。内容の表示、承認で版を送ること、
// 409 submission_changed のあとの読み直し、非承認、状態ごとの表示を確かめる

const P1 = "00000000-0000-4000-8000-0000000000b1";
const admin = { ...me, isAdmin: true };

function detail(overrides: Partial<AdminSubmissionDetail> = {}): AdminSubmissionDetail {
  return {
    progressId: P1,
    status: "submitted",
    joinedAt: "2026-12-01T00:00:00.000Z",
    // 日本時間では 2026年12月10日 09:00
    submittedAt: "2026-12-10T00:00:00.000Z",
    user: { id: "user-1", githubUsername: "momo", name: "桃 花子", avatarUrl: null },
    task: {
      id: "task-1",
      title: "自己紹介を書く",
      type: "growth",
      rewardPoints: 20,
      submissionMethod: "site",
    },
    submission: {
      body: "# やったこと\n\n- **書いた**",
      images: [
        { id: "img-1", contentType: "image/png", byteSize: 2048 },
        { id: "img-2", contentType: "image/jpeg", byteSize: 4096 },
      ],
      revision: 2,
      createdAt: "2026-12-10T00:00:00.000Z",
      updatedAt: "2026-12-11T00:00:00.000Z",
    },
    grant: null,
    ...overrides,
  };
}

const ok = (body: unknown) => () => Response.json(body);
const approved = () =>
  Response.json({
    ok: true,
    progressId: P1,
    status: "completed",
    entry: {
      id: "e1",
      userId: "user-1",
      points: 20,
      taskTitle: "自己紹介を書く",
      createdAt: "2026-12-12T00:00:00.000Z",
    },
  });

/** 詳細の GET と、そのあとの API の応答を順に用意して開き、読み込みが終わるまで待つ */
async function openWith(gets: Handler[], more: Record<string, Handler[]> = {}) {
  const fetchMock = mockApiInOrder({
    "GET /api/auth/me": [() => Response.json({ user: admin })],
    [`GET /api/admin/progress/${P1}/submission`]: gets,
    ...more,
  });
  renderApp(`/admin/submissions/${P1}`);
  await screen.findByRole("heading", { level: 1, name: "自己紹介を書く" });
  return fetchMock;
}

/** 送った本文（JSON）。送った順に */
function bodiesOf(fetchMock: ReturnType<typeof mockApiInOrder>, path: string) {
  return fetchMock.mock.calls
    .filter(([input]) => String(input).endsWith(path))
    .map(([, init]) => JSON.parse(String(init?.body)));
}

describe("表示", () => {
  test("提出した人と日時、配点、内容（Markdown）を出す", async () => {
    await openWith([ok(detail())]);
    const people = screen
      .getByRole("heading", { level: 2, name: "提出した人と日時" })
      .closest("section")!;
    expect(within(people).getByRole("link", { name: "桃 花子" })).toBeTruthy();
    expect(people.textContent).toContain("提出した日時2026年12月10日 09:00");
    expect(people.textContent).toContain("最後に直した日時2026年12月11日 09:00");
    expect(people.textContent).toContain("20pt");
    // 内容は Markdown として出す。見出しはカードの中の段階（h3）
    expect(await screen.findByRole("heading", { level: 3, name: "やったこと" })).toBeTruthy();
    expect(screen.getByText("書いた").tagName).toBe("STRONG");
    // 添付した画像は内容の下に並べ、押すと新しいタブで元の大きさを開く（#75 の PR 2）
    const images = screen.getByRole("list", { name: "提出された画像" });
    const first = within(images).getByRole("img", { name: "提出された画像 1枚目（全2枚）" });
    expect(first.getAttribute("src")).toBe("/api/submission-images/img-1");
    expect(first.getAttribute("loading")).toBe("lazy");
    const link = first.closest("a")!;
    expect(link.getAttribute("href")).toBe("/api/submission-images/img-1");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noopener noreferrer");
    expect(within(images).getAllByRole("img")).toHaveLength(2);
    expect(screen.getByRole("link", { name: "承認待ちへ戻る" }).getAttribute("href")).toBe(
      "/admin/submissions",
    );
  });

  test.each([
    [
      "取り下げて参加中",
      { status: "in_progress", submission: null },
      "判定の依頼は、取り下げか差し戻しで参加中に戻っています。",
    ],
    ["外れた進捗", { status: "released", submission: null }, "この参加は取り消されています。"],
  ] as const)("%s なら、ボタンを出さずにそのことを出す", async (_, overrides, message) => {
    await openWith([ok(detail(overrides))]);
    expect(screen.getByText(message)).toBeTruthy();
    expect(screen.getByText("表示できる提出物はありません。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /承認する|非承認にする/ })).toBeNull();
  });

  test("完了なら「承認済み」と付けたポイントを出す", async () => {
    await openWith([
      ok(
        detail({
          status: "completed",
          grant: { entryId: "e1", points: 20, createdAt: "2026-12-12T00:00:00.000Z" },
        }),
      ),
    ]);
    expect(visibleText(screen.getByText(/承認済み/))).toContain("20pt を付けました");
    expect(screen.queryByRole("button", { name: /承認する/ })).toBeNull();
  });

  test("自分の分は、内容は読めるが承認できない", async () => {
    await openWith([ok(detail({ user: { ...detail().user, id: me.id } }))]);
    expect(
      screen.getByText("自分の分は承認できません。ほかの運営に依頼してください。"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /承認する/ })).toBeNull();
  });

  test("ない進捗なら「見つかりません」を出す", async () => {
    mockApiInOrder({
      "GET /api/auth/me": [() => Response.json({ user: admin })],
      [`GET /api/admin/progress/${P1}/submission`]: [
        () => Response.json({ ok: false, error: "not_found" }, { status: 404 }),
      ],
    });
    renderApp(`/admin/submissions/${P1}`);
    expect(await screen.findByRole("heading", { name: "ページが見つかりません" })).toBeTruthy();
  });

  test("URL の ID が形に合わなければ、API を呼ばずに「見つかりません」を出す", async () => {
    const fetchMock = mockApiInOrder({
      "GET /api/auth/me": [() => Response.json({ user: admin })],
    });
    renderApp("/admin/submissions/..%2F..%2Fmembers");
    expect(await screen.findByRole("heading", { name: "ページが見つかりません" })).toBeTruthy();
    // ナビの承認待ちの件数（#78）は、どの運営の画面でも読む。提出物の API は呼ばない
    expect(
      callsOf(fetchMock).filter((call) => call !== "GET /api/admin/submissions/count"),
    ).toEqual([]);
  });
});

describe("承認と非承認", () => {
  test("承認すると、読み込んだときの版を送り、結果を出して読み直す", async () => {
    const fetchMock = await openWith(
      [
        ok(detail()),
        ok(
          detail({
            status: "completed",
            grant: { entryId: "e1", points: 20, createdAt: "2026-12-12T00:00:00.000Z" },
          }),
        ),
      ],
      { [`POST /api/admin/progress/${P1}/approve`]: [approved] },
    );
    await userEvent.click(screen.getByRole("button", { name: /^承認する/ }));
    const result = await findResult("承認しました");
    expect(describedText(result)).toBe("桃 花子 さんの「自己紹介を書く」を承認しました（+20pt）。");
    expect(bodiesOf(fetchMock, "/approve")).toEqual([{ submissionRevision: 2 }]);
    expect(await screen.findByText(/承認済み/)).toBeTruthy();
  });

  test("見ていたあとにメンバーが直していたら（409 submission_changed）、理由を出して読み直し、新しい版で承認し直せる", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const newer = detail({
      submission: { ...detail().submission!, body: "直した内容", revision: 3 },
    });
    const fetchMock = await openWith([ok(detail()), ok(newer), ok(newer)], {
      [`POST /api/admin/progress/${P1}/approve`]: [
        () => Response.json({ ok: false, error: "submission_changed" }, { status: 409 }),
        approved,
      ],
    });
    await userEvent.click(screen.getByRole("button", { name: /^承認する/ }));
    const result = await findResult("承認できませんでした");
    expect(describedText(result)).toContain("メンバーが提出した内容を直しました");
    expect(await screen.findByText("直した内容")).toBeTruthy();

    await userEvent.click(screen.getByRole("button", { name: /^承認する/ }));
    await findResult("承認しました");
    expect(bodiesOf(fetchMock, "/approve")).toEqual([
      { submissionRevision: 2 },
      { submissionRevision: 3 },
    ]);
  });

  test("非承認は確認と理由の欄を出し、確定すると送って読み直す", async () => {
    const fetchMock = await openWith(
      [ok(detail()), ok(detail({ status: "released", submission: null }))],
      {
        [`POST /api/admin/progress/${P1}/reject`]: [
          () => Response.json({ ok: true, progressId: P1, status: "released" }),
        ],
      },
    );
    await userEvent.click(screen.getByRole("button", { name: /^非承認にする/ }));
    await userEvent.type(screen.getByLabelText(/メンバーに伝える理由/), "内容が足りません");
    await userEvent.click(screen.getByRole("button", { name: "非承認を確定する" }));
    await findResult("非承認にしました");
    expect(bodiesOf(fetchMock, "/reject")).toEqual([{ reason: "内容が足りません" }]);
    expect(await screen.findByText("この参加は取り消されています。")).toBeTruthy();
  });
});
