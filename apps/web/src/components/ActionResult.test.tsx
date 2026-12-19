import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router";
import { expect, test } from "vitest";
import { mockApi } from "../../test/fake-api";
import { describedText, findResult } from "../../test/result";
import { AuthProvider } from "../auth";
import { ActionResult, type ActionResultValue } from "./ActionResult";

// 操作の結果の表示。読み上げはフォーカスの移動の 1 つだけにする（live region を重ねない）

function Wrapper({ children }: { children: ReactNode }) {
  // 401 の案内（SessionExpired）がログイン状態を使うので、AuthProvider の中に置く
  return (
    <MemoryRouter>
      <AuthProvider>{children}</AuthProvider>
    </MemoryRouter>
  );
}

function renderResult(result: ActionResultValue | null) {
  mockApi({});
  return render(<ActionResult result={result} />, { wrapper: Wrapper });
}

test("結果がなければ何も出さない", () => {
  renderResult(null);
  expect(screen.queryByRole("group")).toBeNull();
});

test("結果が出たら囲みにフォーカスを移し、見出しを名前、本文を説明にする。中に live region は置かない", async () => {
  renderResult({ kind: "success", title: "承認しました", message: "桃 花子 さんを承認しました。" });
  // findResult が、フォーカスと、中に alert・status がないことを確かめる
  const group = await findResult("承認しました");
  expect(describedText(group)).toBe("桃 花子 さんを承認しました。");
});

test("エラーも同じく、alert にはせずフォーカスの移動で伝える", async () => {
  renderResult({ kind: "error", title: "承認できませんでした", message: "処理に失敗しました。" });
  const group = await findResult("承認できませんでした");
  expect(describedText(group)).toBe("処理に失敗しました。");
  expect(screen.queryByRole("alert")).toBeNull();
});

test("本文のない結果では、説明を付けない", async () => {
  renderResult({ kind: "success", title: "辞退しました" });
  const group = await findResult("辞退しました");
  expect(group.getAttribute("aria-describedby")).toBeNull();
});

test("401 のときは、ログインし直す案内を、同じく名前と説明の付いた囲みで出す", async () => {
  renderResult({ kind: "unauthorized" });
  const group = await findResult("ログインの期限が切れました");
  expect(describedText(group)).toBe("ログインし直してください。");
  expect(screen.getByRole("button", { name: "ログインし直す" })).toBeTruthy();
});
