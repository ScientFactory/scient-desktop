import { useEffect, useId } from "react";
import { loadFace, presentationFace } from "~/components/files/office/fonts";
import type { TextLayout } from "./textLayout";

// Worker fonts live in its own FontFaceSet. Reuse the bundled faces under
// names private to this editor, including on slides with inherited styles.
export function useEditorFonts(boxes: ReadonlyMap<number, TextLayout> | undefined) {
  const id = useId();
  const family = (key: number) => "ppt-" + id + "-" + key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Install and release the visible slide's typefaces.
  useEffect(() => {
    let live = true;
    const faces = new Set<FontFace>();
    const loaded = new Set<string>();
    boxes?.forEach((box) => {
      const font = presentationFace(box.family, box.bold, box.italic);
      if (loaded.has(font.file) || loaded.size >= 12) return;
      loaded.add(font.file);
      void loadFace(font)
        .then((buffer) =>
          new FontFace("ppt-" + id + "-" + box.fontId, buffer, {
            weight: String(font.weight),
            style: font.style,
          }).load(),
        )
        .then((face) => {
          if (!live) return;
          document.fonts.add(face);
          faces.add(face);
        })
        .catch(() => {
          /* System fallback remains available. */
        });
    });
    return () => {
      live = false;
      faces.forEach((face) => document.fonts.delete(face));
    };
  }, [boxes, id]);
  return family;
}
