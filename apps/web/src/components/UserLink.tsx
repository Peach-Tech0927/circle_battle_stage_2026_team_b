import type { PublicUser } from "@app/shared";
import { Link } from "react-router";
import { displayName } from "../format";
import { Avatar } from "./Avatar";
import { focusRing } from "./Button";

/**
 * アイコンと名前。名前はそのユーザーのページ（/users/:id）へのリンクにする。
 * 一覧の中に何度も出るので、下線は乗せたときだけにし、太字でリンクだと分かるようにする
 */
export function UserLink({ user }: { user: PublicUser }) {
  const name = displayName(user);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Avatar url={user.avatarUrl} name={name} />
      <Link
        to={`/users/${encodeURIComponent(user.id)}`}
        className={`min-w-0 rounded-sm font-bold break-all text-ink underline-offset-4 hover:text-pink-700 hover:underline ${focusRing}`}
      >
        {name}
      </Link>
    </span>
  );
}
