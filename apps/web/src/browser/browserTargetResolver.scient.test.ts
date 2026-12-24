import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { parseMcpElicitationUrl } from "@t3tools/shared/mcpElicitationUrl";
import { describe, expect, it, vi } from "vite-plus/test";

import { resolveReachableExternalServerUrl } from "./browserTargetResolver";
import { loopbackWebPort } from "./useOpenInSystemBrowser";

const readPreparedConnection = vi.hoisted(() => vi.fn());

vi.mock("~/state/session", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readPreparedConnection,
}));
vi.mock("~/env", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isElectron: false,
}));

describe("loopback links from a remote environment", () => {
  // A loopback link the opener did not recognize would open on the viewer's own machine.
  it.each([
    { url: "http://127.0.0.2:3000/callback", resolved: undefined },
    { url: "https://[::1]:3000/callback", resolved: "https://192.168.1.25:3000/callback" },
  ])(
    "keeps $url off the viewer's machine, as the elicitation validator expects",
    ({ url, resolved }) => {
      readPreparedConnection.mockReturnValue({ httpBaseUrl: "http://192.168.1.25:3773" });
      expect(parseMcpElicitationUrl(url)).toBeDefined();
      expect(loopbackWebPort(url)).toBe(3000);
      const resolve = () =>
        resolveReachableExternalServerUrl(EnvironmentId.make("environment-1"), url);
      // Another address on the same port could be a different service, so an alias is unavailable.
      if (resolved === undefined) expect(resolve).toThrow();
      else expect(resolve()).toBe(resolved);
    },
  );
});
