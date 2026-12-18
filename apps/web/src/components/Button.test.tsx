import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vitest";
import { Button } from "./Button";

test("押すと onClick が呼ばれる", async () => {
  const onClick = vi.fn();
  render(<Button onClick={onClick}>保存</Button>);

  await userEvent.click(screen.getByRole("button", { name: "保存" }));
  expect(onClick).toHaveBeenCalledTimes(1);
});

test("type を指定しなければ type=button になる（フォームの中でも勝手に送信しない）", () => {
  render(<Button>保存</Button>);
  expect(screen.getByRole("button", { name: "保存" }).getAttribute("type")).toBe("button");
});
