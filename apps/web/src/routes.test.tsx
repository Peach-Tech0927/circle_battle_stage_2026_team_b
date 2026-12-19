import { render } from "@testing-library/react";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { expect, test, vi } from "vitest";
import { routes } from "./routes";

test("描画中の例外を、ルーターの画面に出さずに投げ直す（例外の中身を利用者に見せない）", () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const Broken = () => {
    throw new Error("内部の詳しい事情");
  };
  const router = createMemoryRouter([{ ...routes[0]!, index: false, element: <Broken /> }]);
  expect(() => render(<RouterProvider router={router} />)).toThrow("内部の詳しい事情");
  expect(document.body.textContent).not.toContain("内部の詳しい事情");
});
