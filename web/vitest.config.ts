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
    setupFiles: ["./vitest.setup.ts"],
    // Tests see CSS files as empty unless named here; the theme test reads this one.
    css: { include: [/ds\/theme\.css/] },
    env: {
      NODE_ENV: "test",
    },
  },
});
