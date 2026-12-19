#include "logic.hpp"

#include <cstdio>
#include <cstring>

namespace momopo {

namespace {
constexpr uint8_t kMarker0 = 0x4D;  // 'M'
constexpr uint8_t kMarker1 = 0x50;  // 'P'
constexpr uint8_t kFormatVersion = 0x01;
constexpr uint32_t kMaxDurationSec = 86400;
constexpr int kMinRssi = -127;
constexpr int kMaxRssi = 20;

int hexValue(char c) {
  if (c >= '0' && c <= '9') return c - '0';
  if (c >= 'a' && c <= 'f') return c - 'a' + 10;
  return -1;  // 大文字はサーバーと同じく受け付けない
}
}  // namespace

// --- 名乗りのデータ -----------------------------------------------------------

Payload buildPayload(const BeaconId& id) {
  Payload p{0xFF, 0xFF, kMarker0, kMarker1, kFormatVersion};
  for (size_t i = 0; i < id.size(); ++i) p[5 + i] = id[i];
  return p;
}

bool parsePayload(const uint8_t* data, size_t length, BeaconId& out) {
  if (data == nullptr || length < kPayloadLength) return false;
  if (data[0] != 0xFF || data[1] != 0xFF) return false;
  if (data[2] != kMarker0 || data[3] != kMarker1 || data[4] != kFormatVersion) return false;
  for (size_t i = 0; i < out.size(); ++i) out[i] = data[5 + i];
  return true;
}

bool parseBeaconHex(const char* hex, BeaconId& out) {
  if (hex == nullptr || std::strlen(hex) != 12) return false;
  BeaconId id{};
  for (size_t i = 0; i < id.size(); ++i) {
    const int hi = hexValue(hex[i * 2]);
    const int lo = hexValue(hex[i * 2 + 1]);
    if (hi < 0 || lo < 0) return false;
    id[i] = static_cast<uint8_t>(hi * 16 + lo);
  }
  out = id;
  return true;
}

std::string beaconToHex(const BeaconId& id) {
  static const char digits[] = "0123456789abcdef";
  std::string s;
  s.reserve(12);
  for (uint8_t b : id) {
    s.push_back(digits[b >> 4]);
    s.push_back(digits[b & 0x0F]);
  }
  return s;
}

// --- 判定 ---------------------------------------------------------------------

Detector::Detector(const DetectorConfig& config, const BeaconId& self) : config_(config), self_(self) {}

bool Detector::inCooldown(const BeaconId& peer, uint64_t nowMs) const {
  for (const auto& c : cooldowns_) {
    if (c.used && c.peer == peer && nowMs < c.untilMs) return true;
  }
  return false;
}

void Detector::startCooldown(const BeaconId& peer, uint64_t nowMs) {
  Cooldown* slot = nullptr;
  for (auto& c : cooldowns_) {
    if (c.used && c.peer == peer) { slot = &c; break; }
  }
  if (slot == nullptr) {
    for (auto& c : cooldowns_) {
      if (!c.used || c.untilMs <= nowMs) { slot = &c; break; }
    }
  }
  if (slot == nullptr) {
    // あふれたら、いちばん早く期限が来る相手を捨てる
    slot = &cooldowns_[0];
    for (auto& c : cooldowns_) {
      if (c.untilMs < slot->untilMs) slot = &c;
    }
  }
  slot->used = true;
  slot->peer = peer;
  slot->untilMs = nowMs + config_.cooldownMs;
}

bool Detector::observe(const BeaconId& peer, int rssi, uint64_t nowMs, Detection& out) {
  if (peer == self_) return false;
  if (rssi < config_.rssiThreshold) return false;  // 弱い受信は「見失い」と同じ（何も更新しない）
  if (inCooldown(peer, nowMs)) return false;

  Track* track = nullptr;
  for (auto& t : tracks_) {
    if (t.used && t.peer == peer) { track = &t; break; }
  }
  if (track != nullptr && nowMs - track->lastStrongMs >= config_.lostResetMs) {
    track->used = false;  // 途中で見失ったので数え直す
    track = nullptr;
  }
  if (track == nullptr) {
    for (auto& t : tracks_) {
      if (!t.used) { track = &t; break; }
    }
    if (track == nullptr) {
      // あふれたら、いちばん長く近い受信が無い相手を捨てる
      track = &tracks_[0];
      for (auto& t : tracks_) {
        if (t.lastStrongMs < track->lastStrongMs) track = &t;
      }
    }
    *track = Track{};
    track->used = true;
    track->peer = peer;
    track->streakStartMs = nowMs;
  }
  track->lastStrongMs = nowMs;
  track->rssiSum += rssi;
  track->rssiCount += 1;

  if (nowMs - track->streakStartMs < config_.dwellMs) return false;

  out.peer = peer;
  const double mean = static_cast<double>(track->rssiSum) / static_cast<double>(track->rssiCount);
  out.rssi = static_cast<int>(mean < 0 ? mean - 0.5 : mean + 0.5);
  out.durationSec = static_cast<uint32_t>((nowMs - track->streakStartMs) / 1000);
  out.atMs = nowMs;
  track->used = false;
  startCooldown(peer, nowMs);
  return true;
}

void Detector::prune(uint64_t nowMs) {
  for (auto& t : tracks_) {
    // nowMs を取ったあとに届いた受信は lastStrongMs のほうが新しいので、引き算が一周しないよう先に比べる
    if (t.used && nowMs > t.lastStrongMs && nowMs - t.lastStrongMs >= config_.lostResetMs) t.used = false;
  }
  for (auto& c : cooldowns_) {
    if (c.used && c.untilMs <= nowMs) c.used = false;
  }
}

size_t Detector::trackingCount() const {
  size_t n = 0;
  for (const auto& t : tracks_) n += t.used ? 1 : 0;
  return n;
}

// --- 列 -----------------------------------------------------------------------

uint32_t ageSec(uint64_t detectedAtMs, uint64_t nowMs) {
  if (nowMs <= detectedAtMs) return 0;
  const uint64_t sec = (nowMs - detectedAtMs) / 1000;
  return sec > 0xFFFFFFFFULL ? 0xFFFFFFFFU : static_cast<uint32_t>(sec);
}

bool PendingQueue::push(const Pending& item) {
  bool dropped = false;
  if (count_ == kCapacity) {
    pop();
    dropped = true;
  }
  items_[(head_ + count_) % kCapacity] = item;
  ++count_;
  return dropped;
}

const Pending& PendingQueue::front() const { return items_[head_]; }

void PendingQueue::pop() {
  if (count_ == 0) return;
  head_ = (head_ + 1) % kCapacity;
  --count_;
}

size_t PendingQueue::dropExpired(uint64_t nowMs, uint32_t maxAgeSec) {
  // 古い順に並んでいるので、先頭から見ればよい
  size_t dropped = 0;
  while (count_ > 0 && ageSec(front().detectedAtMs, nowMs) > maxAgeSec) {
    pop();
    ++dropped;
  }
  return dropped;
}

// --- 送るタイミング -------------------------------------------------------------

bool SendScheduler::shouldSend(uint64_t nowMs, bool wifiConnected, bool hasPending) const {
  if (!wifiConnected || !hasPending) return false;
  return !waiting_ || nowMs >= nextAtMs_;
}

void SendScheduler::onDelivered() { waiting_ = false; }

void SendScheduler::onRetryLater(uint64_t nowMs) {
  waiting_ = true;
  nextAtMs_ = nowMs + retryMs_;
}

// --- 本文と URL -----------------------------------------------------------------

std::string buildEncounterBody(const BeaconId& peer, uint32_t age, int rssi, uint32_t durationSec) {
  if (age > cfg::kMaxAgeSec) age = cfg::kMaxAgeSec;
  if (durationSec > kMaxDurationSec) durationSec = kMaxDurationSec;
  char buf[128];
  int n;
  if (rssi >= kMinRssi && rssi <= kMaxRssi) {
    n = std::snprintf(buf, sizeof(buf), "{\"peerBeaconId\":\"%s\",\"ageSec\":%lu,\"rssi\":%d,\"durationSec\":%lu}",
                      beaconToHex(peer).c_str(), static_cast<unsigned long>(age), rssi,
                      static_cast<unsigned long>(durationSec));
  } else {
    n = std::snprintf(buf, sizeof(buf), "{\"peerBeaconId\":\"%s\",\"ageSec\":%lu,\"durationSec\":%lu}",
                      beaconToHex(peer).c_str(), static_cast<unsigned long>(age),
                      static_cast<unsigned long>(durationSec));
  }
  return std::string(buf, n > 0 ? static_cast<size_t>(n) : 0);
}

bool isHttpsUrl(const std::string& url) { return url.rfind("https://", 0) == 0; }

std::string encounterEndpoint(const std::string& serverUrl) {
  const bool http = serverUrl.rfind("http://", 0) == 0;
  const bool https = isHttpsUrl(serverUrl);
  if (!http && !https) return std::string();
  const size_t schemeLength = https ? 8 : 7;
  std::string base = serverUrl;
  while (base.size() > schemeLength && base.back() == '/') base.pop_back();
  if (base.size() <= schemeLength) return std::string();  // ホストが無い
  return base + "/api/device/encounters";
}

// --- JSON ---------------------------------------------------------------------

namespace {

class JsonReader {
 public:
  explicit JsonReader(const std::string& s) : s_(s) {}

