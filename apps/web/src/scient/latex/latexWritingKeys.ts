import { Extension } from "@tiptap/core";
import { latexApostrophePlugin } from "./latexApostrophes";

// The shared capture dispatcher owns configurable formatting in prose and cells.
// Consume fixed bindings here so disabled/remapped commands cannot fall through.
export const LatexWritingKeys = Extension.create({
  name: "sharedWritingKeys",
  priority: 1000,
  addKeyboardShortcuts() {
    // StarterKit's Underline binds Mod-u and Mod-U to `\underline`; Scient writes `\uline`.
    return {
      "Mod-b": () => true,
      "Mod-i": () => true,
      "Mod-e": () => true,
      "Mod-u": () => true,
      "Mod-U": () => true,
    };
  },
  // A typed `'` in prose is the apostrophe TeX prints, in the document and in every field.
  addProseMirrorPlugins() {
    return [latexApostrophePlugin()];
  },
});
