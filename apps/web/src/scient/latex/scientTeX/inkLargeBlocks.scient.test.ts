import { createScientexSession } from "@scientfactory/scientex";
import { expect, it } from "vite-plus/test";

const raw = String.raw;
const article = (body: string) => raw`\documentclass{article}
\begin{document}
${body}
\end{document}`;

const entry = "A long reference to an earlier paper about a closely related topic.";
const last = "Last entry";
const items = (n: number, kind: "bibliography" | "enumerate") => {
  const references = kind === "bibliography";
  const env = references ? "thebibliography" : kind;
  const entries = Array.from({ length: n }, (_, i) => {
    const command = references ? raw`\bibitem{key${i}}` : "\\item";
    return command + " " + (i === n - 1 ? last : entry);
  });
  return [raw`\begin{${env}}` + (references ? "{999}" : ""), ...entries, raw`\end{${env}}`].join(
    "\n",
  );
};

it.each([
  ["a visible reference list", items(240, "bibliography")],
  ["a longer reference list", items(400, "bibliography")],
  ["a long enumeration", items(400, "enumerate")],
  ["a long proof", raw`\begin{proof}${(entry + " ").repeat(265)}\emph{${last}}\end{proof}`],
])("allows a local change near the end of %s", (_, body) => {
  const source = article(body);
  const session = createScientexSession(source);
  const { paper } = session;
  const field = paper.block(0).fields.findIndex(({ text }) => text === last);
  expect(field).toBeGreaterThanOrEqual(0);
  const point = { block: 0, field, caret: last.length + 1 };
  expect(paper.replace(paper.revision, point, last + "!")).toBe(true);
  const expected = source.replace(last, last + "!");
  expect(session.source()).toBe(expected);
  expect(paper.history(false)).toBe(true);
  expect(session.source()).toBe(source);
  expect(paper.history(true)).toBe(true);
  expect(session.source()).toBe(expected);
});

it("checks the size of new material even if the surrounding block is already large", () => {
  const source = article(items(230, "bibliography"));
  const session = createScientexSession(source);
  const { paper } = session;
  const field = paper.block(0).fields.findIndex(({ text }) => text === last);
  expect(field).toBeGreaterThanOrEqual(0);
  const text = last + "x".repeat(16001);
  expect(paper.replace(paper.revision, { block: 0, field, caret: text.length }, text)).toBe(false);
  expect(session.source()).toBe(source);
});
