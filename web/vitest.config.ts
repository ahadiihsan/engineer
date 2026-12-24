import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    environment: "jsdom",
    // Tests see CSS files as empty unless named here; the theme test reads these.
    css: { include: [/ds\/theme\.css/, /\.storybook\/palettes\.css/] },
    env: {
      NODE_ENV: "test",
    },
  },
});
