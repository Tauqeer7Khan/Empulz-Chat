import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api/ws": {
        target: "http://localhost:4000",
        ws: true,
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api\/ws/, "/ws"),
      },
      "/api": {
        target: "http://localhost:4000",
        changeOrigin: false,
        rewrite: (path) => path.replace(/^\/api(?=\/(health|ready))/, ""),
      },
    },
  },
});
