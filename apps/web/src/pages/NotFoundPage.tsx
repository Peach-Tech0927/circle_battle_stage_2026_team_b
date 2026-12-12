import { ButtonLink } from "../components/Button";
import { PageTitle } from "../components/PageTitle";

export function NotFoundPage() {
  return (
    <>
      <PageTitle title="ページが見つかりません">
        URL が間違っているか、ページが移動した可能性があります。
      </PageTitle>
      <div>
        <ButtonLink to="/" variant="outline">
          ホームへ戻る
        </ButtonLink>
      </div>
    </>
  );
}
