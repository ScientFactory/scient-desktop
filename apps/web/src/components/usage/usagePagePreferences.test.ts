import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { readUsagePagePreferences, saveUsagePagePreferences } from "./usagePagePreferences";

let values: Map<string, string>;
let storage: Pick<Storage, "getItem" | "setItem">;

beforeEach(() => {
  values = new Map();
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  vi.stubGlobal("window", { localStorage: storage });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("Usage page preferences", () => {
  it("normalizes provider billing away from the unsupported 24-hour window", () => {
    saveUsagePagePreferences({ metric: "spend", windowDays: 1 });
    expect(readUsagePagePreferences()).toEqual({ metric: "spend", windowDays: 7 });

    saveUsagePagePreferences({ metric: "spend", windowDays: 30 });
    expect(readUsagePagePreferences()).toEqual({ metric: "spend", windowDays: 30 });
  });
});
