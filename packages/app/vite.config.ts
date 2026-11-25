import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const servicePort = Number(process.env.ASCEND_DEV_PORT || 5174);

export default defineConfig({
  plugins: [react(), tailwind()],
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: `http://127.0.0.1:${servicePort}`,
        changeOrigin: true,
        // A same-origin fetch sends no Origin header, and in development Vite
        // serves the document so the Service never gets to set its session
        // cookie. Presenting the dev server's own origin — which the Service
        // allowlists — is what stands in for that here.
        headers: { origin: "http://127.0.0.1:5173" },
        // The WebSocket lives at /api/ws, so the same proxy has to carry upgrades.
        ws: true,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
  },
});
