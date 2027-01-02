import {
  compileScientex,
  createHostedSession,
  createLatexEditorSourceSnapshot,
  type ScientexDocument,
} from "@scientfactory/scientex";
import { assert, expect, it } from "vite-plus/test";
import { processVisualDocumentAsync } from "./visualProcessing";

it("keeps package syntax, document definitions and protected names across a worker compile", async () => {
  const source = String.raw`\documentclass{article}
\usepackage[italicdiff,notrig]{physics}
\renewcommand{\pi}{\ifmmode 3\else 4\fi}
\newcommand{\heavy}{\bf}
\begin{document}
The ratio $\pi$ and $\dv{x}{t}+\bra{p}\ket{q}$.

{\heavy The coefficient} of $\sin(x)$.
\end{document}`;
  const snapshot = createLatexEditorSourceSnapshot(source);
  function read(projection: ScientexDocument) {
    const { paper } = createHostedSession(projection, snapshot, {
      reveal() {},
      write: () => ({ accepted: false, reason: "preview" }),
    });
    return Array.from({ length: paper.length }, (_, index) => paper.block(index));
  }

  const direct = read(compileScientex(source));
  expect(JSON.stringify(direct[0]?.tree)).toContain('"kind":"frac"');
  expect(JSON.stringify(direct[0]?.tree)).not.toContain("π");
  const result = await processVisualDocumentAsync(
    { kind: "project", source, setupSource: source },
    new AbortController().signal,
  );
  assert(result?.kind === "project");
  expect(result.projection.setup?.math.macros.heavy?.written).toBe("\\bf");
  expect(read(result.projection)).toEqual(direct);
});
