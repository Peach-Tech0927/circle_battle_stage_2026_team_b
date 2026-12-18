import { act, render, screen } from "@testing-library/react";
import { useState } from "react";
import { MemoryRouter, type NavigateFunction, Route, Routes, useNavigate } from "react-router";
import { expect, test } from "vitest";
import { PageTitle } from "./PageTitle";

// 見出しへのフォーカスは、ページを移動したとき（URL のパスが変わったとき）だけ動かす

let navigate: NavigateFunction = () => {};
let setLoaded: (loaded: boolean) => void = () => {};

/** 読み込みが終わると見出しが変わるページ（ユーザーのページと同じ形） */
function LoadingPage() {
  const [loaded, set] = useState(false);
  setLoaded = set;
  return <PageTitle title={loaded ? "桃 太郎 さんのページ" : "ユーザーのページ"} />;
}

function Capture() {
  navigate = useNavigate();
  return null;
}

function renderAt(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <Capture />
      <Routes>
        <Route path="/users/:userId" element={<LoadingPage />} />
        <Route path="/ranking" element={<PageTitle title="ランキング" />} />
      </Routes>
    </MemoryRouter>,
  );
}

const heading = (name: string) => screen.getByRole("heading", { level: 1, name });

test("アプリを開いた直後は、見出しにフォーカスを移さない。読み込み後に見出しが変わっても移さない", () => {
  renderAt("/users/u1");
  expect(document.activeElement).toBe(document.body);
  act(() => setLoaded(true));
  expect(heading("桃 太郎 さんのページ")).toBeTruthy();
  expect(document.activeElement).toBe(document.body);
  expect(document.title).toContain("桃 太郎 さんのページ");
});

test("別のページへ移ったら見出しにフォーカスを移し、そのページで見出しが変わっても動かさない", async () => {
  renderAt("/ranking");
  await act(() => navigate("/users/u1"));
  expect(document.activeElement).toBe(heading("ユーザーのページ"));

  // 読み込みが終わって見出しが変わる。フォーカスは見出しにあるままで、ほかへ移さない
  const other = document.createElement("button");
  document.body.append(other);
  other.focus();
  act(() => setLoaded(true));
  expect(document.activeElement).toBe(other);
  other.remove();
});

test("クエリだけが変わったとき（ランキングの期間のタブ）は、フォーカスを動かさない", async () => {
  renderAt("/ranking");
  await act(() => navigate("/users/u1"));
  await act(() => navigate("/ranking"));
  expect(document.activeElement).toBe(heading("ランキング"));

  const tab = document.createElement("button");
  document.body.append(tab);
  tab.focus();
  await act(() => navigate("/ranking?period=total"));
  expect(document.activeElement).toBe(tab);
  tab.remove();
});
