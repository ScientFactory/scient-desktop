import { DEFAULT_RESOLVED_KEYBINDINGS } from "@t3tools/shared/keybindings";
import { assert, describe, it } from "vite-plus/test";

import { resolveShortcutCommand, type ShortcutEventLike } from "./keybindings";

function chord(key: string, code: string, platform: string): ShortcutEventLike {
  const mac = platform === "MacIntel";
  return { key, code, metaKey: mac, ctrlKey: !mac, shiftKey: true, altKey: false };
}

describe("dictation shortcut", () => {
  it.each(["MacIntel", "Win32", "Linux x86_64"])(
    "starts dictation on mod+shift+space and keeps mod+shift+d for Duplicate tab on %s",
    (platform) => {
      assert.strictEqual(
        resolveShortcutCommand(chord(" ", "Space", platform), DEFAULT_RESOLVED_KEYBINDINGS, {
          platform,
          context: { editableFocus: true },
        }),
        "composer.dictation",
      );
      assert.strictEqual(
        resolveShortcutCommand(chord("D", "KeyD", platform), DEFAULT_RESOLVED_KEYBINDINGS, {
          platform,
        }),
        "rightPanel.duplicateTab",
      );
      assert.strictEqual(
        resolveShortcutCommand(chord("D", "KeyD", platform), DEFAULT_RESOLVED_KEYBINDINGS, {
          platform,
          context: { terminalFocus: true },
        }),
        "terminal.splitVertical",
      );
    },
  );
});
