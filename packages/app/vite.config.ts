import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwind from "@tailwindcss/vite";

const servicePort = Number(process.env.ASCEND_DEV_PORT || 5174);
// The Service's CLI credential, passed in by scripts/dev.ts. See the proxy below.
const serviceToken = process.env.ASCEND_DEV_TOKEN;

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
        // The Service allowlists the dev server's origin, so the proxy presents
        // it on every request, including same-origin ones that carry none.
        headers: { origin: "http://127.0.0.1:5173" },
        // In development Vite serves the document, so the Service never gets
        // to set its session cookie there, and an allowlisted Origin is not a
        // credential. The proxy therefore presents the CLI credential on the
        // handshake and nowhere else; the handshake answers with the session
        // cookie, which every later request and the socket carry. The token
        // never reaches the browser.
        configure: (proxy) => {
          proxy.on("proxyReq", (proxyRequest, request) => {
            if (serviceToken && request.url?.split("?")[0] === "/api/handshake") {
              proxyRequest.setHeader("x-ascend-token", serviceToken);
            }
          });
        },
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
