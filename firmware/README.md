# firmware

名札デバイスのファームウェアです。2 種類の基板を、どちらも対等な名札として使います。互いに BLE で見つけ合い、それぞれが Wi-Fi でサーバーへ「会った」を送ります。通信の形は `docs/encounter-design.html` の「デバイスの動き」と「デバイスが使う API」で決めています。

- このフォルダは pnpm workspaces の対象外です。
- 秘密情報（Wi-Fi・サーバーの URL・デバイスの ID・鍵）は `secrets.*` という名前のファイルに分け、リポジトリに入れません（直下の `.gitignore` の `firmware/**/secrets.*` で除外済み）。見本は `secrets_example.*` です。

| フォルダ  | 基板                                 | 言語                         | 反応                                            |
| --------- | ------------------------------------ | ---------------------------- | ----------------------------------------------- |
| `stickc/` | M5StickC Plus SE（K016-P-SE、ESP32） | Arduino（PlatformIO、C++17） | 画面に相手の名前などを出す。`recorded` でブザー |
| `pico/`   | Raspberry Pi Pico 2 W                | MicroPython                  | 基板の LED（`recorded` 3 回、`duplicate` 1 回） |

## 動き（2 本で共通）

1. BLE の Manufacturer Specific Data に 11 バイト（`FF FF` `4D 50` `01` + デバイスの ID 6 バイト）を入れて名乗りながら、周りの名乗りを探す。目印と版が合う相手だけを数える。
2. 相手の RSSI がしきい値以上の状態が 3 秒続いたら「会った」。途中で 2 秒以上届かなければ数え直す（しきい値未満の受信も「届かない」と同じに扱う）。同じ相手は、判定から 10 分間は数えない。
3. 会った相手を、メモリの列にためる（50 件まで。あふれたら古いものから捨てる。7 日を過ぎたものも捨てる）。
4. Wi-Fi につながっていればすぐ `POST /api/device/encounters` で送る。だめなら 30 秒おきに試す。本文の `ageSec` は「判定してから送るまでの秒数」。
5. 返事が 200 なら列から外して反応する。429 以外の 4xx も列から外す（やり直しても通らない）。429（送りすぎ。サーバーのレート制限）・通信の失敗・5xx・読めない応答・3xx は列に残して、30 秒後にやり直す（429 の `Retry-After` は読まない）。

## デバイスを登録して、ID と鍵を得る

1. 運営の人がログインし、運営の画面の「デバイス」（`/admin/devices`）を開く。
2. 「デバイスを登録する」に名前（例: `StickC 1 号機`）を入れて「登録する」を押す。
3. 「登録しました」の下に「デバイスの ID」（小文字の 16 進 12 文字）と「鍵」（43 文字）が出る。**鍵が出るのはこの 1 回だけ**なので、すぐ秘密情報のファイルに写す。ページを離れると二度と出ない（分からなくなったら、そのデバイスを無効にして登録し直す）。
4. 一覧のそのデバイスで「持ち主」を選んで「割り当てる」を押す。持ち主のいない名札が送った出会いは `ignored`（`no_owner`）になる。

試すには、持ち主の違う 2 台が要ります（自分自身との出会いは記録されません）。

## 秘密情報のファイルを作る

StickC:

```sh
cd firmware/stickc
cp include/secrets_example.h include/secrets.h
# include/secrets.h を開いて、kWifiSsid・kWifiPassword・kServerUrl・kBeaconId・kDeviceKey を書く
```

Pico 2 W:

```sh
cd firmware/pico
cp secrets_example.py secrets.py
# secrets.py を開いて、WIFI_SSID・WIFI_PASSWORD・SERVER_URL・BEACON_ID・DEVICE_KEY を書く
```

- `secrets.h` が無いと、StickC は見本のままビルドされ、起動すると画面に「設定がありません」と出ます。Pico は `secrets.py` が無い・値が正しくないと、LED が速く点滅し続け、シリアルに理由を出します。
- `git status` に `secrets.h` / `secrets.py` が出ないことを確かめてください（`git check-ignore -v firmware/stickc/include/secrets.h` で除外の行が出れば大丈夫です）。
- Wi-Fi は 2.4GHz にだけつながります。モバイル Wi-Fi ルーターは 2.4GHz を有効にしておきます。

