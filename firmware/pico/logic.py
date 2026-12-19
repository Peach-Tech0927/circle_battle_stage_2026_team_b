# ハードウェアに依らない部分（判定・列・ageSec・名乗りのデータ・送る本文・返事の解釈）。
# MicroPython でも CPython でも動くよう、標準の json だけを使い、凝った書き方は避けている。
# 時刻はすべて「電源が入ってからのミリ秒」（整数）を引数で受け取る。time.ticks_ms() は約 12 日で一周するので、
# main.py で差分を足し込んだ稼働時間を作って渡す。

import json

# --- BLE で名乗るデータ（Manufacturer Specific Data の 11 バイト） ---
# 0-1: FF FF（会社の番号。試作用の値） 2-3: 4D 50（"MP"） 4: 01（形の版） 5-10: beacon_id
PAYLOAD_HEADER = b"\xff\xff\x4d\x50\x01"
PAYLOAD_LENGTH = 11

MAX_DURATION_SEC = 86400
MIN_RSSI = -127
MAX_RSSI = 20
MAX_PEER_NAME_BYTES = 120

_HEX = "0123456789abcdef"


def beacon_from_hex(text):
    """小文字の 16 進 12 文字を 6 バイトにする。形が違えば None（大文字はサーバーと同じく受け付けない）"""
    if not isinstance(text, str) or len(text) != 12:
        return None
    out = bytearray(6)
    for i in range(6):
        hi = _HEX.find(text[i * 2])
        lo = _HEX.find(text[i * 2 + 1])
        if hi < 0 or lo < 0:
            return None
        out[i] = hi * 16 + lo
    return bytes(out)


def beacon_to_hex(beacon):
    return "".join(["%02x" % b for b in beacon])


def build_payload(beacon):
    return PAYLOAD_HEADER + bytes(beacon)


def build_adv_data(beacon):
    """名乗りの全体。Flags（一般に見つけられる・BR/EDR なし）と Manufacturer Specific Data"""
    payload = build_payload(beacon)
    return bytes([2, 0x01, 0x06, 1 + len(payload), 0xFF]) + payload


def parse_payload(data):
    """Manufacturer Specific Data（会社の番号から）を読む。目印と版が合えば beacon_id（6 バイト）、違えば None"""
    if data is None or len(data) < PAYLOAD_LENGTH:
        return None
    if bytes(data[0:5]) != PAYLOAD_HEADER:
        return None
    return bytes(data[5:11])


def parse_adv_data(adv):
    """受信した名乗りの全体から、ももポの名札の beacon_id を探す。無ければ None"""
    i = 0
    n = len(adv)
    while i + 1 < n:
        length = adv[i]
        if length == 0:
            break
        if i + 1 + length > n:
            break
        if adv[i + 1] == 0xFF:
            found = parse_payload(adv[i + 2:i + 1 + length])
            if found is not None:
                return found
        i += 1 + length
    return None


