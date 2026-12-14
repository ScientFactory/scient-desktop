import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_KEYBINDINGS, parseKeybindingShortcut } from "@t3tools/shared/keybindings";

import { SCIENT_MARKDOWN_FOCUS_SHORTCUT_IDS, matchesScientMarkdownShortcut } from "./shortcuts";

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

  it.each(["MacIntel", "Win32"])(
    "keeps default app collisions limited to the five explicitly scoped commands on %s",
    (platform) => {
      const mac = platform === "MacIntel";
      const collisions: string[] = [];
      for (const rule of DEFAULT_KEYBINDINGS) {
        // The document editor is editable, but is neither the chat composer nor a browser page or the usage page.
        if (
          rule.when?.includes("!editableFocus") ||
          rule.when
            ?.split("&&")
            .some((condition) =>
              ["composerFocus", "previewFocus", "usagePageOpen"].includes(condition.trim()),
            )
        )
          continue;
        const binding = parseKeybindingShortcut(rule.key);
        if (!binding) continue;
        const event = keyEvent(binding.key, {
          altKey: binding.altKey,
          ctrlKey: binding.ctrlKey || (binding.modKey && !mac),
          metaKey: binding.metaKey || (binding.modKey && mac),
          shiftKey: binding.shiftKey,
        });
        for (const id of SCIENT_MARKDOWN_FOCUS_SHORTCUT_IDS) {
          if (matchesScientMarkdownShortcut(event, id, platform)) {
            collisions.push(`${rule.command}:${id}`);
          }
        }
      }
      expect(collisions).toEqual([
        "sidebar.toggle:bold",
        "commandPalette.toggle:link",
        "usage.open:underline",
        "chat.find:find",
        "composer.workspace:strike",
      ]);
    },
  );
});
