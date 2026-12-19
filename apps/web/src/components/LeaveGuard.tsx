import { type RefObject, useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router";
import { ConfirmAction } from "./ConfirmAction";
import { focusPageTitle } from "./PageTitle";

/**
 * 保存していない入力があるまま、ほかのページへ移ろうとしたら止めて、消えてよいかを確かめる（#78）。
 * フォームの「戻る」のほか、ナビのリンクやブラウザの「戻る」「進む」でも出る。フォームの上のほうに 1 つ置く。
 * 止められるのはアプリの中の移動だけで、再読み込み・タブを閉じる・ログアウトは止めない
 */
export function LeaveGuard({
  dirty,
  allowRef,
}: {
  /** 保存していない入力があるか */
  dirty: boolean;
  /** 送信に成功して自分で次のページへ移るときなど、確かめずに移ってよければ、移る直前に true にする */
  allowRef?: RefObject<boolean>;
}) {
  /** 移ろうとしたときにフォーカスがあった要素（押したリンクなど）。やめたらここへ戻す */
  const [opener, setOpener] = useState<HTMLElement | null>(null);
  /** 出している確認の囲み */
  const confirmRef = useRef<HTMLDivElement>(null);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    // クエリや # だけの変化ではフォームが残るので、止めない
    if (!dirty || allowRef?.current || currentLocation.pathname === nextLocation.pathname) {
      return false;
    }
    const active = document.activeElement;
    // 確認を出したままもう一度移ろうとしたときは、確認の中にフォーカスがある。消える要素なので、前に覚えた戻り先を残す
    if (!confirmRef.current?.contains(active)) {
      setOpener(active instanceof HTMLElement && active !== document.body ? active : null);
    }
    return true;
  });

  // 確認を出しているあいだに送信が終わって、消える入力がなくなったら、移るのをやめて結果を見せる
  useEffect(() => {
    if (!dirty && blocker.state === "blocked") blocker.reset();
  }, [dirty, blocker]);

  if (!dirty || blocker.state !== "blocked") return null;
  return (
    <div ref={confirmRef}>
      <ConfirmAction
        // 確認を出したまま別のリンクを押したら作り直し、問いかけへフォーカスを移し直す
        key={blocker.location.key}
        question="入力した内容は保存されていません。ページを移ると消えますが、よろしいですか？"
        confirmLabel="内容を消して移る"
        cancelLabel="入力を続ける"
        opener={opener}
        onConfirm={() => blocker.proceed()}
        onCancel={() => {
          // ブラウザの「戻る」など、戻す先の要素がなければ、ページの見出しへ移す（フォーカスを body に落とさない）
          if (opener === null) focusPageTitle();
          blocker.reset();
        }}
      />
    </div>
  );
}