## StickC（`stickc/`）

ビルドの設定は、同じ基板で書き込みまで確かめてある別リポジトリ（stickc-plus-se）のものを引き継いでいます: Espressif32 6.12.0、Arduino-ESP32 2.0.17、`board = m5stick-c`、4MB のフラッシュ、3MB のアプリ領域、書き込み 115200bps。ライブラリは `platformio.ini` の `lib_deps` で版を固定しています（M5Unified 0.2.23、M5GFX 0.2.30、NimBLE-Arduino 2.5.2）。初回のビルドで PlatformIO がツールとライブラリを取得するので、ネット接続が要ります。

BLE は NimBLE-Arduino を使います。同じ中身（M5Unified・日本語フォント・Wi-Fi・HTTPS・BLE の名乗りと探す）を Arduino-ESP32 同梱の BLE（Bluedroid）で組んだものと比べると、フラッシュが約 2.29MB → 約 1.78MB、静的な RAM が約 63KB → 約 60KB でした。動いているときに使うメモリ（ヒープ）も NimBLE のほうが小さい、と NimBLE-Arduino は説明しています（実機では未計測）。Wi-Fi と HTTPS と同時に動かすので、小さいほうを選びました。

```sh
cd firmware/stickc
pio run                     # ビルド
sh scripts/test.sh          # 判定・列・本文・返事の解釈のテスト（Mac の C++ コンパイラで動く）

# 書き込み。USB のデータ通信ができるケーブルでつなぐ
pio device list             # /dev/cu.usbserial-XXXX を探す
pio run -t upload --upload-port /dev/cu.usbserial-XXXX
pio device monitor --port /dev/cu.usbserial-XXXX --baud 115200
```

画面とボタン:

- ふだんは上の帯に Wi-Fi の状態（○／×）と、送れずにたまっている件数を出します。
- `recorded` は「◯◯ / さんと会った！」とブザー、`duplicate` は「◯◯ / さんとは今日もう / 会っています」、`ignored` は「記録できませんでした」と理由、送れなかったら（429 も）「あとで送ります」、429 以外の 4xx は「送れませんでした」と番号。6 秒で元に戻ります。長い名前は画面の幅で「…」を付けて切ります。
- ボタン A（正面）: 自分の ID・IP アドレス・サーバーの URL・しきい値・空きメモリを 8 秒出す。
- ボタン B（側面）: 近くの名札の RSSI を 0.5 秒ごとに出す（しきい値の調整用）。もう一度押すと戻る。
- シリアル（115200bps）に、検出・送信・返事・空きメモリを出します。鍵は出しません。

## Pico 2 W（`pico/`）

MicroPython の公式のファームウェアを使います。BLE は組み込みの `bluetooth` モジュールで書いているので、追加のライブラリは要りません（Pico W・Pico 2 W 用の公式ビルドには `aioble` も入っていますが、使っていません）。HTTPS は `tls` モジュールを使うので、MicroPython 1.23 以降が要ります（Pico 2 W 用の公式ビルドは 1.25 以降なので満たします）。

1. MicroPython を入れる: <https://micropython.org/download/RPI_PICO2_W/> から最新の `.uf2` を取る。BOOTSEL ボタンを押しながら USB でつなぐと `RP2350` というドライブが出るので、`.uf2` をそこへ写す。
2. ファイルを置く: `main.py`・`logic.py`・`config.py`・`secrets.py`、HTTPS で送るなら `ca.pem` も。`tests/` は置かなくてよい。
   - mpremote（この Mac には入っていません。使うなら `pipx install mpremote` などで入れる）:
     ```sh
     cd firmware/pico
     mpremote cp main.py logic.py config.py secrets.py ca.pem :
     mpremote reset
     mpremote repl          # ログを見る。抜けるのは Ctrl-]
     ```
   - Thonny: 右下でインタープリターを「MicroPython (Raspberry Pi Pico)」にし、各ファイルを開いて「名前を付けて保存 → Raspberry Pi Pico」で同じ名前で保存する。
3. 電源を入れ直すと `main.py` が動きます。ログは USB シリアルに出ます。

`logic.py` のテスト（Pico には置かない）は、PC の Python 3 で `python tests/test_logic.py` です。CPython での確認なので、MicroPython での動きの確認にはなりません。

