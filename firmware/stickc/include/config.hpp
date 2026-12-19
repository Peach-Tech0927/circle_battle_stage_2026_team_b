#pragma once
// 実機で調整する値。しきい値や秒数を変えたいときは、ここだけを書き換えてビルドし直す。
// 判定の決まり（docs/encounter-design.html の「判定と送信」）:
//   相手の RSSI がしきい値以上の状態が kDwellMs 続いたら「会った」。
//   途中で kLostResetMs 以上しきい値以上の電波が届かなければ、数え直す（しきい値未満の受信は「見失い」と同じに扱う）。
//   同じ相手は、判定してから kCooldownMs のあいだ数えない。
#include <cstddef>
#include <cstdint>

namespace momopo {
namespace cfg {

// --- 判定（実機で調整する） ---
/** この値以上の RSSI（dBm）を「近い」とみなす。大きくする（-60 など）ほど、近づかないと会ったことにならない */
constexpr int kRssiThreshold = -70;
/** 近い状態がこの時間続いたら「会った」 */
constexpr uint32_t kDwellMs = 3000;
/** 近い電波がこの時間届かなければ、数え直す */
constexpr uint32_t kLostResetMs = 2000;
/** 同じ相手を数えない時間 */
constexpr uint32_t kCooldownMs = 10UL * 60UL * 1000UL;

// --- 列と送信 ---
/** 送れずにためておける件数。あふれたら古いものから捨てる */
constexpr size_t kQueueCapacity = 50;
/** これより古い出会いは捨てる（サーバーの ageSec の上限と同じ 7 日） */
constexpr uint32_t kMaxAgeSec = 7UL * 24UL * 60UL * 60UL;
/** 送れなかったとき・Wi-Fi につながっていないときに、次に試すまでの時間 */
constexpr uint32_t kRetryMs = 30000;
/** HTTP の接続と応答を待つ時間 */
constexpr uint32_t kHttpConnectTimeoutMs = 8000;
constexpr uint32_t kHttpTimeoutMs = 10000;
/**
 * true にすると、送っているあいだだけ BLE の名乗りと探すを止める（設計書の逃げ道）。
 * HTTPS がつながらない・途中で切れるときに試す。止めているあいだは相手を見失うので、判定途中の相手は数え直しになる
 */
constexpr bool kPauseBleWhileSending = false;

// --- BLE ---
/** 名乗りの間隔（0.625ms 単位）。160 = 100ms */
constexpr uint16_t kAdvIntervalUnits = 160;
/** 探す間隔と、そのうち実際に受信する長さ（ミリ秒）。Wi-Fi と電波を分け合うので、window は interval より短くする */
// interval は名乗りの間隔の約数にしない（同じ周期だと、受信が約 1 秒おきに途切れる）
constexpr uint16_t kScanIntervalMs = 80;
constexpr uint16_t kScanWindowMs = 40;
/** 同時に数えている途中の相手の数と、数えない時間の中にいる相手の数の上限 */
constexpr size_t kMaxTracks = 16;
constexpr size_t kMaxCooldowns = 32;

// --- 画面とブザー ---
/** 反応（「◯◯ さんと会った」など）を出しておく時間 */
constexpr uint32_t kMessageMs = 6000;
/** ボタン A で出す情報の画面を出しておく時間 */
constexpr uint32_t kInfoMs = 8000;
constexpr uint8_t kBrightness = 128;
constexpr uint8_t kBuzzerVolume = 128;

}  // namespace cfg
}  // namespace momopo
