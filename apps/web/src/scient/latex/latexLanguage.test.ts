import { describe, expect, it } from "vite-plus/test";
import { latexDocumentLanguage, latexDirectionOpening } from "./latexLanguage";
import { mathTextFormattingInput } from "./mathTextFormatting";

describe("source language resolution", () => {
  it("distinguishes a flag declaration from a conditional language choice", () => {
    const declaration = "\\newif% name follows\n\\ifkey\\keytrue\n";
    const document = (setup: string) =>
      "\\documentclass{exam}\n" +
      declaration +
      setup +
      "\\begin{document}\n\\unless\\ifkey\n\\printanswers\n\\fi\n\\end{document}";
    expect(latexDocumentLanguage(document("")).issues).toEqual([]);
    expect(latexDocumentLanguage(document("\\ifkey\\setmainlanguage{hebrew}\\fi\n")).resolved).toBe(
      false,
    );
    expect(latexDocumentLanguage(document("\\input{language}\n")).resolved).toBe(false);
  });

  it("reads modern Babel's main language and language-specific fonts", () => {
    const setup =
      latexDocumentLanguage(String.raw`\usepackage[english,bidi=basic,layout=lists.tabular]{babel}
\babelprovide[import,main]{hebrew}
\babelprovide[import]{english}
\babelfont{rm}{Latin Modern Roman}
\babelfont[hebrew]{rm}[Script=Hebrew,ItalicFeatures={FakeSlant=0.2}]{Arial}`);
    expect(setup).toMatchObject({
      main: "hebrew",
      direction: "rtl",
      hebrewFont: "Arial",
      mainFont: "Arial",
      englishFont: "Latin Modern Roman",
      resolved: true,
      bidi: true,
    });
    expect([...setup.languages]).toEqual(["hebrew", "english"]);
  });
  it.each([
    String.raw`\usepackage[english,hebrew]{babel}`,
    String.raw`\usepackage{polyglossia}\setdefaultlanguage{hebrew}`,
  ])("resolves existing syntax: %s", (source) => {
    expect(latexDocumentLanguage(source)).toMatchObject({
      main: "hebrew",
      direction: "rtl",
      resolved: true,
    });
  });
  it("ignores language and font declarations inside macro bodies and comments", () => {
    expect(
      latexDocumentLanguage(String.raw`% \babelprovide[main]{hebrew}
\newcommand{\example}{\babelprovide[main]{hebrew}\babelfont{rm}{Arial}}
\usepackage[english]{babel}`),
    ).toMatchObject({ main: "english", mainFont: null, resolved: true });
  });
  it("distinguishes Babel tags' text direction from paragraph direction", () => {
    const setup = latexDocumentLanguage(
      String.raw`\usepackage[hebrew]{babel}\babeltags{english=english}`,
    );
    expect(latexDirectionOpening(String.raw`\begin{english}`, setup)?.layout).toMatchObject({
      direction: "ltr",
      language: "english",
      paragraphDirection: "inherit",
    });
    expect(
      latexDirectionOpening(String.raw`\begin{otherlanguage}{english}`, setup)?.layout,
    ).toMatchObject({ direction: "ltr", paragraphDirection: "ltr" });
  });
  it("sets the direction of a passage in any named language", () => {
    const setup = latexDocumentLanguage(
      String.raw`\usepackage{polyglossia}\setdefaultlanguage{hebrew}\setotherlanguages{german,arabic}`,
    );
    expect(
      latexDirectionOpening(String.raw`\begin{otherlanguage}{ngerman}`, setup)?.layout,
    ).toMatchObject({ direction: "ltr", language: null, paragraphDirection: "ltr" });
    expect(
      latexDirectionOpening(String.raw`\begin{otherlanguage*}{arabic}`, setup)?.layout,
    ).toMatchObject({ direction: "rtl", language: null, paragraphDirection: "inherit" });
    expect(latexDirectionOpening(String.raw`\begin{otherlanguage}[variant=x]{german}`)).toBeNull();
  });
  it("reads right-to-left names it knows and leaves unknown languages to Source", () => {
    expect(latexDirectionOpening(String.raw`\begin{otherlanguage}{pashto}`)?.layout).toMatchObject({
      direction: "rtl",
    });
    expect(latexDirectionOpening(String.raw`\begin{otherlanguage}{sindhi}`)?.layout).toMatchObject({
      direction: "rtl",
    });
    expect(latexDirectionOpening(String.raw`\begin{otherlanguage}{french}`)?.layout).toMatchObject({
      direction: "ltr",
    });
    for (const opening of [
      String.raw`\begin{otherlanguage}{klingon}`,
      String.raw`\begin{otherlanguage}{kurdish}`,
      String.raw`\begin{otherlanguage}[variant=x]{arabic}`,
    ])
      expect(latexDirectionOpening(opening), opening).toBeNull();
  });
  it.each([String.raw`\usepackage{babel}`, String.raw`\usepackage[french]{babel}`])(
    "reports unresolved or unsupported setup: %s",
    (source) => {
      expect(latexDocumentLanguage(source).resolved).toBe(false);
      expect(latexDocumentLanguage(source).issues.length).toBeGreaterThan(0);
    },
  );
  it("adapts nested math language scopes without exposing unsupported commands", () => {
    const input = mathTextFormattingInput(
      String.raw`\text{\texthebrew{מספר האיברים הוא}}\textenglish{count}`,
    );
    expect(input).toContain(String.raw`\htmlData{scient-format=texthebrew}{מספר האיברים הוא}`);
    expect(input).toContain(String.raw`\htmlData{scient-format=textenglish}{\text{count}}`);
    expect(input).not.toContain("\\texthebrew");
    expect(mathTextFormattingInput(input)).toBe(input);
  });
});