# --- 判定 ---
class Detector:
    """
    相手ごとに「近い状態が続いている時間」を数える。
    - しきい値未満の受信は、受信が無いのと同じに扱う。
    - 近い受信の間隔が lost_reset_ms 以上あいたら、数え直す。
    - dwell_ms 以上続いたら判定し、その相手は cooldown_ms のあいだ数えない。
    - 自分の beacon_id は数えない。
    判定したら (peer, rssi, duration_sec, at_ms) を返す。rssi は近い受信の平均（四捨五入）。
    """

    def __init__(self, threshold, dwell_ms, lost_reset_ms, cooldown_ms, self_id, max_tracks=16, max_cooldowns=32):
        self.threshold = threshold
        self.dwell_ms = dwell_ms
        self.lost_reset_ms = lost_reset_ms
        self.cooldown_ms = cooldown_ms
        self.self_id = self_id
        self.max_tracks = max_tracks
        self.max_cooldowns = max_cooldowns
        # peer -> [streak_start_ms, last_strong_ms, rssi_sum, rssi_count]
        self.tracks = {}
        # peer -> until_ms
        self.cooldowns = {}

    def in_cooldown(self, peer, now_ms):
        until = self.cooldowns.get(peer)
        return until is not None and now_ms < until

    def _start_cooldown(self, peer, now_ms):
        if peer not in self.cooldowns and len(self.cooldowns) >= self.max_cooldowns:
            for key in list(self.cooldowns.keys()):
                if self.cooldowns[key] <= now_ms:
                    del self.cooldowns[key]
            if len(self.cooldowns) >= self.max_cooldowns:
                # あふれたら、いちばん早く期限が来る相手を捨てる
                earliest = None
                for key in self.cooldowns:
                    if earliest is None or self.cooldowns[key] < self.cooldowns[earliest]:
                        earliest = key
                del self.cooldowns[earliest]
        self.cooldowns[peer] = now_ms + self.cooldown_ms

    def observe(self, peer, rssi, now_ms):
        if peer == self.self_id:
            return None
        if rssi < self.threshold:
            return None
        if self.in_cooldown(peer, now_ms):
            return None
        track = self.tracks.get(peer)
        if track is not None and now_ms - track[1] >= self.lost_reset_ms:
            track = None  # 途中で見失ったので数え直す
        if track is None:
            if peer not in self.tracks and len(self.tracks) >= self.max_tracks:
                # あふれたら、いちばん長く近い受信が無い相手を捨てる
                oldest = None
                for key in self.tracks:
                    if oldest is None or self.tracks[key][1] < self.tracks[oldest][1]:
                        oldest = key
                del self.tracks[oldest]
            track = [now_ms, now_ms, 0, 0]
            self.tracks[peer] = track
        track[1] = now_ms
        track[2] += rssi
        track[3] += 1
        if now_ms - track[0] < self.dwell_ms:
            return None
        mean = track[2] / track[3]
        if mean < 0:
            avg = -int(-mean + 0.5)
        else:
            avg = int(mean + 0.5)
        duration = (now_ms - track[0]) // 1000
        del self.tracks[peer]
        self._start_cooldown(peer, now_ms)
        return (peer, avg, duration, now_ms)

    def prune(self, now_ms):
        for key in list(self.tracks.keys()):
            if now_ms - self.tracks[key][1] >= self.lost_reset_ms:
                del self.tracks[key]
        for key in list(self.cooldowns.keys()):
            if self.cooldowns[key] <= now_ms:
                del self.cooldowns[key]


# --- 列 ---
def age_sec(detected_at_ms, now_ms):
    """何秒前に会ったか（切り捨て）。時刻が逆転していたら 0"""
    if now_ms <= detected_at_ms:
        return 0
    return (now_ms - detected_at_ms) // 1000


class PendingQueue:
    """送れずにためておく列。要素は (peer, detected_at_ms, rssi, duration_sec)。古い順"""

    def __init__(self, capacity):
        self.capacity = capacity
        self.items = []

    def push(self, item):
        """後ろに足す。満杯なら先頭（いちばん古いもの）を捨てて足し、捨てたら True"""
        dropped = False
        if len(self.items) >= self.capacity:
            self.items.pop(0)
            dropped = True
        self.items.append(item)
        return dropped

    def __len__(self):
        return len(self.items)

    def front(self):
        return self.items[0]

    def pop(self):
        if self.items:
            self.items.pop(0)

    def drop_expired(self, now_ms, max_age_sec):
        dropped = 0
        while self.items and age_sec(self.items[0][1], now_ms) > max_age_sec:
            self.items.pop(0)
            dropped += 1
        return dropped


# --- 送るタイミング ---
class SendScheduler:
    """Wi-Fi につながっていればすぐ送る。送れなかったら retry_ms あけてから試す"""

    def __init__(self, retry_ms):
        self.retry_ms = retry_ms
        self.waiting = False
        self.next_at_ms = 0

    def should_send(self, now_ms, wifi_connected, has_pending):
        if not wifi_connected or not has_pending:
            return False
        return (not self.waiting) or now_ms >= self.next_at_ms

    def on_delivered(self):
        self.waiting = False

    def on_retry_later(self, now_ms):
        self.waiting = True
        self.next_at_ms = now_ms + self.retry_ms


# --- 送る本文と URL ---
def build_body(peer, age, rssi, duration_sec):
    """
    POST /api/device/encounters の本文。サーバーは余分な項目や範囲外の値を 400 で断るので、ここで範囲に収める。
    rssi は -127〜20 のときだけ入れる（None や範囲外は省く）
    """
    if age > 604800:
        age = 604800
    if age < 0:
        age = 0
    if duration_sec > MAX_DURATION_SEC:
        duration_sec = MAX_DURATION_SEC
    if duration_sec < 0:
        duration_sec = 0
    if rssi is not None and MIN_RSSI <= rssi <= MAX_RSSI:
        return '{"peerBeaconId":"%s","ageSec":%d,"rssi":%d,"durationSec":%d}' % (
            beacon_to_hex(peer), age, rssi, duration_sec)
    return '{"peerBeaconId":"%s","ageSec":%d,"durationSec":%d}' % (beacon_to_hex(peer), age, duration_sec)


