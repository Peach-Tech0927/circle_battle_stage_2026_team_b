import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vitest";
import { LoadMore } from "./LoadState";

// 「もっと見る」。読み込み中の知らせは、常に置いた status の中身だけを入れ替える

test("読み込み中でなくても status を置いておき、読み込み中 → 終わり → もう一度のあいだ同じ要素のまま中身だけを替える", () => {
  const props = { hasMore: true, error: null, onLoadMore: () => {} };
  const { rerender } = render(<LoadMore {...props} loading={false} />);
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("");

  rerender(<LoadMore {...props} loading />);
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("読み込み中…");
  // status の中に status を入れない
  expect(within(status).queryByRole("status")).toBeNull();

  rerender(<LoadMore {...props} loading={false} />);
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("");

  rerender(<LoadMore {...props} loading />);
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("読み込み中…");
});
