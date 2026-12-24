import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  server: {
    // The host the sign-in cookie of `engineer ui` belongs to.
    host: "127.0.0.1",
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4321",
        ws: true,
      },
    },
  },
});
