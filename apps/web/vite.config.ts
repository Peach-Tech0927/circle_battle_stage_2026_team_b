import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), cloudflare()],
  server: {
    // GitHub OAuth のコールバック URL と合わせるため、ポートを固定する
    port: 5173,
    strictPort: true,
  },
});
