import { type ReactNode, useEffect, useId, useRef } from "react";
import { focusRing } from "./Button";
import { scrollBehavior } from "./FormField";
import { SessionExpired } from "./LoadState";
import { Notice } from "./Notice";
import { TextLink } from "./TextLink";

/** エラーの要約に並べる 1 件。押すとその項目の入力欄へ移る */
export type SummaryItem<N extends string> = { name: N; message: string };

/** フォームの送信の状態。ok に載せるもの（作ったものの名前や ID など）は、フォームごとに Ok で決める */
export type Submit<N extends string, Ok extends object = object> =
  | { status: "idle" }
  | { status: "loading" }
  | ({ status: "ok" } & Ok)
  // items は項目ごとのエラー（要約に出す）。項目に結び付かない失敗（通信の失敗など）では省く
  | { status: "error"; message: string; items?: SummaryItem<N>[] }
  /** ログインの期限が切れていた（401）。ほかの画面と同じく、ログインし直す案内を出す */
  | { status: "unauthorized" };

/**
 * フォームの送信の結果（成功・失敗）。結果が出るたびにここへフォーカスを移し、読み上げソフトにも伝える。
 * 失敗が 2 回続いて中身が同じでも、送信ボタンなどからフォーカスが移るので読み上げられる。
 * 失敗の中身は、項目ごとのエラーへのリンクの一覧（エラーの要約）。
 * ActionResult と同じく、読み上げはフォーカスの移動の 1 つだけにする（囲みを role="group" にして見出しを名前、本文を説明にし、中の Notice は live region にしない）。
 * タスクの作成（AdminTaskNewPage）と、お知らせの作成・編集（AdminNotificationFormPage）で使う
 */
export function SubmitResult<N extends string, Ok extends object>({
  submit,
  errors,
  onJump,
  successTitle,
  errorTitle,
  successBody,
}: {
  submit: Submit<N, Ok>;
  /** いま項目の下に出ているエラー。直した項目や隠れた項目のリンクは、要約からも外す（押しても移る先がないため） */
  errors: Partial<Record<N, string>>;
  /** 要約のリンクを押したとき。その項目の入力欄へフォーカスを移す */
  onJump: (name: N) => void;
  /** 成功の見出し（「タスクを作成しました」など） */
  successTitle: string;
  /** 失敗の見出し（「タスクを作成できませんでした」など） */
  errorTitle: string;
  /** 成功の本文。作ったものへのリンクなど */
  successBody: (ok: Ok) => ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const bodyId = useId();
  /** 結果の囲み。フォーカスを移す先で、見出しを名前、本文を説明にする */
  const boxProps = {
    ref: box,
    tabIndex: -1,
    role: "group",
    "aria-labelledby": titleId,
    "aria-describedby": bodyId,
    className: `rounded-2xl ${focusRing}`,
  } as const;

  useEffect(() => {
    if (submit.status === "idle" || submit.status === "loading") return;
    // 結果の表示はフォームより上にあるので、ページの先頭まで戻す。focus でのスクロールとぶつからないよう、focus では動かさない
    box.current?.focus({ preventScroll: true });
    window.scrollTo({ top: 0, behavior: scrollBehavior() });
  }, [submit]);

  if (submit.status === "ok") {
    return (
      <div {...boxProps}>
        <Notice kind="success" title={successTitle} live={false} titleId={titleId} bodyId={bodyId}>
          {successBody(submit)}
        </Notice>
      </div>
    );
  }
  if (submit.status === "unauthorized") {
    return (
      <div {...boxProps}>
        {/* ログインし直すとログイン状態を確かめ直すあいだ、このページごと外れるので、入力した内容は消える */}
        <SessionExpired live={false} titleId={titleId} bodyId={bodyId}>
          ログインし直すと、入力した内容は消えます。必要な内容は、先に控えてください。
        </SessionExpired>
      </div>
    );
  }
  if (submit.status === "error") {
    const items = (submit.items ?? []).filter((item) => errors[item.name]);
    return (
      <div {...boxProps}>
        <Notice kind="error" title={errorTitle} live={false} titleId={titleId} bodyId={bodyId}>
          <p>{submit.message}</p>
          {items.length > 0 && (
            <ul className="mt-2 list-disc pl-6">
              {items.map((item) => (
                <li key={item.name}>
                  {/* 押したらページ内の入力欄へ移るだけなので、URL と履歴は変えない */}
                  <TextLink
                    to={{ hash: item.name }}
                    onClick={(e) => {
                      e.preventDefault();
                      onJump(item.name);
                    }}
                  >
                    {item.message}
                  </TextLink>
                </li>
              ))}
            </ul>
          )}
        </Notice>
      </div>
    );
  }
  return null;
}
