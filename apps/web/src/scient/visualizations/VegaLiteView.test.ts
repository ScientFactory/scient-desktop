import { describe, expect, it } from "vite-plus/test";
import { shouldPreserveVegaLiteStateForThemeRemount } from "./VegaLiteView";

describe("VegaLiteView remount state policy", () => {
  const initialState = { signals: { focus: "A" } } as never;

  const parsed = { externalResources: [], spec: { mark: "point" } } as never;

  const current = { initialState, parsed, theme: "light" as const, title: "Response" };

  it("does not carry interaction into a different chart or transferred state", () => {
    expect(
      shouldPreserveVegaLiteStateForThemeRemount(current, {
        ...current,
        parsed: { externalResources: [], spec: { mark: "bar" } } as never,
        theme: "dark",
      }),
    ).toBe(false);
    expect(
      shouldPreserveVegaLiteStateForThemeRemount(current, {
        ...current,
        initialState: { signals: { focus: "B" } } as never,
        theme: "dark",
      }),
    ).toBe(false);
  });
});
