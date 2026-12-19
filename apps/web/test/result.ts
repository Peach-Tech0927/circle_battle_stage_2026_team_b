import { screen, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";

// 操作の結果の囲み（ActionResult、タスク作成の SubmitResult）を確かめる道具。
// 結果は live region ではなく、フォーカスを移す role="group" の囲みで伝える（見出しが名前、本文が説明）。

/** aria-describedby が指す要素の文を、空白でつないで返す */
export function describedText(el: Element): string {
  return (el.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter(Boolean)
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join(" ");
}

/**
 * 結果の囲みを、結果の見出し（囲みの名前）で探す。
 * 囲みにフォーカスが移っていることと、中に live region（alert・status）がないこと（二重に読まれない）も確かめる
 */
export async function findResult(title: string | RegExp): Promise<HTMLElement> {
  const group = await screen.findByRole("group", { name: title });
  await waitFor(() => expect(document.activeElement).toBe(group));
  expect(within(group).queryByRole("alert")).toBeNull();
  expect(within(group).queryByRole("status")).toBeNull();
  return group;
}
