# logic.py のテスト。Pico には置かない。
# PC の Python（CPython 3）で動かす: python tests/test_logic.py（firmware/pico で実行）
# CPython で確かめられるのは logic.py の考え方と構文だけで、MicroPython での動きは確かめていない。

import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))

import logic  # noqa: E402

SELF = bytes([0x11, 0x22, 0x33, 0x44, 0x55, 0x66])
A = bytes([0xA1, 0xB2, 0xC3, 0xD4, 0xE5, 0xF6])
B = bytes([0x0F, 0x9E, 0x8D, 0x7C, 0x6B, 0x5A])


def make_detector():
    return logic.Detector(-70, 3000, 2000, 600000, SELF, 16, 32)


def test_payload():
    p = logic.build_payload(A)
    assert p == bytes([0xFF, 0xFF, 0x4D, 0x50, 0x01, 0xA1, 0xB2, 0xC3, 0xD4, 0xE5, 0xF6])
    assert logic.parse_payload(p) == A
    assert logic.parse_payload(p[:10]) is None
    assert logic.parse_payload(b"\xff\xff\x4d\x50\x02" + A) is None
    assert logic.parse_payload(b"\xff\xff\x4e\x50\x01" + A) is None
    adv = logic.build_adv_data(A)
    assert adv == bytes([2, 1, 6, 12, 0xFF]) + p
    assert len(adv) <= 31
    assert logic.parse_adv_data(adv) == A
    assert logic.parse_adv_data(memoryview(adv)) == A
    # ほかの AD の後ろにあっても見つける。壊れた長さでは止まる
    other = bytes([3, 0x03, 0xAA, 0xFE, 4, 0xFF, 0x4C, 0x00, 0x01])
    assert logic.parse_adv_data(other + bytes([12, 0xFF]) + p) == A
    assert logic.parse_adv_data(other) is None
    assert logic.parse_adv_data(bytes([30, 0xFF]) + p) is None
    assert logic.parse_adv_data(b"") is None
    assert logic.parse_adv_data(bytes([0, 0, 0])) is None


def test_hex():
    assert logic.beacon_from_hex("a1b2c3d4e5f6") == A
    assert logic.beacon_to_hex(B) == "0f9e8d7c6b5a"
    assert logic.beacon_from_hex("A1B2C3D4E5F6") is None
    assert logic.beacon_from_hex("a1b2c3d4e5f") is None
    assert logic.beacon_from_hex("a1b2c3d4e5fg") is None
    assert logic.beacon_from_hex(None) is None


def test_detector_basic():
    d = make_detector()
    for t in range(0, 3000, 500):
        assert d.observe(A, -60, 1000 + t) is None
    found = d.observe(A, -50, 4000)
    assert found == (A, -59, 3, 4000), found
    assert not d.tracks
    for t in range(4500, 604000, 1000):
        assert d.observe(A, -40, t) is None
    assert d.in_cooldown(A, 603999)
    assert not d.in_cooldown(A, 604000)
    assert d.observe(A, -60, 604000) is None
    assert d.observe(A, -60, 605500) is None
    assert d.observe(A, -60, 607000) is not None


def test_detector_reset():
    d = make_detector()
    assert d.observe(A, -60, 0) is None
    assert d.observe(A, -60, 1000) is None
    assert d.observe(A, -60, 2999) is None
    assert d.observe(A, -60, 3000) is not None
    d = make_detector()
    assert d.observe(A, -60, 0) is None
    assert d.observe(A, -60, 1000) is None
    assert d.observe(A, -60, 3000) is None  # 2000ms あいたので数え直し
    assert d.observe(A, -60, 5500) is None  # また数え直し
    assert d.observe(A, -60, 7000) is None
    assert d.observe(A, -60, 8000) is None
    found = d.observe(A, -60, 8500)
    assert found is not None and found[2] == 3


def test_detector_weak_self_many():
    d = make_detector()
    assert d.observe(A, -60, 0) is None
    assert d.observe(A, -71, 1000) is None
    assert d.observe(A, -80, 2000) is None
    assert d.observe(A, -60, 2500) is None
    assert d.observe(A, -60, 4000) is None
    assert d.observe(A, -70, 5500) is not None  # しきい値ちょうどは「近い」
    for t in range(0, 6000, 500):
        assert d.observe(SELF, -30, t) is None
    d = make_detector()
    assert d.observe(A, -60, 0) is None
    assert d.observe(B, -60, 500) is None
    assert d.observe(A, -60, 1500) is None
    assert d.observe(B, -60, 2000) is None
    assert d.observe(A, -60, 3000)[0] == A
    assert d.observe(B, -60, 3500)[0] == B
    many = make_detector()
    for i in range(40):
        many.observe(bytes([0, 0, 0, 0, 0, i]), -60, i * 10)
    assert len(many.tracks) == 16
    many.prune(10000)
    assert not many.tracks
    cd = make_detector()
    for i in range(40):
        peer = bytes([0, 0, 0, 0, 1, i])
        t0 = i * 10000
        cd.observe(peer, -60, t0)
        assert cd.observe(peer, -60, t0 + 1500) is None
        assert cd.observe(peer, -60, t0 + 3000) is not None
    assert len(cd.cooldowns) == 32
    assert cd.in_cooldown(bytes([0, 0, 0, 0, 1, 39]), 400000)


