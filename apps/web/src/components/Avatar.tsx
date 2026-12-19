import { useState } from "react";

// ユーザーのアイコン。名前のすぐ横に置く前提なので、画像は飾りとして扱い、読み上げでは名前だけを読ませる。
// GitHub のアイコンがない（avatarUrl が null）人と、画像を読み込めなかった人は、名前の 1 文字目を丸の中に出す。

type Size = "sm" | "md" | "lg";

const sizes: Record<Size, string> = {
  sm: "size-8 text-sm",
  md: "size-10 text-base",
  lg: "size-16 text-2xl",
};

export function Avatar({
  url,
  name,
  size = "sm",
}: {
  url: string | null;
  /** 画像がないときに 1 文字目を出すための名前 */
  name: string;
  size?: Size;
}) {
  // 読み込めなかった画像の URL。URL が変わったら（別の人・新しいアイコン）、もう一度画像を試す
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const base = `${sizes[size]} shrink-0 rounded-full ring-2 ring-white`;
  if (url && url !== failedUrl) {
    return (
      <img
        src={url}
        alt=""
        loading="lazy"
        onError={() => setFailedUrl(url)}
        className={`${base} bg-sand-100 object-cover`}
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${base} inline-flex items-center justify-center bg-pink-100 font-black text-pink-800`}
    >
      {/* サロゲートペアの文字（絵文字など）を半分に切らないよう、文字単位で取り出す */}
      {Array.from(name)[0]?.toUpperCase() ?? "?"}
    </span>
  );
}
