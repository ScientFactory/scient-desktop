import type { SlideDisplayList } from "@betteroffice/pptx";

// Keep the physical position independent of the Unicode paragraph direction.
// These are slide CSS pixels from the same frame the worker paints, including
// alignment inherited from the layout or master, auto-fit and vertical anchors.
export type TextLayout = {
  align: "left" | "center" | "right" | "justify";
  left: number;
  right: number;
  top: number;
  size: number;
  family: string;
  fontId: number;
  bold: boolean;
  italic: boolean;
};

export function textLayout(frame: SlideDisplayList) {
  const result = new Map<number, TextLayout>();
  for (const box of frame.primitives) {
    if (box.kind !== "textBox") continue;
    const line = box.lines[0];
    const run = line?.runs[0];
    if (!line || !run || run.fontSizePx <= 0) continue;
    const align = box.paragraphs[0]?.align ?? "left";
    // Preserve the text area's anchor as its contents grow. Using the entire
    // unused line width as padding would force a wrap on the first keystroke.
    const left = line.x - box.x;
    const right = box.x + box.w - line.x - line.width;
    const offset = align === "center" ? left - right : 0;
    result.set(box.objectId, {
      align,
      left: Math.max(0, align === "center" ? offset : align === "right" ? 0 : left),
      right: Math.max(0, align === "center" ? -offset : align === "right" ? right : 0),
      top: Math.max(0, line.y - box.y),
      size: run.fontSizePx,
      family: box.paragraphs[0]?.runs[0]?.fontFamily || "Arial",
      fontId: run.fontId,
      bold: run.bold,
      italic: run.italic,
    });
  }
  return result;
}

export function paragraphAlignment(value: string | null | undefined): TextLayout["align"] {
  if (value === "r") return "right";
  if (value === "ctr") return "center";
  if (value === "just") return "justify";
  return "left";
}

// The engine splits a mixed Hebrew line into directional runs, sometimes
// between a number and its closing parenthesis. Canvas resolves bidi per draw,
// so paint a uniform line together. Never change the story or the hit-test data.
export function paintHebrewLine(primitive: SlideDisplayList["primitives"][number]) {
  if (primitive.kind !== "textBox" || primitive.lines.length !== 1) return primitive;
  const line = primitive.lines[0];
  const first = line?.runs[0];
  if (!line || !first || line.runs.length < 2) return primitive;
  const last = line.runs.at(-1);
  if (!last) return primitive;
  const rtl = last.x < first.x;
  // In an English heading a Hebrew phrase and its trailing number form one
  // bidi sequence. Painting the number separately puts it on the wrong side.
  if (
    rtl
      ? !/^\s*\p{Script=Hebrew}/u.test(first.text)
      : !/^\s*\p{Script=Latin}/u.test(first.text) ||
        !line.runs.some((r) => /\p{Script=Hebrew}/u.test(r.text)) ||
        !line.runs.some((r) => /\d/u.test(r.text))
  )
    return primitive;
  // BetterOffice inserts script fallback runs under the worker's private
  // slide-N face names. Keep deliberately different fonts separate.
  const authored = new Set(
    primitive.paragraphs.flatMap((p) =>
      p.runs.map((r) => r.fontFamily).filter((f) => !/^slide-\d+$/.test(f ?? "")),
    ),
  );
  if (
    line.runs.some(
      (r, i) =>
        r.fontSizePx !== first.fontSizePx ||
        (authored.size > 1 && r.fontFamily !== first.fontFamily) ||
        r.color !== first.color ||
        r.bold !== first.bold ||
        r.italic !== first.italic ||
        r.underline ||
        r.strike ||
        r.baselineOffsetPx ||
        r.letterSpacingPx ||
        r.text.includes("\t") ||
        (i > 0 && line.runs[i - 1]?.end !== r.start),
    )
  )
    return primitive;
  const families = [...new Set(line.runs.map((r) => r.fontFamily))];
  if (families.length > 1 && !families.every((f) => /^slide-\d+$/.test(f ?? ""))) return primitive;
  const text = line.runs.map((r) => r.text).join("");
  return {
    ...primitive,
    lines: [
      {
        ...line,
        runs: [
          {
            ...first,
            // Retain the worker's bundled faces for both scripts.
            fontFamily: families.length > 1 ? families.join(",") : first.fontFamily,
            x: line.x,
            width: line.width,
            end: last.end,
            text: (rtl ? "\u2067" : "\u2066") + text + "\u2069",
            glyphs: [],
          },
        ],
      },
    ],
  };
}
