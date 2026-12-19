import { render } from "@testing-library/react";
import { expect, test } from "vitest";
import { Points } from "./Points";

// 見える文字（「120pt」）は読み上げから隠し、読み上げ用の文（「120ポイント」）を隣に置く

test("見える文字は aria-hidden で、読み上げ用の文を隣に置く", () => {
  const { container } = render(<Points value={120} />);
  const [visible, speech] = Array.from(container.children);
  expect(visible?.textContent).toBe("120pt");
  expect(visible?.getAttribute("aria-hidden")).toBe("true");
  expect(speech?.textContent).toBe("120ポイント");
  // 読み上げ用の文を aria-hidden の中に入れると読まれなくなるので、兄弟として置く
  expect(speech?.getAttribute("aria-hidden")).toBeNull();
  expect(visible?.contains(speech ?? null)).toBe(false);
});

test("signed なら符号を付けて出し、読み上げでは言葉にする", () => {
  const { container } = render(
    <>
      <Points value={10} signed />
      <Points value={-10} signed />
    </>,
  );
  expect(container.textContent).toBe("+10ptプラス10ポイント-10ptマイナス10ポイント");
});
