import type { KeybindingShortcut } from "@t3tools/contracts";

import { formatShortcutLabel } from "~/keybindings";
import { isMacPlatform } from "~/lib/utils";

import { commandKeys } from "../keyboard/preferences";
import { surfaceCommands } from "../keyboard/catalog";
import { parseKeybindingShortcut } from "@t3tools/shared/keybindings";
import {
  ariaShortcut,
  compactMacKeyLabel,
  presentCommandKeys,
  runtimePlatform,
} from "../keyboard/presentation";

export {
  SCIENT_MARKDOWN_FOCUS_SHORTCUT_IDS,
  SCIENT_MARKDOWN_COMMAND_SHORTCUTS,
} from "./shortcutDefinitions";
export type {
  ScientMarkdownShortcutId,
  ScientMarkdownShortcutPresentation,
} from "./shortcutDefinitions";
import {
  SHORTCUTS,
  type ShortcutDefinition,
  type ScientMarkdownShortcutId,
  type ScientMarkdownShortcutPresentation,
} from "./shortcutDefinitions";

function primaryBinding(definition: ShortcutDefinition, platform: string): KeybindingShortcut {
  const index = isMacPlatform(platform) ? (definition.macPrimary ?? 0) : 0;
  return definition.bindings[index] ?? definition.bindings[0]!;
}

function orderedBindings(
  definition: ShortcutDefinition,
  platform: string,
): readonly KeybindingShortcut[] {
  const primary = primaryBinding(definition, platform);
  return [primary, ...definition.bindings.filter((binding) => binding !== primary)];
}

/** Whether `markdown.<id>` is a user-configurable keyboard command. */
function isConfigurable(id: ScientMarkdownShortcutId, platform: string): boolean {
  return surfaceCommands(isMacPlatform(platform)).some(
    (command) => command.id === "markdown." + id,
  );
}

/** The configured single-chord bindings of `markdown.<id>`. */
function configuredBindings(
  id: ScientMarkdownShortcutId,
  mac?: boolean,
): readonly KeybindingShortcut[] {
  return commandKeys("markdown." + id, mac)
    .filter((key) => !key.includes(" "))
    .flatMap((key) => {
      const binding = parseKeybindingShortcut(key.replaceAll("plus", "+"));
      return binding ? [binding] : [];
    });
}

/** One source of truth for tooltip text and assistive shortcut metadata. */
export function scientMarkdownShortcut(
  id: ScientMarkdownShortcutId,
  platform = runtimePlatform(),
): ScientMarkdownShortcutPresentation {
  if (isConfigurable(id, platform)) return presentCommandKeys("markdown." + id, platform);
  const definition = SHORTCUTS[id];
  const bindings = orderedBindings(definition, platform);
  const primary = bindings[0]!;
  const display = formatShortcutLabel(primary, platform);
  return {
    display: isMacPlatform(platform) ? compactMacKeyLabel(display, primary.key) : display,
    ariaKeyShortcuts: bindings.map((binding) => ariaShortcut(binding, platform)).join(" "),
  };
}

const PROSEMIRROR_KEY_NAMES: ReadonlyMap<string, string> = new Map([
  ["enter", "Enter"],
  ["escape", "Escape"],
  ["arrowup", "ArrowUp"],
  ["arrowdown", "ArrowDown"],
  ["arrowleft", "ArrowLeft"],
  ["arrowright", "ArrowRight"],
]);

function prosemirrorKeyName(binding: KeybindingShortcut): string {
  const modifiers: string[] = [];
  if (binding.modKey) modifiers.push("Mod");
  if (binding.metaKey) modifiers.push("Meta");
  if (binding.ctrlKey) modifiers.push("Ctrl");
  if (binding.altKey) modifiers.push("Alt");
  if (binding.shiftKey) modifiers.push("Shift");
  return [...modifiers, PROSEMIRROR_KEY_NAMES.get(binding.key) ?? binding.key].join("-");
}

/** Key names consumed by `prosemirror-keymap`, derived from the same UI catalog. */
export function scientMarkdownKeymapNames(id: ScientMarkdownShortcutId): readonly string[] {
  const bindings = isConfigurable(id, runtimePlatform())
    ? configuredBindings(id)
    : SHORTCUTS[id].bindings;
  return bindings.map(prosemirrorKeyName);
}

const CODE_ALIASES: Readonly<Record<string, string>> = {
  Backslash: "\\",
  Digit0: "0",
  Digit1: "1",
  Digit2: "2",
  Digit3: "3",
  Digit4: "4",
  Digit5: "5",
  Digit6: "6",
  Digit7: "7",
  Digit8: "8",
  Digit9: "9",
};

function eventKeys(event: Pick<KeyboardEvent, "code" | "key">): ReadonlySet<string> {
  const normalized = event.key.toLocaleLowerCase();
  const keys = new Set([normalized === "esc" ? "escape" : normalized]);
  const physicalLetter = event.code.match(/^Key([A-Z])$/u)?.[1];
  if (physicalLetter && !/^[a-z]$/u.test(normalized)) {
    keys.add(physicalLetter.toLocaleLowerCase());
  }
  const alias = CODE_ALIASES[event.code];
  if (alias) keys.add(alias);
  return keys;
}

function matchesBinding(
  event: Pick<KeyboardEvent, "altKey" | "code" | "ctrlKey" | "key" | "metaKey" | "shiftKey">,
  binding: KeybindingShortcut,
  platform: string,
): boolean {
  const mac = isMacPlatform(platform);
  const expectedMeta = binding.metaKey || (binding.modKey && mac);
  const expectedControl = binding.ctrlKey || (binding.modKey && !mac);
  return (
    event.metaKey === expectedMeta &&
    event.ctrlKey === expectedControl &&
    event.altKey === binding.altKey &&
    event.shiftKey === binding.shiftKey &&
    eventKeys(event).has(binding.key)
  );
}

/** Exact-modifier match with a physical-key fallback for non-Latin layouts. */
export function matchesScientMarkdownShortcut(
  event: Pick<KeyboardEvent, "altKey" | "code" | "ctrlKey" | "key" | "metaKey" | "shiftKey">,
  id: ScientMarkdownShortcutId,
  platform = runtimePlatform(),
): boolean {
  const bindings = isConfigurable(id, platform)
    ? configuredBindings(id, isMacPlatform(platform))
    : SHORTCUTS[id].bindings;
  return bindings.some((binding) => matchesBinding(event, binding, platform));
}
