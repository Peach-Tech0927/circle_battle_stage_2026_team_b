import { type RouteObject, useRouteError } from "react-router";
import { App } from "./App";
import { AuthProvider } from "./auth";

/**
 * 描画中の例外を、ルーターより外へそのまま投げ直す。
 * 何も指定しないと、react-router が例外の中身（スタックトレース）を画面に出してしまうため
 */
function RethrowError(): never {
  throw useRouteError();
}

/**
 * ルーター（createBrowserRouter）に渡すルート。ページの一覧は App.tsx の <Routes> にあり、ここでは全部の URL を App に渡すだけ。
 * <BrowserRouter> を使わないのは、入力の途中の移動を止める useBlocker（LeaveGuard）が、この形のルーターでしか動かないため
 */
export const routes: RouteObject[] = [
  {
    path: "*",
    element: (
      <AuthProvider>
        <App />
      </AuthProvider>
    ),
    errorElement: <RethrowError />,
  },
];
