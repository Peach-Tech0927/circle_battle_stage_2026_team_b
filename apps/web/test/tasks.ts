import type { MemberTask, MemberTaskDetail } from "@app/shared";
import { type Handler, mockApi, UNREAD_COUNT_KEY } from "./fake-api";

// タスクの画面のテストで使う、API の応答の見本と、応答を順に返す道具

/** テストで使うタスクの ID。本番と同じく UUID の形にする */
export const T1 = "00000000-0000-4000-8000-0000000000a1";
export const T2 = "00000000-0000-4000-8000-0000000000a2";

/** メンバー向けのタスク 1 件。各テストでは必要な項目だけを上書きする */
export function memberTask(overrides: Partial<MemberTask> = {}): MemberTask {
  return {
    id: T1,
    title: "部室の掃除",
    description: "机と床をきれいにする",
    rewardPoints: 10,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    status: "open",
    capacity: null,
    closesAt: null,
    type: "contribution",
    submissionMethod: "discord",
    participantCount: 0,
    recruitmentStatus: "open",
    closedReasons: [],
    myProgress: null,
    ...overrides,
  };
}

/**
 * タスクの詳細（GET /api/tasks/:taskId）の応答。一覧の 1 件に、運営に外された参加の知らせ（adminRelease）と差し戻しの知らせ（adminReturn）、
 * 承認の取り消しの日時（approvalReversedAt）、本人の提出物（submission、#75）、クイズ（quiz・ownQuiz、#75）を足したもの。既定はどれもなし（null・false）
 */
export function taskDetail(overrides: Partial<MemberTaskDetail> = {}): MemberTaskDetail {
  const {
    adminRelease = null,
    adminReturn = null,
    approvalReversedAt = null,
    submission = null,
    quiz = null,
    ownQuiz = false,
    ...task
  } = overrides;
  return {
    ...memberTask(task),
    adminRelease,
    adminReturn,
    approvalReversedAt,
    submission,
    quiz,
    ownQuiz,
  };
}

/** 自分の進捗。参加・判定依頼などの API の応答と、一覧・詳細の myProgress に使う */
export function myProgress(status: "in_progress" | "submitted" | "completed" = "in_progress") {
  return {
    id: "p1",
    taskId: T1,
    status,
    releasedReason: null,
    createdAt: "2026-12-02T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
  } as const;
}

/**
 * mockApi の上に、同じ API が呼ばれるたびに、用意した応答を順に返す仕組みを載せる。
 * 用意した数より多く呼ばれたら、テストが気づけるよう例外にする
 */
export function mockApiInOrder(routes: Record<string, Handler[]>) {
  const handlers: Record<string, Handler> = {};
  for (const [key, queue] of Object.entries(routes)) {
    handlers[key] = (url) => {
      const next = queue.shift();
      if (!next) throw new Error(`テストで用意した数より多く呼ばれました: ${key}`);
      return next(url);
    };
  }
  return mockApi(handlers);
}

/** fetch の呼び出しを「メソッド パス」の形で並べる。どのページでも呼ばれるログイン状態の確認と、ベルの未読の件数は除く */
export function callsOf(fetchMock: ReturnType<typeof mockApi>): string[] {
  return fetchMock.mock.calls
    .map(([input, init]) => {
      const url = new URL(input instanceof Request ? input.url : String(input), "http://localhost");
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      return `${method} ${url.pathname}`;
    })
    .filter((call) => call !== "GET /api/auth/me" && call !== UNREAD_COUNT_KEY);
}
