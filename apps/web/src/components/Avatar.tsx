// ユーザーのアイコン。名前のすぐ横に置く前提なので、画像は飾りとして扱い、読み上げでは名前だけを読ませる。
// GitHub のアイコンがない（avatarUrl が null）人は、名前の 1 文字目を丸の中に出す。

type Size = "sm" | "lg";

const sizes: Record<Size, string> = {
  sm: "size-8 text-oln-14B-100",
  lg: "size-16 text-std-24B-150",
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
  const base = `${sizes[size]} shrink-0 rounded-full`;
  if (url) {
    return (
      <img src={url} alt="" loading="lazy" className={`${base} bg-solid-gray-50 object-cover`} />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={`${base} inline-flex items-center justify-center border border-key-300 bg-key-100 text-key-1200`}
    >
      {/* サロゲートペアの文字（絵文字など）を半分に切らないよう、文字単位で取り出す */}
      {Array.from(name)[0]?.toUpperCase() ?? "?"}
    </span>
  );
}
