import { describe, expect, it, vi } from "vite-plus/test";

import { languagesItem } from "./contextMenu.ts";

describe("languagesItem", () => {
  it("keeps the last language on, since Electron would fall back to English", () => {
    const item = languagesItem([{ code: "he", source: "system" }], ["he"], vi.fn());
    expect(item.submenu).toEqual([expect.objectContaining({ checked: true, enabled: false })]);
  });
});
