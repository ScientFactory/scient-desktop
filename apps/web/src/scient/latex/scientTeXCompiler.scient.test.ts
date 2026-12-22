import { expect, it } from "vite-plus/test";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import {
  compilerProfile,
  encodeCompiledDocument,
  restoreCompiledDocument,
} from "./scientTeXCompiler";

const root = String.raw`\documentclass{article}
\newcommand{\twice}[1]{2#1}
\begin{document}
Text $a$ and $\frac{1}{2}$. % unchanged
\section{One}
\[\frac{a}{\frac{b}{c}}\]
\mystery{opaque}
\end{document}`.replaceAll("\n", "\r\n");

it.each([
  [root, root],
  ["Hebrew שלום 🌱 $x$.\n\nNext.", root],
  ["A $y$.", "A $y$."],
])("restores the exact source and shared editor nodes with fresh declarations", (source, setup) => {
  const fresh = projectLatexVisualDocument(source, 0, setup);
  const bytes = encodeCompiledDocument(fresh, setup)!;
  expect(bytes).not.toBeNull();
  const restored = restoreCompiledDocument(bytes, source, setup)!;
  expect(restored).toStrictEqual(fresh);
  restored.blocks.forEach((b, i) => expect(b.node).toBe(restored.content.content![i]));
  expect(restoreCompiledDocument(bytes, source + " ", setup)).toBeNull();
  expect(restoreCompiledDocument(bytes, source, setup + " ")).toBeNull();
  expect(restoreCompiledDocument(bytes.subarray(0, 14), source, setup)).toBeNull();
});

it("rejects stale spans, edit projections, accidental field markers and invalid versions", () => {
  const doc = projectLatexVisualDocument(root);
  const bad = structuredClone(doc);
  Object.assign(bad.blocks[0]!, { from: -1 });
  expect(encodeCompiledDocument(bad, root)).toBeNull();
  const changed = structuredClone(doc);
  Object.assign(changed.blocks[0]!, { sourceNode: doc.blocks[0]!.node });
  expect(encodeCompiledDocument(changed, root)).toBeNull();
  const unsupported = structuredClone(doc);
  unsupported.blocks[0]!.node.attrs = { "\u0000scienttex:undefined": true };
  expect(encodeCompiledDocument(unsupported, root)).toBeNull();
  const bytes = encodeCompiledDocument(doc, root)!;
  const encoded = new TextDecoder().decode(bytes).replace(compilerProfile, "scienttex/blocks/1");
  expect(restoreCompiledDocument(new TextEncoder().encode(encoded), root, root)).toBeNull();
});