  void skipSpace() {
    while (pos_ < s_.size() && (s_[pos_] == ' ' || s_[pos_] == '\t' || s_[pos_] == '\n' || s_[pos_] == '\r')) ++pos_;
  }
  bool consume(char c) {
    skipSpace();
    if (pos_ < s_.size() && s_[pos_] == c) { ++pos_; return true; }
    return false;
  }
  bool peek(char c) {
    skipSpace();
    return pos_ < s_.size() && s_[pos_] == c;
  }

  static void appendUtf8(std::string& out, uint32_t cp) {
    if (cp < 0x80) {
      out.push_back(static_cast<char>(cp));
    } else if (cp < 0x800) {
      out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
      out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else if (cp < 0x10000) {
      out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
      out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    } else {
      out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
      out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
      out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
    }
  }

  bool readHex4(uint32_t& out) {
    if (pos_ + 4 > s_.size()) return false;
    out = 0;
    for (int i = 0; i < 4; ++i) {
      const char c = s_[pos_++];
      int v;
      if (c >= '0' && c <= '9') v = c - '0';
      else if (c >= 'a' && c <= 'f') v = c - 'a' + 10;
      else if (c >= 'A' && c <= 'F') v = c - 'A' + 10;
      else return false;
      out = out * 16 + static_cast<uint32_t>(v);
    }
    return true;
  }

  bool readString(std::string& out) {
    out.clear();
    if (!consume('"')) return false;
    while (pos_ < s_.size()) {
      const char c = s_[pos_++];
      if (c == '"') return true;
      if (static_cast<unsigned char>(c) < 0x20) return false;
      if (c != '\\') { out.push_back(c); continue; }
      if (pos_ >= s_.size()) return false;
      const char e = s_[pos_++];
      switch (e) {
        case '"': out.push_back('"'); break;
        case '\\': out.push_back('\\'); break;
        case '/': out.push_back('/'); break;
        case 'b': out.push_back('\b'); break;
        case 'f': out.push_back('\f'); break;
        case 'n': out.push_back('\n'); break;
        case 'r': out.push_back('\r'); break;
        case 't': out.push_back('\t'); break;
        case 'u': {
          uint32_t cp;
          if (!readHex4(cp)) return false;
          if (cp >= 0xD800 && cp <= 0xDBFF) {
            uint32_t low;
            if (pos_ + 2 <= s_.size() && s_[pos_] == '\\' && s_[pos_ + 1] == 'u') {
              pos_ += 2;
              if (!readHex4(low)) return false;
              if (low >= 0xDC00 && low <= 0xDFFF) cp = 0x10000 + ((cp - 0xD800) << 10) + (low - 0xDC00);
              else cp = 0xFFFD;
            } else {
              cp = 0xFFFD;
            }
          } else if (cp >= 0xDC00 && cp <= 0xDFFF) {
            cp = 0xFFFD;
          }
          appendUtf8(out, cp);
          break;
        }
        default: return false;
      }
    }
    return false;
  }

  /** 値を 1 つ読み飛ばす（文字列・数・true/false/null・入れ子） */
  bool skipValue() {
    skipSpace();
    if (pos_ >= s_.size()) return false;
    const char c = s_[pos_];
    if (c == '"') { std::string ignored; return readString(ignored); }
    if (c == '{' || c == '[') {
      int depth = 0;
      while (pos_ < s_.size()) {
        const char d = s_[pos_];
        if (d == '"') { std::string ignored; if (!readString(ignored)) return false; continue; }
        if (d == '{' || d == '[') ++depth;
        if (d == '}' || d == ']') {
          --depth;
          if (depth == 0) { ++pos_; return true; }
        }
        ++pos_;
      }
      return false;
    }
    // 数・true・false・null
    const size_t start = pos_;
    while (pos_ < s_.size() && s_[pos_] != ',' && s_[pos_] != '}' && s_[pos_] != ']' && s_[pos_] != ' ' &&
           s_[pos_] != '\n' && s_[pos_] != '\r' && s_[pos_] != '\t')
      ++pos_;
    return pos_ > start;
  }

 private:
  const std::string& s_;
  size_t pos_ = 0;
};

}  // namespace

bool jsonStringField(const std::string& json, const std::string& key, std::string& out) {
  JsonReader r(json);
  if (!r.consume('{')) return false;
  if (r.consume('}')) return false;
  while (true) {
    std::string name;
    if (!r.readString(name)) return false;
    if (!r.consume(':')) return false;
    if (name == key && r.peek('"')) return r.readString(out);
    if (!r.skipValue()) return false;
    if (r.consume(',')) continue;
    return false;  // '}' で終わった（見つからなかった）か、形が壊れている
  }
}

SendResult classifyResponse(int httpStatus, const std::string& body) {
  SendResult r;
  r.status = httpStatus;
  // 429（送りすぎ。サーバーのレート制限）は、待てば通るので列に残す。Retry-After は読まず、いつもの間隔（kRetryMs）でやり直す
  if (httpStatus == 429) {
    r.outcome = SendOutcome::RetryLater;
    return r;
  }
  if (httpStatus >= 400 && httpStatus < 500) {
    r.outcome = SendOutcome::Rejected;
    return r;
  }
  if (httpStatus != 200) {
    r.outcome = SendOutcome::RetryLater;  // 通信の失敗（0 以下）・5xx・3xx など
    return r;
  }
  std::string result;
  if (!jsonStringField(body, "result", result)) {
    r.outcome = SendOutcome::RetryLater;
    r.reason = "bad_response";
    return r;
  }
  if (result == "recorded" || result == "duplicate") {
    std::string name;
    if (!jsonStringField(body, "peerName", name)) name = "?";
    r.peerName = utf8TruncateBytes(name, kMaxPeerNameBytes);
    r.outcome = result == "recorded" ? SendOutcome::Recorded : SendOutcome::Duplicate;
    return r;
  }
  if (result == "ignored") {
    std::string reason;
    if (!jsonStringField(body, "reason", reason)) reason = "unknown";
    r.reason = utf8TruncateBytes(reason, 40);
    r.outcome = SendOutcome::Ignored;
    return r;
  }
  r.outcome = SendOutcome::RetryLater;
  r.reason = "bad_response";
  return r;
}

// --- UTF-8 --------------------------------------------------------------------

namespace {
bool isContinuation(unsigned char c) { return (c & 0xC0) == 0x80; }
}  // namespace

std::string utf8TruncateBytes(const std::string& s, size_t maxBytes) {
  if (s.size() <= maxBytes) return s;
  size_t end = maxBytes;
  // end の位置が文字の途中なら、その文字の先頭まで戻る
  while (end > 0 && isContinuation(static_cast<unsigned char>(s[end]))) --end;
  return s.substr(0, end);
}

std::string utf8DropLast(const std::string& s) {
  if (s.empty()) return s;
  size_t end = s.size() - 1;
  while (end > 0 && isContinuation(static_cast<unsigned char>(s[end]))) --end;
  return s.substr(0, end);
}

std::string fitWithEllipsis(const std::string& s, int maxWidth, const std::function<int(const std::string&)>& width) {
  if (width(s) <= maxWidth) return s;
  static const std::string kEllipsis = "\xE2\x80\xA6";  // …
  std::string cut = s;
  while (!cut.empty()) {
    cut = utf8DropLast(cut);
    if (width(cut + kEllipsis) <= maxWidth) return cut + kEllipsis;
  }
  return width(kEllipsis) <= maxWidth ? kEllipsis : std::string();
}

}  // namespace momopo
