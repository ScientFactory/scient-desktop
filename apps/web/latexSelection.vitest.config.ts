import * as NodeURL from "node:url";
import react from "@vitejs/plugin-react";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig } from "vite-plus/test/config";

// Qualify the real editing adapters without loading app routes or live profiles.
export default defineConfig({
  plugins: [react()],
  resolve: { alias: { "~": NodeURL.fileURLToPath(new URL("./src", import.meta.url)) } },
  test: {
    include: [
      "src/scient/latex/inkSelection.scient.browser.test.ts",
      "src/scient/latex/inkGestures.scient.browser.test.ts",
      "src/scient/latex/inkClipboardSession.scient.browser.test.ts",
    ],
    testTimeout: 15000,
    // Native keyboard input shares the browser tab; qualify one fixture at a time.
    fileParallelism: false,
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
    },
  },
});
