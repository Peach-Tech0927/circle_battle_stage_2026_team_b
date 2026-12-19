#pragma once
// ハードウェアに依らない部分（判定・列・ageSec・名乗りのデータ・送る本文・返事の解釈・UTF-8 の切り詰め）。
// Arduino のヘッダーを読まないので、Mac の C++ コンパイラでテストできる（scripts/test.sh）。
// 時刻はすべて「電源が入ってからのミリ秒」（uint64_t）を引数で受け取る。
#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>

#include "config.hpp"

namespace momopo {

// ---------------------------------------------------------------------------
// BLE で名乗るデータ（Manufacturer Specific Data の 11 バイト）
//   0-1: FF FF（会社の番号。試作用の値） 2-3: 4D 50（"MP"） 4: 01（形の版） 5-10: beacon_id
// ---------------------------------------------------------------------------
using BeaconId = std::array<uint8_t, 6>;
constexpr size_t kPayloadLength = 11;
using Payload = std::array<uint8_t, kPayloadLength>;

Payload buildPayload(const BeaconId& id);
/** Manufacturer Specific Data（会社の番号から）を読む。目印と版が合うときだけ true */
bool parsePayload(const uint8_t* data, size_t length, BeaconId& out);
/** 小文字の 16 進 12 文字を読む（サーバーと同じく小文字だけを受け付ける） */
bool parseBeaconHex(const char* hex, BeaconId& out);
std::string beaconToHex(const BeaconId& id);

// ---------------------------------------------------------------------------
// 判定
// ---------------------------------------------------------------------------
struct DetectorConfig {
  int rssiThreshold;
  uint32_t dwellMs;
  uint32_t lostResetMs;
  uint32_t cooldownMs;
};

struct Detection {
  BeaconId peer;
  int rssi;              // 近い状態だったあいだの受信の平均（四捨五入）
  uint32_t durationSec;  // 近い状態が続いた秒数（切り捨て）
  uint64_t atMs;         // 判定した時刻
};

/**
 * 相手ごとに「近い状態が続いている時間」を数える。
 * - しきい値未満の受信は、受信が無いのと同じに扱う（「近い」が途切れたとみなす）。
 * - 近い受信の間隔が lostResetMs 以上あいたら、数え直す。
 * - dwellMs 以上続いたら判定し、その相手は cooldownMs のあいだ数えない。
 * - 自分の beacon_id は数えない。
 * 表は固定長。追跡の表があふれたら、いちばん長く近い受信が無い相手を捨てる。
 * 数えない表があふれたら、いちばん早く期限が来る相手を捨てる。
 */
class Detector {
 public:
  static constexpr size_t kMaxTracks = cfg::kMaxTracks;
  static constexpr size_t kMaxCooldowns = cfg::kMaxCooldowns;

  Detector(const DetectorConfig& config, const BeaconId& self);
  /** 受信を 1 回伝える。判定したら true を返し、out に入れる。nowMs は呼ぶたびに減らないこと */
  bool observe(const BeaconId& peer, int rssi, uint64_t nowMs, Detection& out);
  /** 見失った相手と、期限が過ぎた「数えない」相手を表から消す */
  void prune(uint64_t nowMs);
  size_t trackingCount() const;
  bool inCooldown(const BeaconId& peer, uint64_t nowMs) const;

 private:
  struct Track {
    bool used = false;
    BeaconId peer{};
    uint64_t streakStartMs = 0;
    uint64_t lastStrongMs = 0;
    int64_t rssiSum = 0;
    uint32_t rssiCount = 0;
  };
  struct Cooldown {
    bool used = false;
    BeaconId peer{};
    uint64_t untilMs = 0;
  };
  void startCooldown(const BeaconId& peer, uint64_t nowMs);

  DetectorConfig config_;
  BeaconId self_;
  std::array<Track, kMaxTracks> tracks_{};
  std::array<Cooldown, kMaxCooldowns> cooldowns_{};
};

// ---------------------------------------------------------------------------
// 送れずにためておく列
// ---------------------------------------------------------------------------
/** rssi を送らないときの値 */
constexpr int kNoRssi = 1000;

struct Pending {
  BeaconId peer{};
  uint64_t detectedAtMs = 0;
  int rssi = kNoRssi;
  uint32_t durationSec = 0;
};

/** 何秒前に会ったか（切り捨て）。時刻が逆転していたら 0 */
uint32_t ageSec(uint64_t detectedAtMs, uint64_t nowMs);

class PendingQueue {
 public:
  static constexpr size_t kCapacity = cfg::kQueueCapacity;
  /** 後ろに足す。満杯なら先頭（いちばん古いもの）を捨てて足し、捨てたら true */
  bool push(const Pending& item);
  bool empty() const { return count_ == 0; }
  size_t size() const { return count_; }
  /** いちばん古いもの */
  const Pending& front() const;
  void pop();
  /** maxAgeSec を過ぎたものを捨て、捨てた件数を返す */
  size_t dropExpired(uint64_t nowMs, uint32_t maxAgeSec);

