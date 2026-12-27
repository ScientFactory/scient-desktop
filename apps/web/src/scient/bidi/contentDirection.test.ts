import { describe, expect, it } from "vite-plus/test";

import {
  countStrongScripts,
  countTableStrongScripts,
  findRtlFlowArrowSpans,
  normalizeRtlFlowArrows,
  resolveDominantDirectionFromCounts,
  resolveMarkdownDirectionHint,
  resolveMarkdownDirection,
  resolvePlainTextBoxDirection,
  resolveProseBlockDirection,
  resolveStreamingMarkdownDirection,
} from "./contentDirection";

describe("message and block direction", () => {
  it("keeps scientific identifiers and literal TeX from steering table structure", () => {
    expect(countTableStrongScripts("מאפיין HER2 TNBC cN0 BCS NET")).toEqual({ ltr: 0, rtl: 6 });
    expect(countTableStrongScripts(String.raw`טיפול $\text{HER2 positive receptor}^+$`)).toEqual({
      ltr: 0,
      rtl: 5,
    });
    expect(countTableStrongScripts("Standard treatment")).toEqual({ ltr: 17, rtl: 0 });
    expect(countTableStrongScripts("TREATMENT DETAILS")).toEqual({ ltr: 16, rtl: 0 });
  });

  it("keeps a Hebrew message RTL when list items begin with English terms", () => {
    const markdown = [
      "### מעבדה וסרולוגיה",
      "",
      "- **RF** — רגיש, פחות ספציפי",
      "- **Anti-CCP** — ספציפי מאוד",
      "- CRP/ESR — מוגברים",
    ].join("\n");

    expect(resolveMarkdownDirection(markdown, "auto")).toBe("rtl");
  });

  it("ignores fenced source code while resolving message direction", () => {
    const markdown = ["```ts", "const result = await fetch(url);", "```", "", "שלום עולם"].join(
      "\n",
    );

    expect(resolveMarkdownDirection(markdown, "auto")).toBe("rtl");
  });

  it("does not let inline or display math make a Hebrew message LTR", () => {
    const markdown = [
      "# כותרת עברית",
      "",
      "זהו הסבר עברי ברור עם פרטים נוספים.",
      "",
      String.raw`$EnglishTechnicalIdentifier + AnotherVariable \rightarrow ResultVariable$`,
      "",
      String.raw`$$LongEnglishEquationName = AnotherLongEnglishEquationName$$`,
    ].join("\n");

    expect(resolveMarkdownDirection(markdown, "auto")).toBe("rtl");
  });

  it("uses local prose when it is decisive and message context in the middle band", () => {
    expect(resolveProseBlockDirection("Methods and Results", "rtl")).toBe("ltr");
    expect(resolveProseBlockDirection("RF — רגיש מאוד", "rtl")).toBe("rtl");
    expect(resolveProseBlockDirection("Methods — שיטות", "rtl")).toBe("rtl");
    expect(resolveProseBlockDirection("Methods — שיטות", "ltr")).toBe("ltr");
  });

  it("uses the dominant language for tables and the surrounding direction only for ties", () => {
    const dominant = (text: string, fallback: "ltr" | "rtl") =>
      resolveDominantDirectionFromCounts(countStrongScripts(text), fallback);
    expect(dominant("English details שלום", "rtl")).toBe("ltr");
    expect(dominant("English שלום עולם נוסף", "ltr")).toBe("rtl");
    expect(dominant("ab אב", "ltr")).toBe("ltr");
    expect(dominant("ab אב", "rtl")).toBe("rtl");
  });

  it("uses a user-message hint to stabilize an automatic streaming response", () => {
    expect(resolveMarkdownDirectionHint("Scient GPT")).toBe("ltr");
    expect(resolveMarkdownDirectionHint("... — 123")).toBeNull();
    expect(
      resolveStreamingMarkdownDirection({
        markdown: "Scient",
        requestedDirection: "auto",
        messageDirectionHint: "rtl",
        isStreaming: true,
      }),
    ).toBe("rtl");
    expect(
      resolveStreamingMarkdownDirection({
        markdown: "Scient שלום עולם",
        requestedDirection: "auto",
        messageDirectionHint: "rtl",
        frozenDirection: "rtl",
        isStreaming: true,
      }),
    ).toBe("rtl");
  });

  it("re-resolves the complete message after streaming finishes", () => {
    expect(
      resolveStreamingMarkdownDirection({
        markdown: "Scient שלום עולם מחקר",
        requestedDirection: "auto",
        frozenDirection: "ltr",
        isStreaming: false,
      }),
    ).toBe("rtl");
    expect(
      resolveStreamingMarkdownDirection({
        markdown: "שלום עולם",
        requestedDirection: "ltr",
        messageDirectionHint: "rtl",
        isStreaming: true,
      }),
    ).toBe("ltr");
    expect(
      resolveStreamingMarkdownDirection({
        markdown: "123 — …",
        requestedDirection: "auto",
        frozenDirection: "rtl",
        isStreaming: false,
      }),
    ).toBe("rtl");
  });

  it("normalizes only standalone flow arrows in RTL prose", () => {
    expect(normalizeRtlFlowArrows("שלב ראשון → שלב שני ⇒ שלב שלישי")).toBe(
      "שלב ראשון ← שלב שני ⇐ שלב שלישי",
    );
    expect(normalizeRtlFlowArrows("x→y and x=>y")).toBe("x→y and x=>y");
    expect(normalizeRtlFlowArrows("שלב ראשון → x→y")).toBe("שלב ראשון ← x→y");
    expect(normalizeRtlFlowArrows("עברית: H2O → CO2")).toBe("עברית: H2O → CO2");
    expect(normalizeRtlFlowArrows("עברית: $A → B$")).toBe("עברית: $A → B$");
    expect(findRtlFlowArrowSpans("שלב ראשון → שלב שני ⟶ שלב שלישי")).toEqual([
      { end: 11, replacement: "←", start: 10 },
      { end: 21, replacement: "⟵", start: 20 },
    ]);
  });
});

const baseInput = {
  language: "text",
  fenceTitle: null,
  conversationDirection: "auto" as const,
  isStreaming: false,
};

describe("plain-text copy-box direction", () => {
  it("keeps source and titled fences left-to-right", () => {
    expect(
      resolvePlainTextBoxDirection({
        ...baseInput,
        code: "שלום",
        language: "typescript",
      }),
    ).toBe("ltr");
    expect(
      resolvePlainTextBoxDirection({
        ...baseInput,
        code: "שלום",
        fenceTitle: "notes.txt",
      }),
    ).toBe("ltr");
  });

  it("uses the fixed conversation mode while mixed content streams", () => {
    expect(
      resolvePlainTextBoxDirection({
        ...baseInput,
        code: "שלום Hello",
        conversationDirection: "rtl",
        isStreaming: true,
      }),
    ).toBe("rtl");
  });

  it("leaves mixed completed content automatic unless the user fixed a mode", () => {
    expect(resolvePlainTextBoxDirection({ ...baseInput, code: "שלום Hello" })).toBe("auto");
    expect(resolvePlainTextBoxDirection({ ...baseInput, code: "שלום Ωμέγα" })).toBe("auto");
    expect(
      resolvePlainTextBoxDirection({
        ...baseInput,
        code: "שלום Hello",
        conversationDirection: "ltr",
      }),
    ).toBe("ltr");
  });
});
