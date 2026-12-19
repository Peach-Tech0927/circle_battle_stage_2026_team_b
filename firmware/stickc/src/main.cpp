// 名札デバイス（M5StickC Plus SE）。BLE で名乗りながら周りの名札を探し、「会った」と判定したら Wi-Fi でサーバーへ送る。
// 判定・列・本文・返事の解釈は logic.cpp（ホストでテストする）。ここはハードウェアとのつなぎだけを書く。
#include <HTTPClient.h>
#include <M5Unified.h>
#include <NimBLEDevice.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_timer.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>

#include <string>

#include "ca_roots.hpp"
#include "config.hpp"
#include "logic.hpp"

#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets_example.h"
#endif

using namespace momopo;

namespace {

// --- 時刻 ---------------------------------------------------------------------

/** 電源が入ってからのミリ秒。esp_timer は 64 ビットなので、何年たっても一周しない */
uint64_t nowMs() { return static_cast<uint64_t>(esp_timer_get_time() / 1000); }

// --- 設定の確認 -----------------------------------------------------------------

BeaconId selfId{};
std::string endpoint;
bool useHttps = false;
std::string authHeader;
std::string configError;  // 空なら設定は正しい

bool isKeyChar(char c) {
  return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || c == '-' || c == '_';
}

void checkSecrets() {
  const std::string key = secrets::kDeviceKey;
  bool keyOk = key.size() == 43;
  for (char c : key) keyOk = keyOk && isKeyChar(c);
  endpoint = encounterEndpoint(secrets::kServerUrl);
  useHttps = isHttpsUrl(secrets::kServerUrl);
  if (secrets::kWifiSsid[0] == '\0') configError = "Wi-Fi の名前";
  else if (endpoint.empty()) configError = "サーバーの URL";
  else if (!parseBeaconHex(secrets::kBeaconId, selfId)) configError = "デバイスの ID";
  else if (!keyOk) configError = "鍵";
  authHeader = "Bearer " + key;
}

// --- BLE ----------------------------------------------------------------------

/** スキャンのコールバック（NimBLE のタスク）から loop() へ受信を渡す。画面はコールバックから描かない */
struct Sighting {
  BeaconId peer;
  int8_t rssi;
  uint64_t atMs;
};
QueueHandle_t sightings = nullptr;
volatile uint32_t droppedSightings = 0;

class ScanCallbacks : public NimBLEScanCallbacks {
  void onResult(const NimBLEAdvertisedDevice* device) override {
    if (!device->haveManufacturerData()) return;
    const std::string data = device->getManufacturerData();
    Sighting s{};
    if (!parsePayload(reinterpret_cast<const uint8_t*>(data.data()), data.size(), s.peer)) return;
    s.rssi = static_cast<int8_t>(device->getRSSI());
    s.atMs = nowMs();
    if (xQueueSend(sightings, &s, 0) != pdTRUE) droppedSightings = droppedSightings + 1;
  }
};
ScanCallbacks scanCallbacks;

void startBle() {
  NimBLEDevice::init("");
  auto* adv = NimBLEDevice::getAdvertising();
  const Payload payload = buildPayload(selfId);
  NimBLEAdvertisementData data;
  data.setFlags(BLE_HS_ADV_F_DISC_GEN | BLE_HS_ADV_F_BREDR_UNSUP);
  data.setManufacturerData(payload.data(), payload.size());
  adv->setAdvertisementData(data);
  adv->setConnectableMode(BLE_GAP_CONN_MODE_NON);
  adv->enableScanResponse(false);
  adv->setMinInterval(cfg::kAdvIntervalUnits);
  adv->setMaxInterval(cfg::kAdvIntervalUnits);
  const bool advOk = adv->start();

  auto* scan = NimBLEDevice::getScan();
  scan->setScanCallbacks(&scanCallbacks, true);  // 同じ相手の受信も毎回知らせてもらう（判定に必要）
  scan->setActiveScan(false);
  scan->setDuplicateFilter(0);
  scan->setMaxResults(0);  // 結果をためない（周りのスマホなどで表が膨らまないように）
  scan->setInterval(cfg::kScanIntervalMs);
  scan->setWindow(cfg::kScanWindowMs);
  const bool scanOk = scan->start(0, false, true);
  Serial.printf("BLE: advertise=%d scan=%d id=%s\n", advOk, scanOk, beaconToHex(selfId).c_str());
}

void pauseBle() {
  NimBLEDevice::getScan()->stop();
  NimBLEDevice::getAdvertising()->stop();
}

void resumeBle() {
  NimBLEDevice::getAdvertising()->start();
  NimBLEDevice::getScan()->start(0, false, true);
}

/** 名乗りか探すが止まっていたら、また始める */
void keepBleRunning() {
  auto* adv = NimBLEDevice::getAdvertising();
  auto* scan = NimBLEDevice::getScan();
  if (!adv->isAdvertising()) {
    Serial.println("BLE: advertising stopped; restarting");
    adv->start();
  }
  if (!scan->isScanning()) {
    Serial.println("BLE: scan stopped; restarting");
    scan->start(0, false, true);
  }
}

// --- 判定と列 -------------------------------------------------------------------

Detector detector(DetectorConfig{cfg::kRssiThreshold, cfg::kDwellMs, cfg::kLostResetMs, cfg::kCooldownMs}, BeaconId{});
PendingQueue queue;
SendScheduler scheduler(cfg::kRetryMs);

/** 調整用。近くの名札の最後の RSSI（ボタン B の画面に出す） */
struct Nearby {
  bool used = false;
  BeaconId peer{};
  int rssi = 0;
  uint64_t atMs = 0;
};
constexpr size_t kNearbySlots = 5;
Nearby nearby[kNearbySlots];

void rememberNearby(const Sighting& s) {
  Nearby* slot = nullptr;
  for (auto& n : nearby) {
    if (n.used && n.peer == s.peer) { slot = &n; break; }
  }
  if (slot == nullptr) {
    for (auto& n : nearby) {
      if (!n.used) { slot = &n; break; }
    }
  }
  if (slot == nullptr) {
    slot = &nearby[0];
    for (auto& n : nearby) {
      if (n.atMs < slot->atMs) slot = &n;
    }
  }
  slot->used = true;
  slot->peer = s.peer;
  slot->rssi = s.rssi;
  slot->atMs = s.atMs;
}

void drainSightings() {
  Sighting s;
  while (xQueueReceive(sightings, &s, 0) == pdTRUE) {
    rememberNearby(s);
    Detection d;
    if (!detector.observe(s.peer, s.rssi, s.atMs, d)) continue;
    Pending p;
    p.peer = d.peer;
    p.detectedAtMs = d.atMs;
    p.rssi = d.rssi;
    p.durationSec = d.durationSec;
    const bool dropped = queue.push(p);
    Serial.printf("Encounter: peer=%s rssi=%d duration=%lus queued=%u%s\n", beaconToHex(d.peer).c_str(), d.rssi,
                  static_cast<unsigned long>(d.durationSec), static_cast<unsigned>(queue.size()),
                  dropped ? " (dropped oldest)" : "");
  }
}

// --- 画面とブザー -----------------------------------------------------------------

enum class Screen { Idle, Message, Info, Nearby };
Screen screen = Screen::Idle;
uint64_t screenUntilMs = 0;
uint16_t messageColor = TFT_WHITE;
std::string messageLines[3];
bool needsRedraw = true;
// 最後に描いたときの状態。変わったときだけ描き直す（ちらつかないように）
bool drawnWifi = false;
size_t drawnPending = SIZE_MAX;
uint64_t nearbyDrawnAtMs = 0;

constexpr int kWidth = 240;
constexpr int kMargin = 6;
constexpr uint16_t kBg = 0x0843;
constexpr uint16_t kBar = 0x1927;
constexpr uint16_t kMuted = 0xAD75;
constexpr uint16_t kYellow = 0xFF25;
constexpr uint16_t kMint = 0x6FF3;
constexpr uint16_t kRed = 0xFB0C;

uint64_t secondToneAtMs = 0;

void beep() {
  if (!M5.Speaker.begin()) return;  // 引き継ぎ元と同じく、鳴らす前に毎回確かめる
  M5.Speaker.tone(2093, 120);
  secondToneAtMs = nowMs() + 150;
}

void showMessage(uint16_t color, const std::string& a, const std::string& b = "", const std::string& c = "") {
  messageColor = color;
  messageLines[0] = a;
  messageLines[1] = b;
  messageLines[2] = c;
  screen = Screen::Message;
  screenUntilMs = nowMs() + cfg::kMessageMs;
  needsRedraw = true;
}

/** 画面の幅に収まるようにする（長い名前は「…」で切る） */
std::string fit(const std::string& s, int maxWidth) {
  return fitWithEllipsis(s, maxWidth, [](const std::string& t) { return M5.Display.textWidth(t.c_str()); });
}

void drawText(const std::string& s, int x, int y, uint16_t color) {
  M5.Display.setTextColor(color, kBg);
  M5.Display.drawString(fit(s, kWidth - x - kMargin).c_str(), x, y);
}

void drawStatusBar() {
  M5.Display.fillRect(0, 0, kWidth, 18, kBar);
  M5.Display.setFont(&fonts::efontJA_12);
  const bool wifi = WiFi.status() == WL_CONNECTED;
  M5.Display.setTextColor(wifi ? kMint : kRed, kBar);
  M5.Display.drawString(wifi ? "Wi-Fi ○" : "Wi-Fi ×", kMargin, 3);
  char buf[32];
  std::snprintf(buf, sizeof(buf), "未送信 %u 件", static_cast<unsigned>(queue.size()));
  M5.Display.setTextColor(queue.empty() ? kMuted : kYellow, kBar);
  M5.Display.drawString(buf, kWidth - kMargin - M5.Display.textWidth(buf), 3);
  M5.Display.setFont(&fonts::efontJA_16);
  drawnWifi = wifi;
  drawnPending = queue.size();
}

void drawScreen() {
  M5.Display.startWrite();
  M5.Display.fillScreen(kBg);
  M5.Display.setFont(&fonts::efontJA_16);
  M5.Display.setTextDatum(lgfx::textdatum_t::top_left);
  if (!configError.empty()) {
    drawText("設定がありません", kMargin, 24, kRed);
    drawText(configError + " を", kMargin, 50, TFT_WHITE);
    drawText("include/secrets.h に", kMargin, 72, TFT_WHITE);
    drawText("書いてください", kMargin, 94, TFT_WHITE);
    M5.Display.endWrite();
    return;
  }
  drawStatusBar();
  switch (screen) {
    case Screen::Idle:
      drawText("ももポ 名札", kMargin, 36, kYellow);
      drawText("近くの名札を探しています", kMargin, 62, TFT_WHITE);
      M5.Display.setFont(&fonts::efontJA_12);
      drawText("A: 情報  B: 近くの名札", kMargin, 116, kMuted);
      break;
    case Screen::Message:
      drawText(messageLines[0], kMargin, 36, messageColor);
      drawText(messageLines[1], kMargin, 62, TFT_WHITE);
      drawText(messageLines[2], kMargin, 88, TFT_WHITE);
      break;
    case Screen::Info: {
      M5.Display.setFont(&fonts::efontJA_12);
      char buf[64];
      drawText("ID " + beaconToHex(selfId), kMargin, 24, TFT_WHITE);
      const std::string ip = WiFi.status() == WL_CONNECTED ? std::string(WiFi.localIP().toString().c_str()) : "-";
      drawText("IP " + ip, kMargin, 40, TFT_WHITE);
      drawText(secrets::kServerUrl, kMargin, 56, TFT_WHITE);
      std::snprintf(buf, sizeof(buf), "しきい値 %d dBm / %lu 秒", cfg::kRssiThreshold,
                    static_cast<unsigned long>(cfg::kDwellMs / 1000));
      drawText(buf, kMargin, 72, TFT_WHITE);
      std::snprintf(buf, sizeof(buf), "空きメモリ %lu / 最大 %lu", static_cast<unsigned long>(ESP.getFreeHeap()),
                    static_cast<unsigned long>(ESP.getMaxAllocHeap()));
      drawText(buf, kMargin, 88, kMuted);
      std::snprintf(buf, sizeof(buf), "数えている途中 %u", static_cast<unsigned>(detector.trackingCount()));
      drawText(buf, kMargin, 104, kMuted);
      break;
    }
    case Screen::Nearby: {
      M5.Display.setFont(&fonts::efontJA_12);
      char buf[64];
      std::snprintf(buf, sizeof(buf), "近くの名札（しきい値 %d）", cfg::kRssiThreshold);
      drawText(buf, kMargin, 22, kYellow);
      const uint64_t now = nowMs();
      int y = 40;
      bool any = false;
      for (const auto& n : nearby) {
        if (!n.used || now - n.atMs > 5000) continue;
        any = true;
        std::snprintf(buf, sizeof(buf), "%s  %4d dBm  %s", beaconToHex(n.peer).c_str(), n.rssi,
                      n.rssi >= cfg::kRssiThreshold ? "近い" : "遠い");
        drawText(buf, kMargin, y, n.rssi >= cfg::kRssiThreshold ? kMint : kMuted);
        y += 16;
      }
      if (!any) drawText("見つかっていません", kMargin, 40, kMuted);
      nearbyDrawnAtMs = now;
      break;
    }
  }
  M5.Display.endWrite();
}

const char* ignoredReasonText(const std::string& reason) {
  if (reason == "no_owner") return "この名札に持ち主がいません";
  if (reason == "self") return "自分の名札でした";
  if (reason == "unknown_peer") return "相手の名札が未登録です";
  if (reason == "peer_disabled") return "相手の名札は使えません";
  if (reason == "peer_no_owner") return "相手の名札に持ち主がいません";
  return nullptr;
}

const char* rejectedHint(int status) {
  switch (status) {
    case 401: return "鍵が違います";
    case 403: return "この名札は無効です";
    case 404: return "URL が違います";
    case 400: return "送った内容が正しくありません";
    case 413: return "本文が大きすぎます";
    case 415: return "送る形式が違います";
    default: return "";
  }
}

// --- 送信 ---------------------------------------------------------------------

bool lastSendFailed = false;

SendResult post(const Pending& item) {
  const uint32_t age = ageSec(item.detectedAtMs, nowMs());
  const std::string body = buildEncounterBody(item.peer, age, item.rssi, item.durationSec);
  Serial.printf("Send: %s heap=%lu maxAlloc=%lu body=%s\n", endpoint.c_str(), static_cast<unsigned long>(ESP.getFreeHeap()),
                static_cast<unsigned long>(ESP.getMaxAllocHeap()), body.c_str());
  if (cfg::kPauseBleWhileSending) pauseBle();

  int status = -1;
  std::string response;
  {
    WiFiClient plain;
    WiFiClientSecure secure;
    HTTPClient http;
    http.setReuse(false);
    http.setConnectTimeout(cfg::kHttpConnectTimeoutMs);
    http.setTimeout(cfg::kHttpTimeoutMs);
    bool begun;
    if (useHttps) {
      secure.setCACert(kCaRoots);  // 証明書をルート証明書で確かめる（setInsecure は使わない）
      secure.setHandshakeTimeout(cfg::kHttpTimeoutMs / 1000);
      begun = http.begin(secure, endpoint.c_str());
    } else {
      begun = http.begin(plain, endpoint.c_str());
    }
    if (begun) {
      http.addHeader("Content-Type", "application/json");
      http.addHeader("Authorization", authHeader.c_str());  // 鍵は Serial に出さない
      status = http.POST(reinterpret_cast<uint8_t*>(const_cast<char*>(body.data())), body.size());
      if (status == 200) response = http.getString().c_str();
      if (status <= 0) Serial.printf("Send: failed %d %s\n", status, http.errorToString(status).c_str());
      http.end();
    }
  }

  if (cfg::kPauseBleWhileSending) resumeBle();
  Serial.printf("Send: status=%d response=%s heap=%lu\n", status, response.c_str(),
                static_cast<unsigned long>(ESP.getFreeHeap()));
  return classifyResponse(status, response);
}

void sendOne() {
  const Pending item = queue.front();
  const SendResult r = post(item);
  switch (r.outcome) {
    case SendOutcome::Recorded:
      queue.pop();
      scheduler.onDelivered();
      lastSendFailed = false;
      showMessage(kYellow, r.peerName, "さんと会った！");
      beep();
      break;
    case SendOutcome::Duplicate:
      queue.pop();
      scheduler.onDelivered();
      lastSendFailed = false;
      showMessage(kMint, r.peerName, "さんとは今日もう", "会っています");
      break;
    case SendOutcome::Ignored: {
      queue.pop();
      scheduler.onDelivered();
      lastSendFailed = false;
      const char* text = ignoredReasonText(r.reason);
      showMessage(kMuted, "記録できませんでした", text != nullptr ? text : r.reason);
      break;
    }
    case SendOutcome::Rejected: {
      queue.pop();  // やり直しても通らない
      scheduler.onDelivered();
      lastSendFailed = false;
      char code[24];
      std::snprintf(code, sizeof(code), "番号 %d", r.status);
      showMessage(kRed, "送れませんでした", code, rejectedHint(r.status));
      break;
    }
    case SendOutcome::RetryLater: {
      scheduler.onRetryLater(nowMs());
      // 30 秒ごとのやり直しのたびに出すとうるさいので、失敗に変わったときだけ出す（件数は上の帯に出ている）
      if (!lastSendFailed) {
        char detail[40];
        if (r.status <= 0) std::snprintf(detail, sizeof(detail), "サーバーにつながりません");
        else std::snprintf(detail, sizeof(detail), "サーバーの返事 %d", r.status);
        showMessage(kYellow, "あとで送ります", detail);
      }
      lastSendFailed = true;
      break;
    }
  }
}

// --- Wi-Fi --------------------------------------------------------------------

uint64_t wifiRetryAtMs = 0;

void startWifi() {
  WiFi.mode(WIFI_STA);
  // BLE と同時に使うので、Wi-Fi のモデムスリープは切らない（WiFi.setSleep(false) にしない）
  WiFi.setAutoReconnect(true);
  WiFi.begin(secrets::kWifiSsid, secrets::kWifiPassword);
  wifiRetryAtMs = nowMs() + cfg::kRetryMs;
}

void keepWifi(uint64_t now) {
  if (WiFi.status() == WL_CONNECTED || now < wifiRetryAtMs) return;
  Serial.printf("WiFi: not connected (status=%d); retrying\n", static_cast<int>(WiFi.status()));
  WiFi.disconnect();
  WiFi.begin(secrets::kWifiSsid, secrets::kWifiPassword);
  wifiRetryAtMs = now + cfg::kRetryMs;
}

uint64_t lastHousekeepingMs = 0;
uint64_t lastBleCheckMs = 0;

}  // namespace

