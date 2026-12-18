import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";
import { resetPageTitleForTest } from "../src/components/PageTitle";

// Vitest の globals を使っていないので、Testing Library の後片付けが自動では走らない。
// テストごとに画面を消し、前のテストの表示が残らないようにする。
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  // 見出しへのフォーカスは「直前のページ」で決まるので、テストごとにアプリを開き直した状態にする
  resetPageTitleForTest();
});

// jsdom には画面のスクロールがなく、呼ぶとエラーを出すので、何もしない関数にしておく
window.scrollTo = () => {};