## Mac の開発サーバーに送って試す

1. 名札と Mac を同じ Wi-Fi（モバイル Wi-Fi ルーター）につなぐ。
2. 開発サーバーを LAN から見えるように起動する。`pnpm dev` は引数を vite に渡すので、`--host` を付けます。
   ```sh
   pnpm dev --host
   ```
   vite が `Network: http://192.168.x.x:5173/` を出します。その URL（末尾の / は付けない）を `kServerUrl` / `SERVER_URL` に書きます。Mac の IP は `ipconfig getifaddr en0` でも分かります。
3. 先にスマートフォンを同じ Wi-Fi につなぎ、`http://<Mac の IP>:5173` が開けるか確かめる。開けなければ、ルーターの「端末間の通信を遮断する」設定（プライバシーセパレーター、AP アイソレーション）か、Mac のファイアウォールが原因です。
4. 名札が無くても、curl で同じ API を試せます（鍵と相手の ID は登録したものに置き換える）。
   ```sh
   curl -i -X POST http://<Mac の IP>:5173/api/device/encounters \
     -H 'Content-Type: application/json' \
     -H 'Authorization: Bearer <鍵>' \
     -d '{"peerBeaconId":"<相手の ID>","ageSec":0}'
   ```
5. 2 台を近づけて 3 秒以上待つと、運営の画面の「出会い」（`/admin/encounters`）に行が増えます。

本番（Cloudflare）に切り替えるときは、URL を `https://...workers.dev` にします。HTTPS のときは、サーバーの証明書をルート証明書（StickC は `include/ca_roots.hpp`、Pico は `ca.pem`。GTS Root R1・R4 と ISRG Root X1・X2）で確かめます。証明書を確かめない設定（`setInsecure` など）にはしていません。

## しきい値の調整

- StickC は `stickc/include/config.hpp`、Pico は `pico/config.py` の先頭にあります（`kRssiThreshold` / `RSSI_THRESHOLD`、秒数、列の件数、やり直しの間隔）。
- 初期値は -70dBm です。StickC のボタン B で近くの名札の RSSI を見ながら、「会ったことにしたい距離」で出る値より少し小さい値にします。値を大きく（-60 など）すると、より近づかないと数えません。
- 基板やアンテナの向き、体で隠れるかどうかで RSSI は大きく変わります。2 種類の基板で別々に決めてください。
- 送信が失敗し続けるときは、`kPauseBleWhileSending` / `PAUSE_BLE_WHILE_SENDING` を true にすると、送るあいだだけ BLE を止めます（その間は相手を見失います）。

## 分かっている制限

- 電源を切ると、送っていない出会いは消えます（フラッシュには保存しない）。
- デバイスは時計を持たず、「何秒前に会ったか」だけを送ります。サーバーが「受け取った時刻 − ageSec」を会った時刻にします。
- 送っているあいだ（最大 20 秒ほど）は判定が止まるので、そのとき判定の途中だった相手は数え直しになることがあります。Pico は送信と BLE の受信が同じループなので、とくに起きやすいです。
- 429 以外の 4xx（鍵が違う 401、無効にされた 403 など）は、その出会いを捨てます。鍵を直しても、捨てた分は戻りません。
- サーバーは、名札の API を IP ごとに 60 秒 120 回、デバイスごとに 60 秒 30 回までに制限しています。超えると 429 が返り、列に残して 30 秒後に送り直します。同じ Wi-Fi の名札は、外から見ると同じ IP になることが多いので、IP の枠はその Wi-Fi の名札の合計で数えます。
- StickC（ESP32）の HTTPS は、証明書のつながりとホスト名は確かめますが、有効期限は確かめません（Arduino-ESP32 2.0.17 の mbedTLS は日付を見ない設定）。Pico は NTP で時計を合わせてから、有効期限も含めて確かめます。NTP が引けないあいだは HTTPS で送りません。
- `beacon_id` は電波で誰にでも読めます。鍵を持つ人が書き換えれば、偽の出会いを送れます（運営が一覧で取り消す）。
- 証明書の発行元が変わり、ここに入れたルート証明書のどれにもつながらなくなると、HTTPS で送れなくなります。そのときはルート証明書を足してください。
