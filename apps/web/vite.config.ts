import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// ledger-api has no CORS (local demo only), so the browser talks to it
// through this dev/preview proxy: /api/* -> VITE_LEDGER_API_URL.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const target = env.VITE_LEDGER_API_URL || "http://localhost:8787";
  const proxy = {
    "/api": {
      target,
      changeOrigin: true,
      rewrite: (path: string) => path.replace(/^\/api/, ""),
    },
  };
  return {
    plugins: [react()],
    server: { proxy },
    preview: { proxy },
  };
});
