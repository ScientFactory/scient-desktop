import { describe, expect, it } from "vite-plus/test";
import { labelKeys } from "../keyboard/keys";
import {
  DEFAULT_KEYBOARD_PREFERENCES,
  effectiveSurfaceBindings,
  type SurfaceBinding,
} from "../keyboard/preferences";
import { MATH_SYMBOLS } from "./mathSymbols";
import { mathSymbolShortcuts } from "./mathSymbolShortcuts";

describe("indexed symbol shortcut hints", () => {
  it("keeps alias binding order and removes duplicate labels", () => {
    const arrow = MATH_SYMBOLS.find((symbol) => symbol.command === "\\rightarrow")!;
    const bindings: readonly SurfaceBinding[] = [
      { command: "math.symbol.rightarrow", keys: "alt+r", scope: "math" },
      { command: "math.symbol.to", keys: "alt+t", scope: "math" },
      { command: "math.symbol.rightarrow", keys: "alt+r", scope: "math" },
    ];
    expect(mathSymbolShortcuts(arrow, bindings)).toEqual([labelKeys("alt+r"), labelKeys("alt+t")]);
    expect(mathSymbolShortcuts(arrow, [])).toEqual([]);
    const replacement = [{ ...bindings[0]!, keys: "alt+x" }];
    expect(mathSymbolShortcuts(arrow, replacement)).toEqual([labelKeys("alt+x")]);
    expect(mathSymbolShortcuts(arrow, bindings)).toEqual([labelKeys("alt+r"), labelKeys("alt+t")]);
  });

  it("retains structural overrides and disabled bindings", () => {
    const symbol = MATH_SYMBOLS.find((entry) => entry.label === "Text in math")!;
    const custom = effectiveSurfaceBindings(
      { ...DEFAULT_KEYBOARD_PREFERENCES, overrides: { "math.text": ["alt+x"] } },
      false,
    );
    expect(mathSymbolShortcuts(symbol, custom)).toEqual([labelKeys("alt+x")]);
    const disabled = effectiveSurfaceBindings(
      { ...DEFAULT_KEYBOARD_PREFERENCES, overrides: { "math.text": [] } },
      false,
    );
    expect(mathSymbolShortcuts(symbol, disabled)).toEqual([]);
  });
});
