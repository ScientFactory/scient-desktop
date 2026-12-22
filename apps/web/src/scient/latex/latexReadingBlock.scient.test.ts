import { expect, it } from "vite-plus/test";
import { readProtectedBlock } from "./latexReadingBlock";

it("keeps unrecognized calls literal among recognizable text, verbatim, and math", () => {
  const block = readProtectedBlock(
    String.raw`\begin{quote}This is a \textbf{simple} \pkg+{foo}{bar} with \verb|a%b| and $x_1$.\end{quote}`,
  );
  expect(block?.layout).toBe("quote");
  expect(block?.runs.filter((r) => r.style !== "text")).toEqual([
    { style: "strong", text: "simple" },
    { style: "source", text: "\\pkg+{foo}{bar}" },
    { style: "code", text: "a%b" },
    { style: "math", text: "$x_1$" },
  ]);
});

it("reads a protected heading and a literal example without interpreting commands", () => {
  expect(readProtectedBlock("\\section*{Introduction}\\label{sec:i}")?.layout).toBe("heading");
  expect(
    readProtectedBlock("\\begin{lstlisting}[language=C]\r\n  a%$\\begin{x}\r\n\\end{lstlisting}")
      ?.runs,
  ).toEqual([{ style: "code", text: "  a%$\\begin{x}" }]);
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
])("falls back to exact source for unsupported or ambiguous text %#", (source) => {
  expect(readProtectedBlock(source)).toBeNull();
});

it.each([
  "\\cmddef*{glossariesextrasetup}",
  "\\optiondef{abbreviations}",
  "\\mystery*[key={]}][\\other{a}]{α}{שלום}",
  "\\opaque{\\unknown{abc}}{next}",
])("keeps complete documentation calls and compound arguments literal %#", (text) => {
  expect(readProtectedBlock(text)?.runs).toEqual([{ style: "source", text }]);
});

it("keeps the optional argument out of the prose reader", () => {
  const call = "\\gls[format={\\textbf{bold}},$a$]{label}";
  expect(readProtectedBlock("See the manual " + call + " today.")?.runs[1]).toEqual({
    style: "source",
    text: call,
  });
  expect(readProtectedBlock("\\section[Short]{Full section title}")?.runs).toEqual([
    { style: "text", text: "Full section title" },
  ]);
});

it("shows complete code boxes as inert source including wrappers", () => {
  const text = "\\begin{codebox}\r\n\\input{never}% literal\r\n\\end{codebox}";
  expect(readProtectedBlock(text)).toEqual({ layout: "code", runs: [{ style: "code", text }] });
});

it.each([
  "Ordinary words \\foo[missing{arg}",
  "\\foo[opt%hidden]{x}",
  "\\input[opt]{x}",
  "\\begin{codebox}\nx\n\\end{codebox}\ny\n\\end{codebox}",
  "\\section[short]{incomplete",
])("refuses incomplete or ambiguous calls %#", (text) => {
  expect(readProtectedBlock(text)).toBeNull();
});

it("keeps documentation shorthand literal even around nested commands", () => {
  const text = String.raw`Refer to |\arrow{a_b}| in the |{diagram}| environment.`;
  expect(
    readProtectedBlock(text)
      ?.runs.filter((run) => run.style === "code")
      .map((run) => run.text),
  ).toEqual(["|\\arrow{a_b}|", "|{diagram}|"]);
  expect(readProtectedBlock("Unclosed sample |\\input{foo} here")).toBeNull();
});
