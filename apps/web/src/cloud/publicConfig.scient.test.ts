import { afterEach, expect, it, vi } from "vite-plus/test";

import { hasCloudPublicConfig } from "./publicConfig.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("disables cloud auth for an invalid production key without throwing", () => {
  vi.stubEnv("VITE_CLERK_PUBLISHABLE_KEY", "pk_live_!");
  vi.stubEnv("VITE_CLERK_JWT_TEMPLATE", "t3-relay");
  vi.stubEnv("VITE_T3CODE_RELAY_URL", "https://relay.example.test");
  vi.stubGlobal("window", { location: new URL("https://app.example.com") });

  expect(hasCloudPublicConfig()).toBe(false);
});
