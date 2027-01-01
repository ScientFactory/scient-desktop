import { describe, expect, it } from "vite-plus/test";

import { matchesScientMarkdownShortcut } from "./shortcuts";

function keyEvent(
  key: string,
  input: Partial<Pick<KeyboardEvent, "altKey" | "code" | "ctrlKey" | "metaKey" | "shiftKey">> = {},
) {
  return {
    key,
    code: input.code ?? "",
    altKey: input.altKey ?? false,
    ctrlKey: input.ctrlKey ?? false,
    metaKey: input.metaKey ?? false,
    shiftKey: input.shiftKey ?? false,
  };
}

describe("Scient Markdown shortcut catalog", () => {
  it("matches exact modifiers and falls back to physical keys for non-Latin layouts", () => {
    expect(
      matchesScientMarkdownShortcut(
        keyEvent("נ", { code: "KeyB", metaKey: true }),
        "bold",
        "MacIntel",
      ),
    ).toBe(true);
    expect(
      matchesScientMarkdownShortcut(
        keyEvent("&", { code: "Digit7", ctrlKey: true, shiftKey: true }),
        "orderedList",
        "Win32",
      ),
    ).toBe(true);
    expect(
      matchesScientMarkdownShortcut(
        keyEvent("b", { code: "KeyB", metaKey: true, shiftKey: true }),
        "bold",
        "MacIntel",
      ),
    ).toBe(false);
    expect(
      matchesScientMarkdownShortcut(
        keyEvent("z", { code: "KeyZ", metaKey: true, shiftKey: true }),
        "redo",
        "MacIntel",
      ),
    ).toBe(true);
    expect(
      matchesScientMarkdownShortcut(
        keyEvent("y", { code: "KeyY", ctrlKey: true }),
        "redo",
        "Win32",
      ),
    ).toBe(true);
  });
});
