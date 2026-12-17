import { expect, it, vi } from "vite-plus/test";

import "../server.ts";

const pi = vi.hoisted(() => ({ adapterLoaded: false }));
vi.mock("../../../../packages/provider-pi/src/server/adapter.ts", async (importOriginal) => {
  pi.adapterLoaded = true;
  return importOriginal();
});

it("starts the server without loading the Pi adapter", async () => {
  expect(pi.adapterLoaded).toBe(false);

  // The package barrel loads the adapter, which proves the flag above can be set.
  await import("@t3tools/provider-pi/server");
  expect(pi.adapterLoaded).toBe(true);
});
