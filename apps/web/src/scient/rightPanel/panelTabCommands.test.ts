import { describe, expect, it } from "vite-plus/test";
import { canDuplicatePanelSurface } from "./panelTabCommands";
import type { RightPanelSurface } from "~/rightPanelStore";

// Only a tab's id and kind matter to these commands.
const tab = (id: string, kind: RightPanelSurface["kind"]) =>
  ({ id, kind }) as unknown as RightPanelSurface;

const terminal = tab("terminal:a", "terminal");

const preview = tab("preview:a", "preview");

describe("canDuplicatePanelSurface", () => {
  it("copies terminals, and browser pages while browsers can open", () => {
    expect(canDuplicatePanelSurface(terminal, { browserAvailable: false })).toBe(true);
    expect(canDuplicatePanelSurface(preview, { browserAvailable: true })).toBe(true);
    expect(canDuplicatePanelSurface(preview, { browserAvailable: false })).toBe(false);
  });
});
