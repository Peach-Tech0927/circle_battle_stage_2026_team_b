#pragma once
// 秘密情報の見本。値は空のまま、git に入れる。
// 使うときは、このファイルを同じフォルダの secrets.h に写して値を書く（secrets.h は .gitignore で除外済み）。
//   cp include/secrets_example.h include/secrets.h
// secrets.h が無いときは、この見本でビルドされ、起動すると画面に「設定がありません」と出る。

namespace momopo {
namespace secrets {
/** Wi-Fi の名前とパスワード（2.4GHz のみ） */
constexpr const char kWifiSsid[] = "";
constexpr const char kWifiPassword[] = "";
/**
 * サーバーの URL。末尾の / とパスは付けない。
 * 手元の開発サーバー: "http://192.168.0.10:5173"（Mac の IP とポート）
 * 本番: "https://<Worker の名前>.<アカウント>.workers.dev"
 */
constexpr const char kServerUrl[] = "";
/** 運営の画面（/admin/devices）で登録したときに出る「デバイスの ID」（小文字の 16 進 12 文字） */
constexpr const char kBeaconId[] = "";
/** 同じく「鍵」（43 文字）。登録の直後に 1 回だけ表示される */
constexpr const char kDeviceKey[] = "";
}  // namespace secrets
}  // namespace momopo
