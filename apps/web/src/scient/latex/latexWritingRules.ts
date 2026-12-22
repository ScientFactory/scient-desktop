import type { Node } from "@tiptap/pm/model";

export type WritingMode = "en" | "he" | "academic" | "bold" | "italic" | "math";
export type WritingMatch = {
  from: number;
  to: number;
  original: string;
  context: string;
  suggestion?: string;
};

// Deliberately small, deterministic and local. Suggestions always need a decision.
const suggestions: Record<string, Map<string, string>> = {
  en: new Map([
    ["teh", "the"],
    ["recieve", "receive"],
    ["seperate", "separate"],
    ["occured", "occurred"],
    ["definately", "definitely"],
    ["wich", "which"],
    ["thier", "their"],
    ["alot", "a lot"],
    ["adress", "address"],
  ]),
  he: new Map([
    ["ביגלל", "בגלל"],
    ["מישוואה", "משוואה"],
    ["תוצעות", "תוצאות"],
    ["מיספר", "מספר"],
    ["ליפני", "לפני"],
    ["מימצאים", "ממצאים"],
    ["הסתברותת", "הסתברות"],
  ]),
  academic: new Map([
    ["in order to", "to"],
    ["due to the fact that", "because"],
    ["a large number of", "many"],
    ["has the ability to", "can"],
    ["as a consequence of", "because of"],
    ["for the purpose of", "for"],
    ["in the event that", "if"],
    ["at the present time", "now"],
  ]),
};

export function validWritingValue(mode: WritingMode, value: string) {
  if (value.length > 128 || !value.trim()) return false;
  return mode === "math"
    ? /^[a-zA-Z0-9 +*/=().,<>-]+(?:_[A-Za-z0-9][a-zA-Z0-9 +*/=().,<>-]*)*$/u.test(value)
    : /^[\p{L}\p{M}\p{N} ,.'’־-]+$/u.test(value);
}

export function writingMatches(doc: Node, mode: WritingMode, query: string) {
  const hits: WritingMatch[] = [];
  const rules = suggestions[mode];
  if (!rules && !validWritingValue(mode, query)) return hits;
  const words = rules
    ? new RegExp(
        `(?<![\\p{L}\\p{M}\\p{N}])(?:` + [...rules.keys()].join("|") + `)(?![\\p{L}\\p{M}\\p{N}])`,
        "giu",
      )
    : null;
  doc.descendants((node, pos, parent) => {
    // Only literal prose runs and complete simple inline equations. The
    // caller separately verifies the physical spelling before enabling Apply.
    if (
      node.type.name === "latexInlineMath" &&
      mode === "math" &&
      !node.attrs.locked &&
      node.attrs.tex === query
    ) {
      hits.push({ from: pos, to: pos + node.nodeSize, original: query, context: query });
    }
    if (
      mode === "math" ||
      !node.text ||
      !parent ||
      !["paragraph", "heading"].includes(parent.type.name) ||
      node.marks.some((m) => m.type.name === "code")
    )
      return;
    const text = node.text;
    const add = (i: number, original: string, suggestion?: string) => {
      hits.push({
        from: pos + i,
        to: pos + i + original.length,
        original,
        context: text.slice(Math.max(0, i - 24), i + original.length + 24),
        ...(suggestion ? { suggestion } : {}),
      });
    };
    if (words && rules) {
      for (const m of text.matchAll(words)) {
        const replacement = rules.get(m[0].toLowerCase());
        if (!replacement) continue;
        add(
          m.index,
          m[0],
          /^[A-Z]/u.test(m[0]) ? replacement[0]!.toUpperCase() + replacement.slice(1) : replacement,
        );
      }
    } else if (node.marks.some((m) => m.type.name === mode)) {
      for (let i = text.indexOf(query); i >= 0; i = text.indexOf(query, i + query.length))
        add(i, query);
    }
  });
  return hits;
}
