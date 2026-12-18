import type { PublicUser } from "@app/shared";
import { displayName } from "../format";
import { Avatar } from "./Avatar";
import { TextLink } from "./TextLink";

/** アイコンと名前。名前はそのユーザーのページ（/users/:id）へのリンクにする */
export function UserLink({ user }: { user: PublicUser }) {
  const name = displayName(user);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <Avatar url={user.avatarUrl} name={name} />
      <TextLink to={`/users/${encodeURIComponent(user.id)}`} className="min-w-0 break-all">
        {name}
      </TextLink>
    </span>
  );
}
