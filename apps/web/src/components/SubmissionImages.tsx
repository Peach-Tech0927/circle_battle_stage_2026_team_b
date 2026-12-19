import type { SubmissionImage } from "@app/shared";
import { focusRing } from "./Button";

// 提出物に添付した画像（#75 の PR 2）の表示。本人のタスク詳細（承認待ち・完了）と、運営の提出物の詳細の画面で使う。
// 画像は API（GET /api/submission-images/:id）が本人と運営にだけ返す。URL は応答の ID から組み立てる
// （Content-Security-Policy は img-src 'self' のままで読める）。押すと新しいタブで元の大きさを開く

/** 画像の URL。ID は API の応答に入っていた値（DB の UUID）だけを渡す */
export function submissionImageUrl(imageId: string): string {
  return `/api/submission-images/${encodeURIComponent(imageId)}`;
}

/** 画像の大きさの表示（1MB 未満は KB、それ以上は MB を小数 1 桁まで） */
export function formatImageSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))}KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)}MB`;
}

/**
 * 画像を並べる。label は一覧と代わりの文の名前（「提出した画像」「提出された画像」）。
 * 代わりの文は、何枚目か・全部で何枚かを伝える（画像の中身は分からないため）
 */
export function SubmissionImages({
  images,
  label,
}: {
  images: readonly SubmissionImage[];
  label: string;
}) {
  if (images.length === 0) return null;
  return (
    <ul aria-label={label} className="grid w-full grid-cols-2 gap-2 sm:grid-cols-3">
      {images.map((image, i) => {
        const url = submissionImageUrl(image.id);
        return (
          <li key={image.id}>
            <a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              className={`block overflow-hidden rounded-2xl bg-sand-50 ${focusRing}`}
            >
              <img
                src={url}
                alt={`${label} ${i + 1}枚目（全${images.length}枚）`}
                loading="lazy"
                className="aspect-square w-full object-cover"
              />
              <span className="sr-only">（新しいタブで元の大きさを開きます）</span>
            </a>
          </li>
        );
      })}
    </ul>
  );
}