def split_url(server_url):
    """
    サーバーの URL（末尾の / は省いてよい）を (https か, ホスト, ポート, パス) にする。パスは API の分を足したもの。
    http:// か https:// で始まらない・ホストが無いときは None
    """
    if server_url.startswith("https://"):
        https = True
        rest = server_url[8:]
    elif server_url.startswith("http://"):
        https = False
        rest = server_url[7:]
    else:
        return None
    while rest.endswith("/"):
        rest = rest[:-1]
    slash = rest.find("/")
    if slash >= 0:
        hostport = rest[:slash]
        base_path = rest[slash:]
    else:
        hostport = rest
        base_path = ""
    if not hostport:
        return None
    port = 443 if https else 80
    colon = hostport.find(":")
    if colon >= 0:
        try:
            port = int(hostport[colon + 1:])
        except ValueError:
            return None
        hostport = hostport[:colon]
        if not hostport:
            return None
    return (https, hostport, port, base_path + "/api/device/encounters")


def is_valid_key(key):
    """鍵は base64url の 43 文字（サーバーの randomToken の形）"""
    if not isinstance(key, str) or len(key) != 43:
        return False
    for ch in key:
        if not (("0" <= ch <= "9") or ("a" <= ch <= "z") or ("A" <= ch <= "Z") or ch == "-" or ch == "_"):
            return False
    return True


# --- 返事 ---
RECORDED = "recorded"
DUPLICATE = "duplicate"
IGNORED = "ignored"
REJECTED = "rejected"  # 429 以外の 4xx。やり直しても通らないので列から外す
RETRY_LATER = "retry"  # 通信の失敗・5xx・429・読めない応答など。列に残す


def truncate_utf8(text, max_bytes):
    data = text.encode("utf-8")
    if len(data) <= max_bytes:
        return text
    end = max_bytes
    while end > 0 and (data[end] & 0xC0) == 0x80:
        end -= 1
    return data[:end].decode("utf-8")


def parse_http_response(raw):
    """HTTP の応答（ヘッダーと本文）から (番号, 本文の bytes) を取り出す。読めなければ (0, b"")"""
    head_end = raw.find(b"\r\n\r\n")
    if head_end < 0:
        return (0, b"")
    status_line = raw[:raw.find(b"\r\n")]
    parts = status_line.split(b" ")
    if len(parts) < 2 or not parts[0].startswith(b"HTTP/"):
        return (0, b"")
    try:
        status = int(parts[1])
    except ValueError:
        return (0, b"")
    return (status, raw[head_end + 4:])


def classify_response(status, body):
    """
    HTTP の番号と本文から、次にすることを (種類, 名前か理由) で返す。
    200 でも本文が読めない・result が分からないときは、間に入った機器（ログイン画面を出す Wi-Fi など）の応答かもしれないので、
    列に残してやり直す（サーバーに届いていた場合も、送り直しは duplicate になるだけ）。3xx も同じ。
    429（送りすぎ。サーバーのレート制限）は、待てば通るので列に残す。Retry-After は読まず、いつもの間隔でやり直す。
    """
    if status == 429:
        return (RETRY_LATER, status)
    if 400 <= status < 500:
        return (REJECTED, status)
    if status != 200:
        return (RETRY_LATER, status)
    try:
        if isinstance(body, bytes):
            body = body.decode("utf-8")
        data = json.loads(body)
    except Exception:
        return (RETRY_LATER, "bad_response")
    if not isinstance(data, dict):
        return (RETRY_LATER, "bad_response")
    result = data.get("result")
    if result == RECORDED or result == DUPLICATE:
        name = data.get("peerName")
        if not isinstance(name, str):
            name = "?"
        return (result, truncate_utf8(name, MAX_PEER_NAME_BYTES))
    if result == IGNORED:
        reason = data.get("reason")
        if not isinstance(reason, str):
            reason = "unknown"
        return (IGNORED, reason)
    return (RETRY_LATER, "bad_response")
