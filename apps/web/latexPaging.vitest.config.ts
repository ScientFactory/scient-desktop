import * as NodeURL from "node:url";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vite-plus/test/config";
import { tailwindPlugins } from "./vite/tailwind";

export default defineConfig({
  // A run qualifies its loaded modules even when another app shares this checkout.
  server: { watch: null },
  plugins: [react(), tailwindPlugins(false)],
  resolve: {
    alias: { "~": NodeURL.fileURLToPath(new URL("./src", import.meta.url)) },
    tsconfigPaths: true,
  },
  optimizeDeps: { include: ["mathlive/ssr"] },
  test: {
    include: [
      "src/scient/latex/LatexDocumentSettings.browser.test.tsx",
      "src/scient/latex/latexSelectionSession.browser.test.ts",
      "src/scient/latex/mathFieldMountQueue.browser.test.ts",
    ],
    fileParallelism: false,
    testTimeout: 30000,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
