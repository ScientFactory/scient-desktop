import { HighlightStyle, LanguageDescription } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightTree, tags } from "@lezer/highlight";
import type { InkCodeTheme } from "@scientfactory/ink";

const syntax = HighlightStyle.define([
  { tag: tags.keyword, class: "keyword" },
  { tag: tags.comment, class: "comment" },
  { tag: tags.string, class: "string" },
]);

// Use Visual's language packs only for mounted listings. Keep each line a
// single editable field, including when a token spans several lines.
export async function highlightListing(element: HTMLElement, theme: InkCodeTheme) {
  const name = theme.language.replace(/^\[[^\]]*\]/u, "");
  const lang = LanguageDescription.matchLanguageName(languages, name, false);
  if (!lang || (element.textContent?.length ?? 0) > 100000) return;
  const support = await lang.load().catch(() => null);
  if (!support || !element.isConnected) return;
  const fields = Array.from(element.querySelectorAll("[data-ink-field]"));
  const lines = fields.map((field) => field.textContent || "");
  const ranges: { from: number; to: number; token: "keyword" | "comment" | "string" }[] = [];
  highlightTree(support.language.parser.parse(lines.join("\n")), syntax, (from, to, token) => {
    if (token === "keyword" || token === "comment" || token === "string")
      ranges.push({ from, to, token });
  });
  let offset = 0,
    next = 0;
  for (const [index, line] of lines.entries()) {
    const end = offset + line.length;
    while (next < ranges.length && ranges[next]!.to <= offset) next++;
    const pieces: HTMLElement[] = [];
    let cursor = offset;
    const append = (to: number) => {
      const span = document.createElement("span");
      span.textContent = line.slice(cursor - offset, to - offset);
      cursor = to;
      pieces.push(span);
      return span;
    };
    for (let j = next; j < ranges.length && ranges[j]!.from < end; j++) {
      const range = ranges[j]!;
      if (cursor < range.from) append(range.from);
      const span = append(Math.min(end, range.to));
      const style = theme[range.token];
      span.style.color = style.color;
      if (style.bold !== null) span.style.fontWeight = style.bold ? "bold" : "normal";
      if (style.italic !== null) span.style.fontStyle = style.italic ? "italic" : "normal";
    }
    if (pieces.length) {
      if (cursor < end) append(end);
      fields[index]!.replaceChildren(...pieces);
    }
    offset = end + 1;
  }
}
