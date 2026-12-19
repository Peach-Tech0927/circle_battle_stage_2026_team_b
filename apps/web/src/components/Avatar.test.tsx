import { fireEvent, render, screen } from "@testing-library/react";
import { expect, test } from "vitest";
import { Avatar } from "./Avatar";

// アイコンの画像を読み込めなかったら、画像がない人と同じく名前の 1 文字目を出す

test("画像を読み込めなければ頭文字に切り替え、URL が変わったら画像をもう一度試す", () => {
  const { rerender } = render(<Avatar url="https://example.com/broken.png" name="桃 太郎" />);
  // 名前のすぐ横に置く飾りの画像なので alt は空（役割は presentation）
  const img = screen.getByRole("presentation");
  expect(img.getAttribute("src")).toBe("https://example.com/broken.png");

  fireEvent.error(img);
  expect(screen.queryByRole("presentation")).toBeNull();
  expect(screen.getByText("桃")).toBeTruthy();

  rerender(<Avatar url="https://example.com/new.png" name="桃 太郎" />);
  expect(screen.getByRole("presentation").getAttribute("src")).toBe("https://example.com/new.png");
});
