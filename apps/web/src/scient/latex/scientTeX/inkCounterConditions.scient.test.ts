import { numberingInput } from "@scientfactory/scientex/compiler/inkCounterConditions";
import { describe, expect, it } from "vite-plus/test";

const raw = String.raw;

/** The preamble, then each block. `SEE` is printed by LaTeX and `HID` is skipped. */
type Source = readonly [preamble: string, ...blocks: string[]];

/** The `SEE` and `HID` left in each block. Blanked text must keep its length. */
function marks([preamble, ...blocks]: Source) {
  const read = numberingInput(preamble).read;
  return blocks.map((block) => {
    const text = read(block);
    expect(text).toHaveLength(block.length);
    return (text.match(/SEE|HID/gu) ?? []).join(" ");
  });
}

const printed = (blocks: readonly string[]) =>
  blocks.map((block) => (block.match(/SEE/gu) ?? []).join(" "));

const hides = (sources: Readonly<Record<string, Source>>) =>
  it.each(Object.entries(sources))("%s", (_name, source) => {
    expect(marks(source)).toEqual(printed(source.slice(1)));
  });

const long = raw`\newif\iflong`;
const draft = raw`\usepackage{comment}\excludecomment{draft}`;
const inDraft = "\\begin{draft}\nHID\n\\end{draft}";

describe("text LaTeX certainly skips", () => {
  hides({
    "a literal branch over blocks": ["", raw`\iffalse`, "HID", raw`\fi SEE`],
    "a switch set in the body": [
      long,
      raw`\longtrue`,
      raw`\iflong SEE`,
      raw`\else`,
      "HID",
      raw`\fi`,
    ],
    "a switch another switch sets": [
      raw`${long}\newif\ifb\btrue\ifb\longtrue\fi`,
      raw`\iflong SEE\else HID\fi`,
    ],
    "nested conditions": [long, raw`\iflong \ifx\a\b HID\else HID\fi\else SEE\fi`],
    "a negated switch": [long, raw`\unless\iflong SEE\else HID\fi`],
    "a branch in an argument": [long, raw`\footnote{\iflong HID\else SEE\fi} SEE`],
    "a branch in a group over blocks": ["", raw`{\small \iffalse`, "HID", raw`\fi SEE}`],
    "an environment excluded in the body": ["", raw`\excludecomment{draft}`, inDraft, "SEE"],
    "a version excluded in the body": ["", raw`\excludeversion{draft}`, inDraft, "SEE"],
    "the preamble of an included paper": [
      "",
      raw`\documentclass{article}HID`,
      raw`\begin{document} SEE`,
    ],
    "a comment in skipped text that hides its `\\fi`": [
      "",
      "\\iffalse \\verb|%| \\fi HID\nHID \\fi SEE",
    ],
    "letters that take two units": ["", "\\iffalse 𝒜HID𝔹\\fi SEE"],
  });
});

describe("where skipped text ends", () => {
  hides({
    "an own command named like a condition": [
      raw`\newcommand{\ifb}{\mathrm{fb}}`,
      raw`\iffalse $3\ifb$ HID \fi SEE`,
      "SEE",
    ],
    "a package's test with its branches as arguments": [
      "",
      raw`\iffalse \ifempty{x}{y} HID \fi`,
      "SEE",
    ],
    "the condition of a loop": ["", raw`\iffalse \loop\ifnum\x<3 a\repeat HID\fi SEE`],
    "verbatim text it seems to open": ["", raw`\iffalse \begin{verbatim} \fi SEE \iffalse HID\fi`],
    "a document class that no body follows": [
      "",
      raw`\documentclass{article}`,
      raw`\section{SEE}`,
      "SEE",
    ],
  });
});

describe("a switch whose value is not certain", () => {
  const on = raw`${long}\longtrue`;
  const shown = raw`\iflong SEE\fi`;
  hides({
    "set in braces after another condition": [on, raw`{\iftrue x\fi \longfalse}`, shown],
    "set in an environment": [on, raw`\begin{center}\longfalse\end{center}`, shown],
    "set in a group over blocks": [on, raw`\begingroup`, raw`\longfalse`, raw`\endgroup`, shown],
    "set in braces over blocks": [on, raw`{\small a`, raw`\longfalse`, "b}", shown],
    "set in an undecided branch": [on, raw`\ifx\a\b\longfalse\fi`, shown],
    "set in a branch that the author's own command closes": [
      raw`${on}\def\hide{\iffalse}\def\show{\fi}`,
      raw`\ifx\a\b \hide x\show \longfalse\fi`,
      shown,
    ],
    "redefined as a condition": [raw`${long}\def\iflong{\iftrue}`, shown],
    "copied in a definition": [raw`${long}\newcommand{\full}{\let\iflong\iftrue}\full`, shown],
    "set by a copy": [raw`${long}\let\longfalse\longtrue\longfalse`, shown],
    "defined as the meaning of a command": [raw`${on}\newcommand\short\longfalse`, shown],
    "set through a name": [
      raw`${long}\newcommand{\set}[1]{\csname #1true\endcsname}\set{long}`,
      shown,
    ],
    "set by a package's command in a definition": [
      raw`${long}\newcommand{\full}{\setbool{long}{true}}\full`,
      shown,
    ],
    "read as an argument": [raw`${on}\newcommand{\drop}[1]{}`, raw`\drop\longfalse`, shown],
    "left to a file Visual has not read": [raw`${long}\input{missing}`, shown],
    "owned by the class": [
      raw`\makeatletter\@twocolumnfalse`,
      raw`\twocolumn`,
      raw`\if@twocolumn SEE\fi`,
    ],
  });
});

describe("a condition or exclusion that may not run", () => {
  const body = "\\begin{draft}\nSEE\n\\end{draft}";
  hides({
    "compared by another condition": ["", raw`\ifx\iffoo\iftrue x\else SEE\fi`],
    "written as text": ["", raw`\string\iffalse SEE`],
    "stored under a built name": [
      "",
      raw`\expandafter\let\csname ifdraft\endcsname\iffalse`,
      "SEE",
    ],
    "the meaning of a command": [raw`\newcommand\hide\iffalse`, "SEE", raw`\iftrue SEE\fi`],
    "in a definition Visual does not know": [
      "",
      raw`\newcommandx{\hide}{\iffalse} SEE \ifmmode a\else b\fi`,
    ],
    "in the author's own verbatim environment": [
      raw`\lstnewenvironment{code}{}{}`,
      "\\begin{code}\n\\iffalse\n\\end{code}",
      "SEE",
    ],
    "a number a comment or a command continues": [
      raw`\def\x{0}`,
      "\\ifnum1%\n0=10 SEE\\fi",
      "\\if1%\n1SEE\\fi",
      raw`\ifnum 10=1\x\space SEE\fi`,
    ],
    "an exclusion in an undecided branch": [raw`\ifx\a\b${draft}\fi`, body],
    "an exclusion the author redefines": [raw`${draft}\renewenvironment{draft}{}{}`, body],
    "an exclusion a command undoes": [
      raw`${draft}\newcommand{\all}{\includecomment{draft}}\all`,
      body,
    ],
  });
});

// Each condition once read the rest of its block again, which took this block half a minute.
it("reads a block with many conditions once", () => {
  const source = (hidden: string) => `\\iffalse ${hidden} % a\n\\else b \\fi c % d\n`.repeat(8_000);
  const text = numberingInput("").read(source("HID"));
  expect(text).toHaveLength(source("HID").length);
  expect(text).not.toContain("HID");
  expect(text.match(/c % d/gu)).toHaveLength(8_000);
});
