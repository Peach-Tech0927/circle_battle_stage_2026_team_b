# 秘密情報の見本。値は空のまま、git に入れる。
# 使うときは、このファイルを secrets.py という名前で写して値を書き、Pico に置く（secrets.py は .gitignore で除外済み）。

# Wi-Fi の名前とパスワード（2.4GHz のみ）
WIFI_SSID = ""
WIFI_PASSWORD = ""

# サーバーの URL。末尾の / とパスは付けない。
#   手元の開発サーバー: "http://192.168.0.10:5173"（Mac の IP とポート）
#   本番: "https://<Worker の名前>.<アカウント>.workers.dev"
SERVER_URL = ""

# 運営の画面（/admin/devices）で登録したときに出る「デバイスの ID」（小文字の 16 進 12 文字）
BEACON_ID = ""

# 同じく「鍵」（43 文字）。登録の直後に 1 回だけ表示される
DEVICE_KEY = ""
