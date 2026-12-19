import {
  SUBMISSION_IMAGE_MAX_BYTES,
  SUBMISSION_IMAGE_TYPE_LABELS,
  SUBMISSION_IMAGE_TYPES,
  SUBMISSION_IMAGES_MAX,
  type SubmissionImage,
} from "@app/shared";
import { type RefObject, useState } from "react";
import { Button } from "./Button";
import { Field, describedBy } from "./FormField";
import { borderFor, inputClass } from "./formStyles";
import { formatImageSize, submissionImageUrl } from "./SubmissionImages";

// 提出する内容に添付する画像を選ぶ欄（#75 の PR 2）。タスク詳細の、参加中と、承認待ちで「内容を直す」を押したときの入力欄の下に出す。
// 添付してある画像（残すかを選べる）と、新しく選んだ画像を 1 つの一覧に並べ、1 枚ずつ取り消せる。
// 選んだときに、枚数・大きさ・種類を確かめ、合わないものは一覧に足さずにエラーで伝える。
// 種類はここでは申告された種類（file.type）で見る。中身の種類（先頭のバイト）は API が確かめ、合わなければ 400 で返す。
// ファイルを選んだあとも、取り消したあとも、フォーカスは画像を選ぶ欄にある。足した・足さなかった・取り消したことは、
// 常に置いてある読み上げ用の status の文を入れ替えて伝える（エラーの文は欄の aria-describedby にも結び付ける）

/** 送るときに使う、残す画像と新しい画像 */
export type ImageSelection = { keptIds: string[]; files: File[] };

const MAX_MB = SUBMISSION_IMAGE_MAX_BYTES / 1024 / 1024;
const TYPE_NAMES = SUBMISSION_IMAGE_TYPES.map((type) => SUBMISSION_IMAGE_TYPE_LABELS[type]).join(
  "・",
);
const HINT = `${TYPE_NAMES} の画像を${SUBMISSION_IMAGES_MAX}枚まで（1枚${MAX_MB}MBまで）添付できます。画像に埋め込まれた位置情報などはそのまま残ります。`;

const isAllowedType = (type: string) =>
  (SUBMISSION_IMAGE_TYPES as readonly string[]).includes(type);

/** 選んだファイルのうち、一覧に足すものと、足さなかった理由 */
function screenFiles(
  picked: readonly File[],
  room: number,
): { accepted: File[]; problems: string[] } {
  const accepted: File[] = [];
  const problems: string[] = [];
  let overflow = 0;
  for (const file of picked) {
    if (!isAllowedType(file.type)) {
      problems.push(`「${file.name}」は ${TYPE_NAMES} の画像ではないため、追加しませんでした。`);
    } else if (file.size === 0) {
      problems.push(`「${file.name}」は空のファイルのため、追加しませんでした。`);
    } else if (file.size > SUBMISSION_IMAGE_MAX_BYTES) {
      problems.push(`「${file.name}」は ${MAX_MB}MB を超えているため、追加しませんでした。`);
    } else if (accepted.length >= room) {
      overflow += 1;
    } else {
      accepted.push(file);
    }
  }
  if (overflow > 0) {
    problems.push(
      `画像は${SUBMISSION_IMAGES_MAX}枚まで添付できます。${overflow}枚は追加しませんでした。`,
    );
  }
  return { accepted, problems };
}

