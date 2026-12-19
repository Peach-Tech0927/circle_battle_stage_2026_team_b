import { render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Notice } from "./Notice";

test("エラーは alert として、見出しと本文を出す", () => {
  render(
    <Notice kind="error" title="保存できませんでした">
      もう一度お試しください
    </Notice>,
  );
  const alert = screen.getByRole("alert");
  expect(alert.textContent).toContain("保存できませんでした");
  expect(alert.textContent).toContain("もう一度お試しください");
});

test("成功は status として出す", () => {
  render(<Notice kind="success" title="保存しました" />);
  expect(screen.getByRole("status").textContent).toBe("保存しました");
});

test("live={false} なら role を付けず、見出しと本文に id を付けられる", () => {
  render(
    <Notice kind="error" title="保存できませんでした" live={false} titleId="t" bodyId="b">
      もう一度お試しください
    </Notice>,
  );
  expect(screen.queryByRole("alert")).toBeNull();
  expect(document.getElementById("t")?.textContent).toBe("保存できませんでした");
  expect(document.getElementById("b")?.textContent).toBe("もう一度お試しください");
});
