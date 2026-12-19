import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { deferred } from "../test/fake-api";
import { UnauthorizedError } from "./api";
import { POLL_INTERVAL_MS, usePolling } from "./usePolling";

// 数秒おきの読み直し。タイマーは偽物にして、時間を進めて確かめる。

let visibility: DocumentVisibilityState = "visible";

beforeEach(() => {
  vi.useFakeTimers();
  visibility = "visible";
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
});

afterEach(() => {
  // setup.ts は本物のタイマーに戻さないので、ここで戻す
  vi.useRealTimers();
});

/** タブを裏に回す・表に戻す */
function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** 届いた応答の反映を待つ */
async function flush() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

test("開いたらすぐ読み、5 秒おきに読み直す。読み直しのあいだも前の内容を出したまま", async () => {
  let n = 0;
  const pending: ReturnType<typeof deferred<number>>[] = [];
  const fetcher = vi.fn(() => {
    n += 1;
    const d = deferred<number>();
    pending.push(d);
    return d.promise;
  });
  const { result } = renderHook(() => usePolling(fetcher));
  expect(result.current.state.status).toBe("loading");

  pending[0]!.resolve(1);
  await flush();
  expect(result.current.state).toEqual({ status: "ok", data: 1 });

  await advance(POLL_INTERVAL_MS - 1);
  expect(n).toBe(1);
  await advance(1);
  expect(n).toBe(2);
  // 2 回目の応答を待つあいだも、読み込み中には戻らない
  expect(result.current.state).toEqual({ status: "ok", data: 1 });
  pending[1]!.resolve(2);
  await flush();
  expect(result.current.state).toEqual({ status: "ok", data: 2 });
});

