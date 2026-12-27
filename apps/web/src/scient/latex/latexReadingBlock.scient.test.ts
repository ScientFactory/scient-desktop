import { expect, it } from "vite-plus/test";
import { readProtectedBlock } from "./latexReadingBlock";

const call = "\\gls[format={\\textbf{bold}},$a$]{label}";
const codebox = "\\begin{codebox}\r\n\\input{never}% literal\r\n\\end{codebox}";
it.each([
  [
    "calls, verbatim and math inside prose",
    String.raw`\begin{quote}This is a \textbf{simple} \pkg+{foo}{bar} with \verb|a%b| and $x_1$.\end{quote}`,
    [
      ["text", "This is a "],
      ["strong", "simple"],
      ["text", " "],
      ["source", "\\pkg+{foo}{bar}"],
      ["text", " with "],
      ["code", "a%b"],
      ["text", " and "],
      ["math", "$x_1$"],
      ["text", "."],
    ],
  ],
  [
    "a listing",
    "\\begin{lstlisting}[language=C]\r\n  a%$\\begin{x}\r\n\\end{lstlisting}",
    [["code", "  a%$\\begin{x}"]],
  ],
  ["a code box with its wrapper", codebox, [["code", codebox]]],
  [
    "a call with compound arguments",
    "\\mystery*[key={]}][\\other{a}]{α}{שלום}",
    [["source", "\\mystery*[key={]}][\\other{a}]{α}{שלום}"]],
  ],
  [
    "a nested unknown call",
    "\\opaque{\\unknown{abc}}{next}",
    [["source", "\\opaque{\\unknown{abc}}{next}"]],
  ],
  [
    "a call's optional argument",
    "See the manual " + call + " today.",
    [
      ["text", "See the manual "],
      ["source", call],
      ["text", " today."],
    ],
  ],
  [
    "a heading without its short title",
    "\\section[Short]{Full section title}",
    [["text", "Full section title"]],
  ],
])("reads %s literally", (_name, source, runs) => {
  expect(readProtectedBlock(source)?.runs.map((run) => [run.style, run.text])).toEqual(runs);
});

it.each([
  "\\section{a}suffix",
  "An invalid \\verb|thing",
  "% only",
  "A paragraph \\input{foo}",
  "\\begin{quote}incomplete",
  "\\unknown{arg}",
  "Escaped formula $a",
  "a".repeat(16001),
  "\\begin{verbatim}\nfirst\n\\end{verbatim}\nother\n\\begin{verbatim}\nlast\n\\end{verbatim}",
  "Ordinary words \\foo[missing{arg}",
  "\\foo[opt%hidden]{x}",
  "\\input[opt]{x}",
  "\\begin{codebox}\nx\n\\end{codebox}\ny\n\\end{codebox}",
  "\\section[short]{incomplete",
  "Unclosed sample |\\input{foo} here",
])("falls back to exact source for unsupported, incomplete or ambiguous text %#", (source) => {
  expect(readProtectedBlock(source)).toBeNull();
});
