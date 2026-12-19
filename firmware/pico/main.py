# 名札デバイス（Raspberry Pi Pico 2 W、MicroPython）。
# BLE で名乗りながら周りの名札を探し、「会った」と判定したら Wi-Fi でサーバーへ送る。反応は基板の LED。
# 判定・列・本文・返事の解釈は logic.py。ここはハードウェアとのつなぎだけを書く。
# 必要なファイル: main.py, logic.py, config.py, secrets.py（HTTPS で送るときは ca.pem も）

import time

import bluetooth
import machine
import network
import socket

import config
import logic

try:
    import secrets
except ImportError:
    secrets = None

_IRQ_SCAN_RESULT = 5
_IRQ_SCAN_DONE = 6

led = machine.Pin("LED", machine.Pin.OUT)
led.value(0)


def log(*args):
    print("[%d]" % (uptime.now() // 1000), *args)


# --- 時刻 ---
class Uptime:
    """電源が入ってからのミリ秒。ticks_ms() は約 12 日で一周するので、差分を足し込んで一周しない値を作る"""

    def __init__(self):
        self.last = time.ticks_ms()
        self.total = 0

    def now(self):
        t = time.ticks_ms()
        self.total += time.ticks_diff(t, self.last)
        self.last = t
        return self.total

    def at_ticks(self, ticks):
        """受信のときに記録した ticks_ms() を、稼働時間に直す"""
        now = self.now()
        return now - time.ticks_diff(self.last, ticks)


uptime = Uptime()


# --- LED ---
def blink(times):
    for _ in range(times):
        led.value(1)
        time.sleep_ms(config.BLINK_ON_MS)
        led.value(0)
        time.sleep_ms(config.BLINK_OFF_MS)


def blink_error_forever():
    """設定が無い・正しくないときは、速い点滅を続ける"""
    while True:
        led.toggle()
        time.sleep_ms(100)


# --- 設定の確認 ---
def check_secrets():
    if secrets is None:
        return "secrets.py がありません"
    if not getattr(secrets, "WIFI_SSID", ""):
        return "WIFI_SSID が空です"
    if logic.split_url(getattr(secrets, "SERVER_URL", "")) is None:
        return "SERVER_URL が正しくありません"
    if logic.beacon_from_hex(getattr(secrets, "BEACON_ID", "")) is None:
        return "BEACON_ID が正しくありません（小文字の 16 進 12 文字）"
    if not logic.is_valid_key(getattr(secrets, "DEVICE_KEY", "")):
        return "DEVICE_KEY が正しくありません（43 文字）"
    return None


error = check_secrets()
if error is not None:
    print("設定がありません:", error, "（secrets_example.py を secrets.py に写して値を書いてください）")
    blink_error_forever()

SELF_ID = logic.beacon_from_hex(secrets.BEACON_ID)
URL = logic.split_url(secrets.SERVER_URL)  # (https, host, port, path)

# --- BLE ---
# 受信は IRQ（スケジューラーから呼ばれる）で受け取り、ここにためる。判定はメインのループで行う
sightings = []
MAX_SIGHTINGS = 128
dropped_sightings = 0
scan_done = False


def on_ble_irq(event, data):
    global dropped_sightings, scan_done
    if event == _IRQ_SCAN_RESULT:
        addr_type, addr, adv_type, rssi, adv_data = data
        peer = logic.parse_adv_data(adv_data)  # adv_data は使い回される内部の領域なので、ここで読み切る
        if peer is None:
            return
        if len(sightings) >= MAX_SIGHTINGS:
            dropped_sightings += 1
            return
        sightings.append((peer, rssi, time.ticks_ms()))
    elif event == _IRQ_SCAN_DONE:
        scan_done = True


ble = bluetooth.BLE()
ble.active(True)
ble.irq(on_ble_irq)
ADV_DATA = logic.build_adv_data(SELF_ID)


def start_advertising():
    ble.gap_advertise(config.ADV_INTERVAL_US, adv_data=ADV_DATA, connectable=False)


def start_scan():
    global scan_done
    scan_done = False
    # 0 = 止めるまで探し続ける。passive（相手に問い合わせない）
    ble.gap_scan(0, config.SCAN_INTERVAL_US, config.SCAN_WINDOW_US, False)


def stop_ble():
    ble.gap_scan(None)
    ble.gap_advertise(None)


# --- Wi-Fi ---
wlan = network.WLAN(network.STA_IF)
wlan.active(True)


def connect_wifi():
    try:
        wlan.disconnect()
    except OSError:
        pass
    wlan.connect(secrets.WIFI_SSID, secrets.WIFI_PASSWORD)


# --- HTTPS ---
tls_context = None
clock_synced = False


def get_tls_context():
    """証明書を ca.pem のルート証明書で確かめる。MicroPython 1.23 以降の tls モジュールを使う"""
    global tls_context
    if tls_context is None:
        import tls

        ctx = tls.SSLContext(tls.PROTOCOL_TLS_CLIENT)
        ctx.verify_mode = tls.CERT_REQUIRED
        with open("ca.pem", "rb") as f:
            ctx.load_verify_locations(f.read())
        tls_context = ctx
    return tls_context


def sync_clock():
    """証明書の有効期間を確かめるのに時計が要る（起動直後の時計は 2021 年）。NTP で合わせる"""
    global clock_synced
    if clock_synced:
        return True
    try:
        import ntptime

        ntptime.settime()
        clock_synced = True
        log("NTP: 時計を合わせました", time.gmtime())
    except Exception as e:
        log("NTP: 失敗", repr(e))
    return clock_synced


def http_post(make_body):
    """POST して (番号, 本文) を返す。本文は、つながってから make_body() で作る（ageSec に接続の準備の時間も入れるため）。
    HTTP/1.0 と Connection: close で送り、切れるまで読む（chunked を避ける）"""
    https, host, port, path = URL
    if https and not sync_clock():
        return (0, b"")
    ai = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)[0]
    s = socket.socket(ai[0], socket.SOCK_STREAM, ai[2])
    s.settimeout(config.HTTP_TIMEOUT_SEC)
    try:
        s.connect(ai[-1])
        if https:
            s = get_tls_context().wrap_socket(s, server_hostname=host)
        default_port = 443 if https else 80
        host_header = host if port == default_port else "%s:%d" % (host, port)
        body = make_body()
        log("送信:", body)
        data = body.encode("utf-8")
        head = (
            "POST %s HTTP/1.0\r\n"
            "Host: %s\r\n"
            "Content-Type: application/json\r\n"
            "Authorization: Bearer %s\r\n"
            "Content-Length: %d\r\n"
            "Connection: close\r\n"
            "\r\n"
        ) % (path, host_header, secrets.DEVICE_KEY, len(data))
        s.write(head.encode("utf-8"))
        s.write(data)
        raw = b""
        while len(raw) < 8192:
            try:
                chunk = s.read(1024)
            except OSError:
                if raw:
                    break  # 切れ方が乱暴でも、ここまで読めていれば使う
                raise
            if not chunk:
                break
            raw += chunk
    finally:
        s.close()
    return logic.parse_http_response(raw)


# --- 判定と列 ---
detector = logic.Detector(config.RSSI_THRESHOLD, config.DWELL_MS, config.LOST_RESET_MS, config.COOLDOWN_MS,
                          SELF_ID, config.MAX_TRACKS, config.MAX_COOLDOWNS)
queue = logic.PendingQueue(config.QUEUE_CAPACITY)
scheduler = logic.SendScheduler(config.RETRY_MS)


def drain_sightings():
    global sightings
    if not sightings:
        return
    items = sightings
    sightings = []
    for peer, rssi, ticks in items:
        found = detector.observe(peer, rssi, uptime.at_ticks(ticks))
        if found is None:
            continue
        peer, avg, duration, at_ms = found
        dropped = queue.push((peer, at_ms, avg, duration))
        log("会った:", logic.beacon_to_hex(peer), "rssi", avg, "秒", duration, "未送信", len(queue),
            "（古いものを捨てた）" if dropped else "")


def send_one():
    peer, at_ms, rssi, duration = queue.front()

    def make_body():
        return logic.build_body(peer, logic.age_sec(at_ms, uptime.now()), rssi, duration)

    if config.PAUSE_BLE_WHILE_SENDING:
        stop_ble()
    try:
        status, resp = http_post(make_body)
    except Exception as e:
        log("送信: 失敗", repr(e))
        status, resp = (0, b"")
    if config.PAUSE_BLE_WHILE_SENDING:
        start_advertising()
        start_scan()
    kind, detail = logic.classify_response(status, resp)
    log("返事:", status, kind, detail)
    if kind == logic.RETRY_LATER:
        scheduler.on_retry_later(uptime.now())
        return
    queue.pop()
    scheduler.on_delivered()
    if kind == logic.RECORDED:
        blink(3)
    elif kind == logic.DUPLICATE:
        blink(1)
    # ignored と 4xx は反応しない（429 以外の 4xx は列から外す。429 は上の RETRY_LATER で列に残る。理由は log に出る）


def main():
    global dropped_sightings
    log("起動: id", logic.beacon_to_hex(SELF_ID), "url", secrets.SERVER_URL)
    start_advertising()
    start_scan()
    connect_wifi()
    wifi_retry_at = uptime.now() + config.RETRY_MS
    last_housekeeping = 0
    was_connected = False
    while True:
        try:
            now = uptime.now()
            drain_sightings()
            if now - last_housekeeping >= 1000:
                last_housekeeping = now
                detector.prune(now)
                expired = queue.drop_expired(now, config.MAX_AGE_SEC)
                if expired:
                    log("列: 7 日を過ぎた", expired, "件を捨てました")
                connected = wlan.isconnected()
                if connected != was_connected:
                    log("Wi-Fi:", "つながりました " + wlan.ifconfig()[0] if connected else "切れました")
                    was_connected = connected
                if not connected and now >= wifi_retry_at:
                    log("Wi-Fi: つなぎ直します status", wlan.status())
                    connect_wifi()
                    wifi_retry_at = now + config.RETRY_MS
                if scan_done:
                    log("BLE: 探すのが止まったので、また始めます")
                    start_scan()
                if dropped_sightings:
                    log("BLE: 受信を", dropped_sightings, "件捨てました（ためる場所がいっぱい）")
                    dropped_sightings = 0
            if scheduler.should_send(now, wlan.isconnected(), len(queue) > 0):
                send_one()
            time.sleep_ms(20)
        except Exception as e:
            log("エラー:", repr(e))
            time.sleep_ms(1000)


main()
