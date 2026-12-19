// ハードウェアに依らない部分のテスト。Mac などの C++ コンパイラで動かす（scripts/test.sh）。
#include <cstdio>
#include <cstdlib>
#include <string>

#include "logic.hpp"

using namespace momopo;

namespace {
int failures = 0;
int checks = 0;

#define CHECK(cond)                                                     \
  do {                                                                  \
    ++checks;                                                           \
    if (!(cond)) {                                                      \
      ++failures;                                                       \
      std::printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #cond);       \
    }                                                                   \
  } while (0)

#define CHECK_EQ_STR(a, b)                                                                              \
  do {                                                                                                  \
    ++checks;                                                                                           \
    const std::string va = (a), vb = (b);                                                               \
    if (va != vb) {                                                                                     \
      ++failures;                                                                                       \
      std::printf("FAIL %s:%d: %s\n  got:  %s\n  want: %s\n", __FILE__, __LINE__, #a, va.c_str(), vb.c_str()); \
    }                                                                                                   \
  } while (0)

const BeaconId kSelf{0x11, 0x22, 0x33, 0x44, 0x55, 0x66};
const BeaconId kPeerA{0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6};
const BeaconId kPeerB{0x0f, 0x9e, 0x8d, 0x7c, 0x6b, 0x5a};
const DetectorConfig kConfig{-70, 3000, 2000, 600000};

void testPayload() {
  const Payload p = buildPayload(kPeerA);
  const uint8_t want[11] = {0xFF, 0xFF, 0x4D, 0x50, 0x01, 0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6};
  bool same = true;
  for (int i = 0; i < 11; ++i) same = same && p[i] == want[i];
  CHECK(same);

  BeaconId out{};
  CHECK(parsePayload(p.data(), p.size(), out));
  CHECK(out == kPeerA);
  // 長いぶんには読める（後ろに何か付いていても先頭の 11 バイトで判断する）
  uint8_t longer[13] = {0xFF, 0xFF, 0x4D, 0x50, 0x01, 1, 2, 3, 4, 5, 6, 7, 8};
  CHECK(parsePayload(longer, sizeof(longer), out));
  // 短い・目印違い・版違い・会社の番号違いは読まない
  CHECK(!parsePayload(p.data(), 10, out));
  uint8_t bad[11];
  for (int i = 0; i < 11; ++i) bad[i] = want[i];
  bad[2] = 0x4E;
  CHECK(!parsePayload(bad, 11, out));
  bad[2] = 0x4D; bad[4] = 0x02;
  CHECK(!parsePayload(bad, 11, out));
  bad[4] = 0x01; bad[0] = 0x4C;
  CHECK(!parsePayload(bad, 11, out));
  CHECK(!parsePayload(nullptr, 11, out));
}

void testBeaconHex() {
  BeaconId id{};
  CHECK(parseBeaconHex("a1b2c3d4e5f6", id));
  CHECK(id == kPeerA);
  CHECK_EQ_STR(beaconToHex(kPeerB), "0f9e8d7c6b5a");
  CHECK(!parseBeaconHex("A1B2C3D4E5F6", id));  // 大文字は受け付けない
  CHECK(!parseBeaconHex("a1b2c3d4e5f", id));
  CHECK(!parseBeaconHex("a1b2c3d4e5f6a", id));
  CHECK(!parseBeaconHex("a1b2c3d4e5fg", id));
  CHECK(!parseBeaconHex("", id));
  CHECK(!parseBeaconHex(nullptr, id));
}

void testDetectorBasic() {
  Detector d(kConfig, kSelf);
  Detection det{};
  // 0, 500, ... 2500 ms は判定しない。3000ms で判定する
  for (uint64_t t = 0; t < 3000; t += 500) CHECK(!d.observe(kPeerA, -60, 1000 + t, det));
  CHECK(d.trackingCount() == 1);
  CHECK(d.observe(kPeerA, -50, 4000, det));
  CHECK(det.peer == kPeerA);
  CHECK(det.durationSec == 3);
  CHECK(det.atMs == 4000);
  // 平均: (-60 * 6 + -50) / 7 = -58.57 → -59
  CHECK(det.rssi == -59);
  CHECK(d.trackingCount() == 0);
  // 10 分間は数えない
  for (uint64_t t = 4500; t < 4000 + 600000; t += 1000) CHECK(!d.observe(kPeerA, -40, t, det));
  CHECK(d.inCooldown(kPeerA, 4000 + 600000 - 1));
  CHECK(!d.inCooldown(kPeerA, 4000 + 600000));
  // 10 分たったら、また 3 秒で判定する
  const uint64_t base = 4000 + 600000;
  CHECK(!d.observe(kPeerA, -60, base, det));
  CHECK(!d.observe(kPeerA, -60, base + 1500, det));
  CHECK(d.observe(kPeerA, -60, base + 3000, det));
}

void testDetectorReset() {
  Detector d(kConfig, kSelf);
  Detection det{};
  CHECK(!d.observe(kPeerA, -60, 0, det));
  CHECK(!d.observe(kPeerA, -60, 1000, det));
  // 1999ms あいても続いている
  CHECK(!d.observe(kPeerA, -60, 2999, det));
  CHECK(d.observe(kPeerA, -60, 3000, det));

  Detector d2(kConfig, kSelf);
  CHECK(!d2.observe(kPeerA, -60, 0, det));
  CHECK(!d2.observe(kPeerA, -60, 1000, det));
  // 2000ms あいたら数え直し（3000ms では判定しない）
  CHECK(!d2.observe(kPeerA, -60, 3000, det));
  CHECK(!d2.observe(kPeerA, -60, 5500, det));  // 2500ms あいたので、また数え直し
  CHECK(!d2.observe(kPeerA, -60, 7000, det));
  CHECK(!d2.observe(kPeerA, -60, 8000, det));
  CHECK(d2.observe(kPeerA, -60, 8500, det));  // 5500 から 3000ms
  CHECK(det.durationSec == 3);
}

void testDetectorWeakIsLost() {
  Detector d(kConfig, kSelf);
  Detection det{};
  CHECK(!d.observe(kPeerA, -60, 0, det));
  // しきい値未満は届いていないのと同じ。近い受信が 2 秒届かないので数え直し
  CHECK(!d.observe(kPeerA, -71, 1000, det));
  CHECK(!d.observe(kPeerA, -80, 2000, det));
  CHECK(!d.observe(kPeerA, -60, 2500, det));
  CHECK(!d.observe(kPeerA, -60, 4000, det));
  CHECK(d.observe(kPeerA, -70, 5500, det));  // しきい値ちょうどは「近い」
}

void testDetectorSelfAndMany() {
  Detector d(kConfig, kSelf);
  Detection det{};
  for (uint64_t t = 0; t <= 5000; t += 500) CHECK(!d.observe(kSelf, -30, t, det));
  // 2 人を並行して数える
  CHECK(!d.observe(kPeerA, -60, 0, det));
  CHECK(!d.observe(kPeerB, -60, 500, det));
  CHECK(!d.observe(kPeerA, -60, 1500, det));
  CHECK(!d.observe(kPeerB, -60, 2000, det));
  CHECK(d.observe(kPeerA, -60, 3000, det) && det.peer == kPeerA);
  CHECK(d.observe(kPeerB, -60, 3500, det) && det.peer == kPeerB);
  // 追跡の表があふれても壊れない
  Detector many(kConfig, kSelf);
  for (int i = 0; i < 40; ++i) {
    BeaconId id{0, 0, 0, 0, 0, static_cast<uint8_t>(i)};
    many.observe(id, -60, static_cast<uint64_t>(i) * 10, det);
  }
  CHECK(many.trackingCount() == Detector::kMaxTracks);
  many.prune(10000);
  CHECK(many.trackingCount() == 0);
  // prune に渡す時刻より新しい受信があっても、数えている途中の相手を消さない
  Detector fresh(kConfig, kSelf);
  CHECK(!fresh.observe(kPeerA, -60, 5000, det));
  fresh.prune(4990);
  CHECK(fresh.trackingCount() == 1);
  CHECK(!fresh.observe(kPeerA, -60, 6500, det));
  CHECK(fresh.observe(kPeerA, -60, 8000, det));
  // 数えない表があふれても壊れない（あふれた分は、期限がいちばん早い相手から忘れる）
  Detector cd(kConfig, kSelf);
  for (int i = 0; i < 40; ++i) {
    BeaconId id{0, 0, 0, 0, 1, static_cast<uint8_t>(i)};
    const uint64_t t0 = static_cast<uint64_t>(i) * 10000;
    cd.observe(id, -60, t0, det);
    CHECK(cd.observe(id, -60, t0 + 1500, det) == false);
    CHECK(cd.observe(id, -60, t0 + 3000, det));
  }
  BeaconId last{0, 0, 0, 0, 1, 39};
  CHECK(cd.inCooldown(last, 400000));
}

void testAgeAndQueue() {
  CHECK(ageSec(1000, 1000) == 0);
  CHECK(ageSec(1000, 1999) == 0);
  CHECK(ageSec(1000, 2000) == 1);
  CHECK(ageSec(5000, 1000) == 0);
  CHECK(ageSec(0, 604800ULL * 1000) == 604800);

  PendingQueue q;
  CHECK(q.empty());
  for (int i = 0; i < 50; ++i) {
    Pending p;
    p.detectedAtMs = static_cast<uint64_t>(i) * 1000;
    CHECK(!q.push(p));
  }
  CHECK(q.size() == 50);
  Pending extra;
  extra.detectedAtMs = 50000;
  CHECK(q.push(extra));  // 51 件目で、いちばん古いものを捨てる
  CHECK(q.size() == 50);
  CHECK(q.front().detectedAtMs == 1000);
  q.pop();
  CHECK(q.front().detectedAtMs == 2000);
  CHECK(q.size() == 49);

  // 7 日を過ぎたものを捨てる（ちょうど 7 日は残す）
  PendingQueue q2;
  Pending old1, old2, fresh;
  old1.detectedAtMs = 0;
  old2.detectedAtMs = 1000;
  fresh.detectedAtMs = 100000;
  q2.push(old1);
  q2.push(old2);
  q2.push(fresh);
  const uint64_t now = 1000 + 604800ULL * 1000;  // old2 がちょうど 7 日
  CHECK(q2.dropExpired(now, 604800) == 1);
  CHECK(q2.size() == 2);
  CHECK(q2.front().detectedAtMs == 1000);
  CHECK(q2.dropExpired(now + 1000, 604800) == 1);
  CHECK(q2.front().detectedAtMs == 100000);
  q2.pop();
  q2.pop();  // 空で pop しても壊れない
  CHECK(q2.empty());
}

void testScheduler() {
  SendScheduler s(30000);
  CHECK(!s.shouldSend(0, false, true));
  CHECK(!s.shouldSend(0, true, false));
  CHECK(s.shouldSend(0, true, true));
  s.onRetryLater(1000);
  CHECK(!s.shouldSend(30999, true, true));
  CHECK(s.shouldSend(31000, true, true));
  s.onDelivered();
  CHECK(s.shouldSend(31001, true, true));
}

void testBody() {
  CHECK_EQ_STR(buildEncounterBody(kPeerA, 12, -48, 3),
               "{\"peerBeaconId\":\"a1b2c3d4e5f6\",\"ageSec\":12,\"rssi\":-48,\"durationSec\":3}");
  // 範囲外の rssi は省く
  CHECK_EQ_STR(buildEncounterBody(kPeerA, 0, kNoRssi, 3),
               "{\"peerBeaconId\":\"a1b2c3d4e5f6\",\"ageSec\":0,\"durationSec\":3}");
  CHECK_EQ_STR(buildEncounterBody(kPeerA, 0, -128, 0),
               "{\"peerBeaconId\":\"a1b2c3d4e5f6\",\"ageSec\":0,\"durationSec\":0}");
  CHECK_EQ_STR(buildEncounterBody(kPeerA, 0, 21, 0),
               "{\"peerBeaconId\":\"a1b2c3d4e5f6\",\"ageSec\":0,\"durationSec\":0}");
  CHECK_EQ_STR(buildEncounterBody(kPeerA, 0, 20, 0),
               "{\"peerBeaconId\":\"a1b2c3d4e5f6\",\"ageSec\":0,\"rssi\":20,\"durationSec\":0}");
  // 上限に収める
  CHECK_EQ_STR(buildEncounterBody(kPeerA, 999999, -127, 100000),
               "{\"peerBeaconId\":\"a1b2c3d4e5f6\",\"ageSec\":604800,\"rssi\":-127,\"durationSec\":86400}");
}

void testUrl() {
  CHECK_EQ_STR(encounterEndpoint("http://192.168.0.10:5173"), "http://192.168.0.10:5173/api/device/encounters");
  CHECK_EQ_STR(encounterEndpoint("http://192.168.0.10:5173/"), "http://192.168.0.10:5173/api/device/encounters");
  CHECK_EQ_STR(encounterEndpoint("https://momopo.example.workers.dev//"),
               "https://momopo.example.workers.dev/api/device/encounters");
  CHECK_EQ_STR(encounterEndpoint(""), "");
  CHECK_EQ_STR(encounterEndpoint("ftp://x"), "");
  CHECK_EQ_STR(encounterEndpoint("https://"), "");
  CHECK_EQ_STR(encounterEndpoint("192.168.0.10:5173"), "");
  CHECK(isHttpsUrl("https://a"));
  CHECK(!isHttpsUrl("http://a"));
}

void testJson() {
  std::string v;
  CHECK(jsonStringField("{\"ok\":true,\"result\":\"recorded\",\"peerName\":\"もも\"}", "peerName", v));
  CHECK_EQ_STR(v, "もも");
  CHECK(jsonStringField("{ \"ok\" : true , \"result\" : \"duplicate\" }", "result", v));
  CHECK_EQ_STR(v, "duplicate");
  // エスケープ
  CHECK(jsonStringField("{\"peerName\":\"a\\\"b\\\\c\\/d\\n\"}", "peerName", v));
  CHECK_EQ_STR(v, "a\"b\\c/d\n");
  CHECK(jsonStringField("{\"peerName\":\"\\u3082\\u3082\"}", "peerName", v));
  CHECK_EQ_STR(v, "もも");
  CHECK(jsonStringField("{\"peerName\":\"\\ud83c\\udf51\"}", "peerName", v));  // 🍑
  CHECK_EQ_STR(v, "\xF0\x9F\x8D\x91");
  CHECK(jsonStringField("{\"peerName\":\"\\ud83c\"}", "peerName", v));  // 片割れは置き換え文字
  CHECK_EQ_STR(v, "\xEF\xBF\xBD");
  // 値の中に紛れた "result" には引っかからない
  CHECK(jsonStringField("{\"peerName\":\"\\\"result\\\":\\\"x\",\"result\":\"recorded\"}", "result", v));
  CHECK_EQ_STR(v, "recorded");
  // 入れ子は読み飛ばす
  CHECK(jsonStringField("{\"a\":{\"result\":\"no\",\"b\":[1,\"]\",{}]},\"result\":\"ignored\"}", "result", v));
  CHECK_EQ_STR(v, "ignored");
  // 見つからない・壊れている・文字列でない
  CHECK(!jsonStringField("{\"ok\":true}", "result", v));
  CHECK(!jsonStringField("{}", "result", v));
  CHECK(!jsonStringField("<html>", "result", v));
  CHECK(!jsonStringField("", "result", v));
  CHECK(!jsonStringField("{\"result\":\"recor", "result", v));
  CHECK(!jsonStringField("{\"result\":1}", "result", v));
}

void testClassify() {
  SendResult r = classifyResponse(200, "{\"ok\":true,\"result\":\"recorded\",\"peerName\":\"もも\"}");
  CHECK(r.outcome == SendOutcome::Recorded);
  CHECK_EQ_STR(r.peerName, "もも");
  r = classifyResponse(200, "{\"ok\":true,\"result\":\"duplicate\",\"peerName\":\"りんご\"}");
  CHECK(r.outcome == SendOutcome::Duplicate);
  CHECK_EQ_STR(r.peerName, "りんご");
  r = classifyResponse(200, "{\"ok\":true,\"result\":\"ignored\",\"reason\":\"unknown_peer\"}");
  CHECK(r.outcome == SendOutcome::Ignored);
  CHECK_EQ_STR(r.reason, "unknown_peer");
  CHECK(classifyResponse(200, "<html>login</html>").outcome == SendOutcome::RetryLater);
  CHECK(classifyResponse(200, "{\"ok\":true,\"result\":\"other\"}").outcome == SendOutcome::RetryLater);
  for (int code : {400, 401, 403, 404, 413, 415}) {
    r = classifyResponse(code, "{\"ok\":false}");
    CHECK(r.outcome == SendOutcome::Rejected);
    CHECK(r.status == code);
  }
  for (int code : {-1, 0, 301, 302, 500, 502, 503}) CHECK(classifyResponse(code, "").outcome == SendOutcome::RetryLater);
  // 429（サーバーのレート制限）は 4xx でも列に残してやり直す
  r = classifyResponse(429, "{\"ok\":false,\"error\":\"rate_limited\"}");
  CHECK(r.outcome == SendOutcome::RetryLater);
  CHECK(r.status == 429);
  // 長い名前は文字の境界で切る
  std::string longName;
  for (int i = 0; i < 100; ++i) longName += "も";  // 300 バイト
  r = classifyResponse(200, "{\"result\":\"recorded\",\"peerName\":\"" + longName + "\"}");
  CHECK(r.peerName.size() == 120);
  CHECK(r.peerName.size() % 3 == 0);
}

int byteWidth(const std::string& s) { return static_cast<int>(s.size()); }

void testUtf8() {
  CHECK_EQ_STR(utf8TruncateBytes("abc", 5), "abc");
  CHECK_EQ_STR(utf8TruncateBytes("もも", 4), "も");
  CHECK_EQ_STR(utf8TruncateBytes("もも", 3), "も");
  CHECK_EQ_STR(utf8TruncateBytes("もも", 2), "");
  CHECK_EQ_STR(utf8TruncateBytes("a\xF0\x9F\x8D\x91", 4), "a");
  CHECK_EQ_STR(utf8DropLast("aも"), "a");
  CHECK_EQ_STR(utf8DropLast("a"), "");
  CHECK_EQ_STR(utf8DropLast(""), "");
  // 幅 = バイト数として試す。「…」は 3 バイト
  CHECK_EQ_STR(fitWithEllipsis("ももたろう", 15, byteWidth), "ももたろう");
  CHECK_EQ_STR(fitWithEllipsis("ももたろう", 14, byteWidth), "ももた…");
  CHECK_EQ_STR(fitWithEllipsis("ももたろう", 6, byteWidth), "も…");
  CHECK_EQ_STR(fitWithEllipsis("ももたろう", 3, byteWidth), "…");
  CHECK_EQ_STR(fitWithEllipsis("ももたろう", 2, byteWidth), "");
}
}  // namespace

int main() {
  testPayload();
  testBeaconHex();
  testDetectorBasic();
  testDetectorReset();
  testDetectorWeakIsLost();
  testDetectorSelfAndMany();
  testAgeAndQueue();
  testScheduler();
  testBody();
  testUrl();
  testJson();
  testClassify();
  testUtf8();
  std::printf("%d checks, %d failures\n", checks, failures);
  return failures == 0 ? EXIT_SUCCESS : EXIT_FAILURE;
}
