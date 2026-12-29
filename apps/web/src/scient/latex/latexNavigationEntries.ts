import type { Node as DocumentNode } from "@tiptap/pm/model";
import { escapeText } from "./latexVisualDocument";

interface NavigationEntry {
  level: number;
  position: number;
  /** Empty for a heading without text; the outline shows "Untitled heading". */
  title: string;
  /** The title as LaTeX when it holds a formula, to draw instead of `title`. */
  source?: string | undefined;
  runningTitle: string;
  unnumbered: boolean;
  untitled?: boolean;
}

const entries = new WeakMap<DocumentNode, NavigationEntry[]>();

/** A heading's text as LaTeX when it holds a formula; a plain heading needs no drawing. */
export function latexHeadingWithMath(node: DocumentNode): string | undefined {
  let math = false;
  let source = "";
  node.forEach((child) => {
    if (child.type.name === "latexInlineMath") {
      math = true;
      source += `$${String(child.attrs.tex ?? "")}$`;
    } else
      source += escapeText(
        child.text ?? String(child.attrs.linkText ?? child.attrs.argument ?? ""),
      );
  });
  return math ? source.trim() : undefined;
}

/** Immutable editor nodes reuse their heading index when only another paragraph changes. */
export function latexNavigationEntries(node: DocumentNode): NavigationEntry[] {
  const cached = entries.get(node);
  if (cached) return cached;
  let result: NavigationEntry[] = [];
  if (node.type.name === "heading") {
    // A formula is part of the title: without it "Bounds on $\alpha$" reads "Bounds on".
    const text = node.textBetween(0, node.content.size, "", (leaf) =>
      leaf.type.name === "latexInlineMath" ? "$" + String(leaf.attrs.tex ?? "") + "$" : "",
    );
    result = [
      {
        level: node.attrs.level === 6 ? 0 : Number(node.attrs.level ?? 1),
        position: 0,
        title: text.trim(),
        source: latexHeadingWithMath(node),
        untitled: !text.trim(),
        runningTitle: text,
        unnumbered: Boolean(node.attrs.unnumbered),
      },
    ];
  } else if (node.type.name === "latexRichPreview" && node.attrs.kind === "part") {
    const title = String(node.attrs.title ?? "");
    result = [{ level: 0, position: 0, title, runningTitle: title, unnumbered: true }];
  } else if (!node.isLeaf && !node.isTextblock && !node.isInline) {
    node.forEach((child, offset) => {
      const origin = offset + (node.type.name === "doc" ? 0 : 1);
      for (const entry of latexNavigationEntries(child))
        result.push({ ...entry, position: origin + entry.position });
    });
  }
  entries.set(node, result);
  return result;
}