 private:
  std::array<Pending, kCapacity> items_{};
  size_t head_ = 0;
  size_t count_ = 0;
};

// ---------------------------------------------------------------------------
// 送るタイミング
// ---------------------------------------------------------------------------
/** Wi-Fi につながっていればすぐ送る。送れなかったら retryMs あけてから試す */
class SendScheduler {
 public:
  explicit SendScheduler(uint32_t retryMs) : retryMs_(retryMs) {}
  bool shouldSend(uint64_t nowMs, bool wifiConnected, bool hasPending) const;
  void onDelivered();
  void onRetryLater(uint64_t nowMs);

 private:
  uint32_t retryMs_;
  bool waiting_ = false;
  uint64_t nextAtMs_ = 0;
};

// ---------------------------------------------------------------------------
// 送る本文と返事
// ---------------------------------------------------------------------------
/**
 * POST /api/device/encounters の本文。サーバーは余分な項目や範囲外の値を 400 で断るので、ここで範囲に収める。
 * ageSec は 0〜604800、durationSec は 0〜86400、rssi は -127〜20 のときだけ入れる（範囲外や kNoRssi は省く）
 */
std::string buildEncounterBody(const BeaconId& peer, uint32_t ageSec, int rssi, uint32_t durationSec);

/** サーバーの URL（末尾の / は省いてよい）に API のパスを足す。http:// か https:// で始まらなければ空を返す */
std::string encounterEndpoint(const std::string& serverUrl);
bool isHttpsUrl(const std::string& url);

enum class SendOutcome {
  Recorded,     // 200 recorded
  Duplicate,    // 200 duplicate
  Ignored,      // 200 ignored（reason に理由）
  Rejected,     // 429 以外の 4xx。やり直しても通らないので列から外す
  RetryLater,   // 通信の失敗・5xx・429・読めない応答など。列に残す
};

struct SendResult {
  SendOutcome outcome = SendOutcome::RetryLater;
  int status = 0;          // HTTP の番号。通信の失敗は 0 以下
  std::string peerName;    // recorded・duplicate のとき
  std::string reason;      // ignored のとき
};

/** 名前として受け取る長さの上限（バイト）。超えたら文字の境界で切る */
constexpr size_t kMaxPeerNameBytes = 120;

/**
 * HTTP の番号と本文から、次にすることを決める。
 * 200 でも本文が読めない・result が分からないときは、間に入った機器（ログイン画面を出す Wi-Fi など）の応答かもしれないので、
 * 列に残してやり直す（サーバーに届いていた場合も、送り直しは duplicate になるだけ）。
 * 3xx も同じ理由でやり直す。429（送りすぎ）も、待てば通るのでやり直す（ほかの 4xx は列から外す）。
 */
SendResult classifyResponse(int httpStatus, const std::string& body);

/**
 * 1 段だけの JSON のオブジェクトから、文字列の項目を読む。入れ子の値は読み飛ばす。
 * \uXXXX（サロゲートペアを含む）は UTF-8 にする。見つからない・形が壊れているときは false
 */
bool jsonStringField(const std::string& json, const std::string& key, std::string& out);

// ---------------------------------------------------------------------------
// UTF-8
// ---------------------------------------------------------------------------
/** maxBytes 以下になるよう、文字の境界で切る */
std::string utf8TruncateBytes(const std::string& s, size_t maxBytes);
/** 最後の 1 文字を取り除く（文字の境界で） */
std::string utf8DropLast(const std::string& s);
/**
 * 幅が maxWidth に収まるようにする。収まらなければ、末尾を 1 文字ずつ削って「…」を付ける。
 * width は文字列の表示幅を返す関数（実機では画面のフォントで測る）
 */
std::string fitWithEllipsis(const std::string& s, int maxWidth, const std::function<int(const std::string&)>& width);

}  // namespace momopo
