import type { PublicUser } from "@app/shared";
import { Link, useLocation } from "react-router";
import { displayName } from "../format";
import { Avatar } from "./Avatar";
import { focusRing } from "./Button";

/**
 * アイコンと名前。名前はそのユーザーのページ（/users/:id）へのリンクにする。
 * 一覧の中に何度も出るので、下線は乗せたときだけにし、太字でリンクだと分かるようにする。
 * ユーザーのページはメンバー画面にあるので、運営の画面から移るときは、戻り先（adminFrom）を渡す（UserPage が戻るリンクを出す）
 */
export function UserLink({ user }: { user: PublicUser }) {
  const name = displayName(user);
  const { pathname } = useLocation();
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Avatar url={user.avatarUrl} name={name} />
      <Link
        to={`/users/${encodeURIComponent(user.id)}`}
        state={pathname.startsWith("/admin/") ? { adminFrom: pathname } : undefined}
        className={`min-w-0 rounded-sm font-bold break-all text-ink underline-offset-4 hover:text-pink-700 hover:underline ${focusRing}`}
      >
        {name}
      </Link>
    </span>
  );
}
