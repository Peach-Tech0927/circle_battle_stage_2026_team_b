import { useMatch } from "react-router";
import { ButtonLink } from "../components/Button";
import { PageTitle } from "../components/PageTitle";

export function NotFoundPage() {
  // 運営画面の中で見つからなかったときは、運営画面のホームへ戻す（メンバー画面へ放り出さない）
  const inAdmin = useMatch("/admin/*") !== null;
  return (
    <>
      <PageTitle title="ページが見つかりません">
        URL が間違っているか、ページが移動した可能性があります。
      </PageTitle>
      <div>
        <ButtonLink to={inAdmin ? "/admin" : "/"} variant="outline">
          {inAdmin ? "運営画面のホームへ戻る" : "ホームへ戻る"}
        </ButtonLink>
      </div>
    </>
  );
}
