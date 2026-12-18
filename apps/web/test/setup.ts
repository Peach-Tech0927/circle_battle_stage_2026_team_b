import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// Vitest の globals を使っていないので、Testing Library の後片付けが自動では走らない。
// テストごとに画面を消し、前のテストの表示が残らないようにする。
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// jsdom には画面のスクロールがなく、呼ぶとエラーを出すので、何もしない関数にしておく
window.scrollTo = () => {};
