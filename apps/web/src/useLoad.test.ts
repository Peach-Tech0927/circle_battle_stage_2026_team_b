import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { deferred } from "../test/fake-api";
import { useLoad } from "./useLoad";

// 画面を開いたときの読み込み。version だけを変えた読み直しと、load・retry での読み直しの違いを確かめる。

/** 呼ぶたびに止めた応答を返す読み込み。返す・失敗させるのはテストから行う */
function controlledLoad() {
  const calls: { resolve: (value: string) => void; reject: (e: unknown) => void }[] = [];
  const load = vi.fn(
    () =>
      new Promise<string>((resolve, reject) => {
        calls.push({ resolve, reject });
      }),
  );
  return { load, calls };
}

test("version だけを変えた読み直しのあいだは、前に読めた内容を出したまま。読めたら新しい内容に替える", async () => {
  const { load, calls } = controlledLoad();
  const { result, rerender } = renderHook(({ version }) => useLoad(load, version), {
    initialProps: { version: 0 },
  });
  expect(result.current.state.status).toBe("loading");
  await act(async () => calls[0]!.resolve("1 回目"));
  expect(result.current.state).toEqual({ status: "ok", data: "1 回目" });

  rerender({ version: 1 });
  expect(load).toHaveBeenCalledTimes(2);
  expect(result.current.state).toEqual({ status: "ok", data: "1 回目" });

  await act(async () => calls[1]!.resolve("2 回目"));
  expect(result.current.state).toEqual({ status: "ok", data: "2 回目" });
});

test("version だけを変えた読み直しに失敗したら、前に読めた内容を残す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { load, calls } = controlledLoad();
  const { result, rerender } = renderHook(({ version }) => useLoad(load, version), {
    initialProps: { version: 0 },
  });
  await act(async () => calls[0]!.resolve("1 回目"));

  rerender({ version: 1 });
  await act(async () => calls[1]!.reject(new Error("通信の失敗")));
  expect(result.current.state).toEqual({ status: "ok", data: "1 回目" });

  // 次の読み直しが読めれば、新しい内容に替わる
  rerender({ version: 2 });
  await act(async () => calls[2]!.resolve("3 回目"));
  expect(result.current.state).toEqual({ status: "ok", data: "3 回目" });
});

test("まだ読めていないときに version が変わったら、今までどおり読み込み中にする", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { load, calls } = controlledLoad();
  const { result, rerender } = renderHook(({ version }) => useLoad(load, version), {
    initialProps: { version: 0 },
  });
  await act(async () => calls[0]!.reject(new Error("通信の失敗")));
  expect(result.current.state).toEqual({ status: "error", reason: "failed" });

  rerender({ version: 1 });
  expect(result.current.state.status).toBe("loading");
});

test("load が変わったとき・retry のときは、今までどおり読み込み中に戻す", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const first = controlledLoad();
  const second = controlledLoad();
  const { result, rerender } = renderHook(({ load }) => useLoad(load), {
    initialProps: { load: first.load },
  });
  await act(async () => first.calls[0]!.resolve("A"));
  expect(result.current.state).toEqual({ status: "ok", data: "A" });

  // load を替えた（ランキングの期間を切り替えたなど）。前の内容は出さない
  rerender({ load: second.load });
  expect(result.current.state.status).toBe("loading");
  await act(async () => second.calls[0]!.reject(new Error("通信の失敗")));
  expect(result.current.state).toEqual({ status: "error", reason: "failed" });

  act(() => result.current.retry());
  expect(result.current.state.status).toBe("loading");
  await act(async () => second.calls[1]!.resolve("B"));
  await waitFor(() => expect(result.current.state).toEqual({ status: "ok", data: "B" }));
});

test("version を変えたあとに前の読み込みの応答が遅れて届いても、使わない", async () => {
  const late = deferred<string>();
  const next = deferred<string>();
  const load = vi.fn().mockReturnValueOnce(late.promise).mockReturnValueOnce(next.promise);
  const { result, rerender } = renderHook(({ version }) => useLoad(load, version), {
    initialProps: { version: 0 },
  });
  rerender({ version: 1 });
  await act(async () => next.resolve("新しい"));
  await act(async () => late.resolve("古い"));
  expect(result.current.state).toEqual({ status: "ok", data: "新しい" });
});