void setup() {
  // LCD とブザーの初期化は stickc-plus-se と同じ（SE は M5GFX が StickCPlus として検出する）
  auto config = M5.config();
  config.serial_baudrate = 115200;
  config.internal_imu = false;
  config.internal_rtc = false;
  config.internal_mic = false;
  config.internal_spk = true;
  M5.begin(config);
  M5.Display.setRotation(3);
  M5.Display.setBrightness(cfg::kBrightness);
  M5.Speaker.setVolume(cfg::kBuzzerVolume);
  Serial.printf("Board: board=%d display=%dx%d\n", static_cast<int>(M5.getBoard()), M5.Display.width(),
                M5.Display.height());

  checkSecrets();
  if (!configError.empty()) {
    Serial.printf("Config: missing or invalid: %s (copy include/secrets_example.h to include/secrets.h)\n",
                  configError.c_str());
    drawScreen();
    return;
  }
  Serial.printf("Config: id=%s url=%s https=%d\n", beaconToHex(selfId).c_str(), endpoint.c_str(), useHttps);
  detector = Detector(DetectorConfig{cfg::kRssiThreshold, cfg::kDwellMs, cfg::kLostResetMs, cfg::kCooldownMs}, selfId);
  sightings = xQueueCreate(128, sizeof(Sighting));
  Serial.printf("Heap: before radio free=%lu maxAlloc=%lu\n", static_cast<unsigned long>(ESP.getFreeHeap()),
                static_cast<unsigned long>(ESP.getMaxAllocHeap()));
  startWifi();
  startBle();
  Serial.printf("Heap: after radio free=%lu maxAlloc=%lu\n", static_cast<unsigned long>(ESP.getFreeHeap()),
                static_cast<unsigned long>(ESP.getMaxAllocHeap()));
  drawScreen();
}

