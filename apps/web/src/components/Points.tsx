import { formatPoints, formatSignedPoints, pointsSpeech } from "../format";

/**
 * ポイントの数字。見える文字は「120pt」「+10pt」のまま、読み上げでは「120ポイント」「プラス10ポイント」と読ませる。
 * 見える文字を aria-hidden にし、隣に sr-only の文を置く（aria-hidden の中に置くと、代わりの文も読まれなくなる）。
 * 見た目のクラスは持たず、呼ぶ側の文字の大きさや色をそのまま受け継ぐ
 */
export function Points({ value, signed = false }: { value: number; signed?: boolean }) {
  return (
    <>
      <span aria-hidden="true">{signed ? formatSignedPoints(value) : formatPoints(value)}</span>
      <span className="sr-only">{pointsSpeech(value, signed)}</span>
    </>
  );
}