def test_queue():
    assert logic.age_sec(1000, 1999) == 0
    assert logic.age_sec(1000, 2000) == 1
    assert logic.age_sec(5000, 1000) == 0
    q = logic.PendingQueue(50)
    for i in range(50):
        assert not q.push((A, i * 1000, -60, 3))
    assert q.push((A, 50000, -60, 3))
    assert len(q) == 50
    assert q.front()[1] == 1000
    q2 = logic.PendingQueue(50)
    q2.push((A, 0, None, 3))
    q2.push((A, 1000, None, 3))
    q2.push((A, 100000, None, 3))
    now = 1000 + 604800 * 1000
    assert q2.drop_expired(now, 604800) == 1
    assert q2.front()[1] == 1000
    assert q2.drop_expired(now + 1000, 604800) == 1
    q2.pop()
    q2.pop()
    assert len(q2) == 0


def test_scheduler():
    s = logic.SendScheduler(30000)
    assert not s.should_send(0, False, True)
    assert not s.should_send(0, True, False)
    assert s.should_send(0, True, True)
    s.on_retry_later(1000)
    assert not s.should_send(30999, True, True)
    assert s.should_send(31000, True, True)
    s.on_delivered()
    assert s.should_send(31001, True, True)


def test_body_and_url():
    assert logic.build_body(A, 12, -48, 3) == '{"peerBeaconId":"a1b2c3d4e5f6","ageSec":12,"rssi":-48,"durationSec":3}'
    assert logic.build_body(A, 0, None, 3) == '{"peerBeaconId":"a1b2c3d4e5f6","ageSec":0,"durationSec":3}'
    assert logic.build_body(A, 0, 21, 3) == '{"peerBeaconId":"a1b2c3d4e5f6","ageSec":0,"durationSec":3}'
    assert logic.build_body(A, 999999, -127, 100000) == (
        '{"peerBeaconId":"a1b2c3d4e5f6","ageSec":604800,"rssi":-127,"durationSec":86400}')
    assert logic.split_url("http://192.168.0.10:5173") == (False, "192.168.0.10", 5173, "/api/device/encounters")
    assert logic.split_url("http://192.168.0.10:5173/") == (False, "192.168.0.10", 5173, "/api/device/encounters")
    assert logic.split_url("https://momopo.example.workers.dev") == (
        True, "momopo.example.workers.dev", 443, "/api/device/encounters")
    assert logic.split_url("http://example.com") == (False, "example.com", 80, "/api/device/encounters")
    assert logic.split_url("https://") is None
    assert logic.split_url("ftp://x") is None
    assert logic.split_url("http://x:abc") is None
    assert logic.split_url("") is None
    assert logic.is_valid_key("Zk3v" + "a" * 39)
    assert not logic.is_valid_key("Zk3v" + "a" * 38)
    assert not logic.is_valid_key("Zk3v" + "a" * 38 + "=")


def test_response():
    raw = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"ok\":true}"
    assert logic.parse_http_response(raw) == (200, b'{"ok":true}')
    assert logic.parse_http_response(b"HTTP/1.0 503 Service Unavailable\r\n\r\n") == (503, b"")
    assert logic.parse_http_response(b"garbage") == (0, b"")
    assert logic.parse_http_response(b"") == (0, b"")
    body = '{"ok":true,"result":"recorded","peerName":"もも"}'.encode("utf-8")
    assert logic.classify_response(200, body) == (logic.RECORDED, "もも")
    assert logic.classify_response(200, b'{"ok":true,"result":"duplicate","peerName":"\\u308a\\u3093\\u3054"}') == (
        logic.DUPLICATE, "りんご")
    assert logic.classify_response(200, b'{"ok":true,"result":"ignored","reason":"unknown_peer"}') == (
        logic.IGNORED, "unknown_peer")
    assert logic.classify_response(200, b"<html>login</html>")[0] == logic.RETRY_LATER
    assert logic.classify_response(200, b"[1]")[0] == logic.RETRY_LATER
    assert logic.classify_response(200, b'{"result":"other"}')[0] == logic.RETRY_LATER
    for code in (400, 401, 403, 404, 413, 415):
        assert logic.classify_response(code, b"") == (logic.REJECTED, code)
    for code in (0, 301, 500, 503):
        assert logic.classify_response(code, b"")[0] == logic.RETRY_LATER
    # 429（サーバーのレート制限）は 4xx でも列に残してやり直す
    assert logic.classify_response(429, b'{"ok":false,"error":"rate_limited"}') == (logic.RETRY_LATER, 429)
    long_name = "も" * 100
    kind, name = logic.classify_response(200, ('{"result":"recorded","peerName":"%s"}' % long_name).encode("utf-8"))
    assert kind == logic.RECORDED and len(name.encode("utf-8")) == 120


def main():
    tests = [
        test_payload, test_hex, test_detector_basic, test_detector_reset, test_detector_weak_self_many,
        test_queue, test_scheduler, test_body_and_url, test_response,
    ]
    for t in tests:
        t()
        print("ok", t.__name__)
    print("%d tests passed" % len(tests))


main()
