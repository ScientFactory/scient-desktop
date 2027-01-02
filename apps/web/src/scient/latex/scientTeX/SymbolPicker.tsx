import { useContext } from "react";
import { LatexMathPalette, type PaletteControls } from "../LatexMathPalette";
import type { PaletteSymbol, PaletteView } from "../paletteView";
import { effectiveSurfaceBindings, type getKeyboardPreferences } from "../../keyboard/preferences";
import { isMacKeyboard } from "../../keyboard/keys";
import { MATH_SYMBOLS, mathSymbolCommand, type MathSymbol } from "../mathSymbols";
import { mathPaletteGroup, mathPaletteSymbols, searchMathPalette } from "../mathSymbolPalette";
import { mathSymbolPreview } from "../mathSymbolPresentation";
import { mathSymbolShortcuts } from "../mathSymbolShortcuts";
import { LatexAuthoringContext } from "../latexAuthoringContext";
import { latexDocumentMathSetup } from "../latexDocumentMacros";
import { latexPackageInventory } from "../latexPackages";
function paletteShortcuts(preferences: ReturnType<typeof getKeyboardPreferences>["preferences"]) {
  const bindings = effectiveSurfaceBindings(preferences, isMacKeyboard());
  return new Map(MATH_SYMBOLS.map((symbol) => [symbol.id, mathSymbolShortcuts(symbol, bindings)]));
}

/** The built-in symbols and the document's own macros. */
function documentMathPalette(preamble: string) {
  return mathPaletteSymbols([
    ...MATH_SYMBOLS,
    ...Object.entries(latexDocumentMathSetup(preamble).macros).map(([name, macro]): MathSymbol => ({
      id: `document:${name}`,
      category: "document",
      label: `\\${name}`,
      command: `\\${name}`,
      latex: `\\${name}${Array.from({ length: macro.args }, (_, index) => `{${index === 0 ? "#0" : ""}}`).join("")}`,
      preview: macro.def.replace(/#[1-9]/gu, "x"),
      packages: [],
      search: `document macro ${name.toLowerCase()}`,
    })),
  ]);
}

const tiles = new WeakMap<MathSymbol, PaletteSymbol>();
function tile(symbol: MathSymbol): PaletteSymbol {
  const known = tiles.get(symbol);
  if (known) return known;
  const item = {
    id: symbol.id,
    label: mathSymbolCommand(symbol),
    glyph: symbol.glyph,
    preview() {
      const { markup, illustration, outline } = mathSymbolPreview(symbol);
      return {
        markup,
        illustration,
        outline: outline ? { viewBox: outline.viewBox, body: outline.body } : null,
      };
    },
  };
  tiles.set(symbol, item);
  return item;
}

export function createPalette(preamble: string) {
  const catalog = documentMathPalette(preamble);
  const byId = new Map(catalog.map((symbol) => [symbol.id, symbol]));
  const view: PaletteView = {
    hasMacros: catalog.some((symbol) => symbol.category === "document"),
    has: (id) => byId.has(id),
    find: (query) => searchMathPalette(catalog, query).map(tile),
    group: (category) => mathPaletteGroup(catalog, category).map(tile),
    saved: (ids) =>
      ids.flatMap((id) => {
        const symbol = byId.get(id);
        return symbol ? [tile(symbol)] : [];
      }),
  };
  return { view, resolve: (id: string) => byId.get(id) };
}

export function SymbolPicker({
  onInsert,
  ...controls
}: PaletteControls & { onInsert: (symbol: MathSymbol) => void }) {
  const setup = useContext(LatexAuthoringContext);
  const { view, resolve } = createPalette(latexPackageInventory(setup.source).preamble);
  return (
    <LatexMathPalette
      {...controls}
      catalog={view}
      paletteShortcuts={paletteShortcuts}
      onInsert={(id) => {
        const symbol = resolve(id);
        if (symbol) onInsert(symbol);
      }}
    />
  );
}