export function SubmissionImagePicker({
  id,
  existing,
  selection,
  error,
  busy,
  inputRef,
  onChange,
  onError,
}: {
  id: string;
  /** 画像を選ぶ欄。API が画像のエラーを返したときに、使う側からもフォーカスを移せるように受け取る */
  inputRef: RefObject<HTMLInputElement | null>;
  /** サーバーにある、添付してある画像（並びの順） */
  existing: readonly SubmissionImage[];
  selection: ImageSelection;
  error?: string;
  /** 送信中。選び直しと取り消しを受け付けない */
  busy: boolean;
  onChange: (next: ImageSelection) => void;
  onError: (message: string | undefined) => void;
}) {
  /** 読み上げ用の status に入れる文。選んだ・取り消したときに入れ替える */
  const [announcement, setAnnouncement] = useState("");
  const kept = selection.keptIds
    .map((keptId) => existing.find((image) => image.id === keptId))
    .filter((image): image is SubmissionImage => image !== undefined);
  const count = kept.length + selection.files.length;

  /** 一覧から 1 枚取り消す。押したボタンが消えるので、フォーカスを画像を選ぶ欄へ移す */
  function removeAt(next: ImageSelection, name: string) {
    if (busy) return;
    onChange(next);
    onError(undefined);
    setAnnouncement(`${name}を取り消しました。`);
    inputRef.current?.focus();
  }

  return (
    <div className="flex w-full flex-col gap-3">
      <Field id={id} label="画像を選ぶ" hint={HINT} error={error}>
        <input
          id={id}
          ref={inputRef}
          type="file"
          accept={SUBMISSION_IMAGE_TYPES.join(",")}
          multiple
          aria-disabled={busy}
          onChange={(e) => {
            const picked = Array.from(e.currentTarget.files ?? []);
            // 同じファイルをもう一度選んでも変更として届くよう、選んだ内容は一覧に移してから空にする
            e.currentTarget.value = "";
            if (busy || picked.length === 0) return;
            const { accepted, problems } = screenFiles(picked, SUBMISSION_IMAGES_MAX - count);
            onChange({ ...selection, files: [...selection.files, ...accepted] });
            onError(problems.length > 0 ? problems.join("") : undefined);
            setAnnouncement(
              [
                accepted.length > 0 ? `画像を${accepted.length}枚追加しました。` : "",
                ...problems,
              ].join(""),
            );
          }}
          // 送信中は Button と同じく薄く出し、押せないことを見た目でも伝える
          className={`${inputClass} ${borderFor(error)} aria-disabled:cursor-not-allowed aria-disabled:opacity-60`}
          {...describedBy(id, true, error)}
        />
      </Field>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {count > 0 && (
        <ul aria-label="添付する画像" className="flex w-full flex-col gap-2">
          {kept.map((image, i) => {
            const name = `添付済みの画像 ${i + 1}`;
            return (
              <li
                key={image.id}
                className="flex items-center gap-3 rounded-2xl bg-sand-50 px-3 py-2 text-sm"
              >
                {/* 名前の文で何の画像か伝えるので、小さな見本は読み上げない */}
                <img
                  src={submissionImageUrl(image.id)}
                  alt=""
                  loading="lazy"
                  className="size-10 shrink-0 rounded-2xl object-cover"
                />
                <span className="min-w-0 flex-1 break-all">
                  {name}（{SUBMISSION_IMAGE_TYPE_LABELS[image.contentType]}・
                  {formatImageSize(image.byteSize)}）
                </span>
                <Button
                  variant="text"
                  size="sm"
                  aria-disabled={busy}
                  onClick={() =>
                    removeAt(
                      {
                        ...selection,
                        keptIds: selection.keptIds.filter((keptId) => keptId !== image.id),
                      },
                      name,
                    )
                  }
                >
                  取り消す<span className="sr-only">（{name}）</span>
                </Button>
              </li>
            );
          })}
          {selection.files.map((file, i) => (
            // 同じ名前のファイルを 2 回選ぶこともあるので、位置も key に含める
            <li
              key={`${i}-${file.name}`}
              className="flex items-center gap-3 rounded-2xl bg-sand-50 px-3 py-2 text-sm"
            >
              <span className="min-w-0 flex-1 break-all">
                {file.name}（{formatImageSize(file.size)}）
              </span>
              <Button
                variant="text"
                size="sm"
                aria-disabled={busy}
                onClick={() =>
                  removeAt(
                    { ...selection, files: selection.files.filter((_, index) => index !== i) },
                    file.name,
                  )
                }
              >
                取り消す<span className="sr-only">（{file.name}）</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
