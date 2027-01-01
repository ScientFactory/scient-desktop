import { it, expect } from "vite-plus/test";
import { createPalette } from "./scientTeX/SymbolPicker";

it("keeps document macro definitions and insertion templates behind the palette ID", () => {
  const { view, resolve } = createPalette("\\newcommand{\\myterm}[1]{\\frac{#1}{42}}\n");
  const id = "document:myterm";
  const tile = view.group("document").find((item) => item.id === id);
  expect(tile?.label).toBe("\\myterm");
  expect(view.find("myterm")).toContain(tile);
  expect(view.saved([id, "missing"])).toEqual([tile]);
  expect(JSON.stringify(tile)).not.toContain("42");
  expect(tile).not.toHaveProperty("latex");
  expect(resolve(id)?.latex).toBe("\\myterm{#0}");
  expect(createPalette("").resolve(id)).toBeUndefined();
});
