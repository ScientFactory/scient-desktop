import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { interfaceDirection, PSEUDO_RTL_STORAGE_KEY } from "./interfaceDirection";

describe("interfaceDirection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("follows the language when the pseudo-locale is off", () => {
    vi.stubGlobal("localStorage", { getItem: () => null });
    expect(interfaceDirection("en")).toBe("ltr");
    expect(interfaceDirection("he")).toBe("rtl");
  });

  it("lays English out right to left when the pseudo-locale is on", () => {
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => (key === PSEUDO_RTL_STORAGE_KEY ? "1" : null),
    });
    expect(interfaceDirection("en")).toBe("rtl");
  });

  it("follows the language when storage is unavailable", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(interfaceDirection("en")).toBe("ltr");
  });
});