void loop() {
  M5.update();
  if (!configError.empty()) {
    delay(50);
    return;
  }
  const uint64_t now = nowMs();

  drainSightings();

  if (now - lastHousekeepingMs >= 1000) {
    lastHousekeepingMs = now;
    detector.prune(now);
    const size_t expired = queue.dropExpired(now, cfg::kMaxAgeSec);
    if (expired > 0) Serial.printf("Queue: dropped %u expired\n", static_cast<unsigned>(expired));
    keepWifi(now);
    if (droppedSightings > 0) {
      Serial.printf("BLE: dropped %lu sightings (queue full)\n", static_cast<unsigned long>(droppedSightings));
      droppedSightings = 0;
    }
  }
  if (now - lastBleCheckMs >= 5000) {
    lastBleCheckMs = now;
    keepBleRunning();
  }

  if (scheduler.shouldSend(now, WiFi.status() == WL_CONNECTED, !queue.empty())) sendOne();

  // ボタン
  if (M5.BtnA.wasPressed()) {
    screen = Screen::Info;
    screenUntilMs = nowMs() + cfg::kInfoMs;
    needsRedraw = true;
  }
  if (M5.BtnB.wasPressed()) {
    screen = screen == Screen::Nearby ? Screen::Idle : Screen::Nearby;
    screenUntilMs = nowMs() + 60000;
    needsRedraw = true;
  }

  // 画面
  const uint64_t t = nowMs();
  if (screen != Screen::Idle && t >= screenUntilMs) {
    screen = Screen::Idle;
    needsRedraw = true;
  }
  if (screen == Screen::Nearby && t - nearbyDrawnAtMs >= 500) needsRedraw = true;
  if (needsRedraw) {
    needsRedraw = false;
    drawScreen();
  } else if (drawnWifi != (WiFi.status() == WL_CONNECTED) || drawnPending != queue.size()) {
    M5.Display.startWrite();
    drawStatusBar();
    M5.Display.endWrite();
  }

  if (secondToneAtMs != 0 && t >= secondToneAtMs) {
    secondToneAtMs = 0;
    M5.Speaker.tone(2637, 180);
  }
  delay(5);
}
