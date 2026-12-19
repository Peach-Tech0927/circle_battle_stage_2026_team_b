// テストで設定ファイルを文字列として読む（`import text from "…?raw"`。vite が文字列にして渡す）ときの型
declare module "*?raw" {
  const text: string;
  export default text;
}