test("タブが裏のあいだは読み直さず、表に戻ったらすぐ読む", async () => {
  const fetcher = vi.fn(async () => 1);
  renderHook(() => usePolling(fetcher));
  await flush();
  expect(fetcher).toHaveBeenCalledTimes(1);

  setVisibility("hidden");
  await advance(POLL_INTERVAL_MS * 3);
  expect(fetcher).toHaveBeenCalledTimes(1);

  setVisibility("visible");
  await flush();
  expect(fetcher).toHaveBeenCalledTimes(2);
  // 戻ったあとは、また 5 秒おきに読む
  await advance(POLL_INTERVAL_MS);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test("refresh より前に始めた読み込みの応答は、あとから届いても捨てる", async () => {
  const pending: ReturnType<typeof deferred<string>>[] = [];
  const fetcher = vi.fn(() => {
    const d = deferred<string>();
    pending.push(d);
    return d.promise;
  });
  const onUpdate = vi.fn();
  const { result } = renderHook(() => usePolling(fetcher, { onUpdate }));
  pending[0]!.resolve("最初");
  await flush();

  // 5 秒後の読み直しが応答を待っているあいだに、操作が終わって refresh した
  await advance(POLL_INTERVAL_MS);
  act(() => result.current.refresh());
  expect(fetcher).toHaveBeenCalledTimes(3);
  pending[2]!.resolve("操作のあと");
  await flush();
  pending[1]!.resolve("操作の前");
  await flush();

  expect(result.current.state).toEqual({ status: "ok", data: "操作のあと" });
  expect(onUpdate.mock.calls.map(([data]) => data)).toEqual(["最初", "操作のあと"]);
});

test("一度読めたあとに失敗しても、前の内容を出したままにする。最初の失敗はエラーにする", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  let fail = true;
  const fetcher = vi.fn(async () => {
    if (fail) throw new Error("通信の失敗");
    return "読めた";
  });
  const { result } = renderHook(() => usePolling(fetcher));
  await flush();
  expect(result.current.state).toEqual({ status: "error", reason: "failed" });

  // 失敗しても次の回は読む
  fail = false;
  await advance(POLL_INTERVAL_MS);
  expect(result.current.state).toEqual({ status: "ok", data: "読めた" });

  fail = true;
  await advance(POLL_INTERVAL_MS);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(result.current.state).toEqual({ status: "ok", data: "読めた" });
  // 前の内容を出しているあいだの失敗は、failure で分かる。次に読めたら消える
  expect(result.current.failure).toBe("failed");
  fail = false;
  await advance(POLL_INTERVAL_MS);
  expect(result.current.failure).toBeNull();
});

test("401 なら次の回を予約しない。タブが戻ったら、また読む", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const fetcher = vi.fn(async (): Promise<number> => {
    throw new UnauthorizedError();
  });
  const { result } = renderHook(() => usePolling(fetcher));
  await flush();
  expect(result.current.state).toEqual({ status: "error", reason: "unauthorized" });
  await advance(POLL_INTERVAL_MS * 2);
  expect(fetcher).toHaveBeenCalledTimes(1);

  setVisibility("hidden");
  setVisibility("visible");
  await flush();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test("fetcher が変わったら、前の結果を読み込み中として扱い、前の fetcher の遅れた応答は捨てる", async () => {
  const first = deferred<string>();
  const second = deferred<string>();
  const fetchA = vi.fn(() => first.promise);
  const fetchB = vi.fn(() => second.promise);
  const { result, rerender } = renderHook(({ fetcher }) => usePolling(fetcher), {
    initialProps: { fetcher: fetchA },
  });

  rerender({ fetcher: fetchB });
  expect(fetchB).toHaveBeenCalledTimes(1);
  first.resolve("A");
  await flush();
  expect(result.current.state.status).toBe("loading");

  second.resolve("B");
  await flush();
  expect(result.current.state).toEqual({ status: "ok", data: "B" });
});

test("画面を離れたら読み直しを止める", async () => {
  const fetcher = vi.fn(async () => 1);
  const { unmount } = renderHook(() => usePolling(fetcher));
  await flush();
  unmount();
  await advance(POLL_INTERVAL_MS * 3);
  setVisibility("visible");
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test("onUpdate の中で例外が起きても、読み込みの失敗にはせず、内容を出して次の回も読む", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const fetcher = vi.fn(async () => "読めた");
  const onUpdate = vi.fn(() => {
    throw new Error("画面側の不具合");
  });
  const { result } = renderHook(() => usePolling(fetcher, { onUpdate }));
  await flush();

  expect(onUpdate).toHaveBeenCalledTimes(1);
  expect(result.current.state).toEqual({ status: "ok", data: "読めた" });
  expect(result.current.failure).toBeNull();
  expect(errors.mock.calls.map(([message]) => message)).not.toContain("読み直しに失敗しました");

  await advance(POLL_INTERVAL_MS);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(onUpdate).toHaveBeenCalledTimes(2);
  expect(result.current.state).toEqual({ status: "ok", data: "読めた" });
});

test("最初の読み込みに失敗したあとの refresh は、応答が来るまで読み込み中に戻す。読めたあとの refresh は前の内容のまま", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const pending: ReturnType<typeof deferred<string>>[] = [];
  let calls = 0;
  const fetcher = vi.fn(() => {
    calls += 1;
    if (calls === 1) return Promise.reject(new Error("通信の失敗"));
    const d = deferred<string>();
    pending.push(d);
    return d.promise;
  });
  const { result } = renderHook(() => usePolling(fetcher));
  await flush();
  expect(result.current.state).toEqual({ status: "error", reason: "failed" });

  act(() => result.current.refresh());
  expect(result.current.state.status).toBe("loading");
  pending[0]!.resolve("読めた");
  await flush();
  expect(result.current.state).toEqual({ status: "ok", data: "読めた" });

  act(() => result.current.refresh());
  expect(result.current.state).toEqual({ status: "ok", data: "読めた" });
  pending[1]!.resolve("また読めた");
  await flush();
  expect(result.current.state).toEqual({ status: "ok", data: "また読めた" });
});
