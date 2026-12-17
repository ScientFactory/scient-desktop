import { describe, expect, it } from "@effect/vitest";

import {
  agentOutputText,
  displayText,
  errorText,
  fitText,
  htmlText,
  parseJsonLossless,
  stringifyJsonLossless,
  tableText,
  type AgentOutputRecord,
} from "./agentOutputText.ts";

const bundle = (data: Record<string, string | null>) =>
  Object.entries(data).map(([mediaType, text]) => ({ mediaType, text }));

const read = (records: ReadonlyArray<AgentOutputRecord<number>>, budget = 4000) =>
  agentOutputText(records, { budget, headShare: 0.25, figureNumber: (index) => index + 1 }).text;

describe("displayText", () => {
  it("reads IPython Math, Latex and Markdown objects as their source", () => {
    expect(
      displayText(
        bundle({
          "text/plain": "<IPython.core.display.Math object>",
          "text/latex": "$\\displaystyle \\frac{a}{b} = c$",
        }),
      ),
    ).toBe("$\\displaystyle \\frac{a}{b} = c$");
    expect(
      displayText(
        bundle({ "text/plain": "<IPython.core.display.Latex object>", "text/latex": "$x^2$" }),
      ),
    ).toBe("$x^2$");
    expect(
      displayText(
        bundle({
          "text/plain": "<IPython.core.display.Markdown object>",
          "text/markdown": "**bold** result\n",
        }),
      ),
    ).toBe("**bold** result");
  });

  it("keeps informative plain text over LaTeX, so distinct symbols stay distinct", () => {
    // SymPy renders both x1 and x_1 as x_{1}; only the plain text tells them apart.
    expect(
      displayText(
        bundle({ "text/plain": "x1 + x_1", "text/latex": "$\\displaystyle x_{1} + x_{1}$" }),
      ),
    ).toBe("x1 + x_1");
    // A code object's LaTeX is markup around the same code.
    expect(
      displayText(
        bundle({ "text/plain": "2+2", "text/latex": "\\begin{Verbatim}2+2\\end{Verbatim}" }),
      ),
    ).toBe("2+2");
  });

  it("does not take literal angle brackets in a value for a placeholder", () => {
    expect(displayText(bundle({ "text/plain": "<0.05", "text/html": "<b>&lt;0.05</b>" }))).toBe(
      "<0.05",
    );
    expect(displayText(bundle({ "text/plain": "[<A object>, <B object>]" }))).toBe(
      "[<A object>, <B object>]",
    );
  });

  it("reads a Styler as its table, with the displayed units, not its address or CSS", () => {
    const html =
      '<style type="text/css">#T_1 td { color: red }</style><table id="T_1"><thead><tr><th></th><th>share</th></tr></thead>' +
      "<tbody><tr><th>0</th><td>12.35%</td></tr></tbody></table>";
    expect(
      displayText(
        bundle({
          "text/plain": "<pandas.io.formats.style.Styler at 0x10f2c3d90>",
          "text/html": html,
        }),
      ),
    ).toBe("\tshare\n0\t12.35%");
  });

  it("reads JSON and table previews when plain text says nothing", () => {
    expect(
      displayText(
        bundle({
          "text/plain": "<IPython.core.display.JSON object>",
          "application/json": '{"n": 0, "ok": false, "v": null}',
        }),
      ),
    ).toBe('{"n": 0, "ok": false, "v": null}');
    const table = JSON.stringify({
      schema: { fields: [{ name: "group" }, { name: "note" }, { name: "dose" }] },
      data: [
        { group: "a", note: "x\ty", dose: 5 },
        { group: "null", note: "", dose: null },
      ],
      scientPreview: { truncated: true },
    });
    expect(displayText(bundle({ "application/vnd.dataresource+json": table }))).toBe(
      'group\tnote\tdose\na\t"x\\ty"\t5\n"null"\t""\tnull\n' +
        "[table preview truncated or simplified]",
    );
  });

  it("prefers informative plain text over a table preview", () => {
    expect(
      displayText(
        bundle({
          "text/plain": "   a\n0  1",
          "application/vnd.dataresource+json":
            '{"schema":{"fields":[{"name":"a"}]},"data":[{"a":1}]}',
        }),
      ),
    ).toBe("   a\n0  1");
  });

  it("marks visuals once and keeps only a caption that says something", () => {
    expect(
      displayText(
        bundle({ "text/plain": "<Figure size 640x480 with 1 Axes>", "image/png": null }),
        2,
      ),
    ).toBe("[figure 2]");
    expect(
      displayText(
        bundle({ "text/plain": "<Figure size 640x480 with 1 Axes>", "image/png": "AAA" }),
        null,
      ),
    ).toBe("[figure, not attached]");
    expect(
      displayText(
        bundle({
          "text/plain": "IntSlider(value=7, description='dose')",
          "application/vnd.jupyter.widget-view+json": '{"model_id":"abc"}',
        }),
      ),
    ).toBe("[interactive widget; its state now may differ] IntSlider(value=7, description='dose')");
    expect(
      displayText(bundle({ "application/vnd.plotly.v1+json": "{}", "text/html": "<div/>" })),
    ).toBe("[Plotly chart]");
  });

  it("names what it cannot read instead of returning nothing", () => {
    expect(
      displayText(
        bundle({ "text/plain": "<IPython.core.display.Math object>", "text/latex": null }),
      ),
    ).toBe("[output not readable here: Math; text/latex]");
    expect(displayText(bundle({ "application/x-custom": "{}" }))).toBe(
      "[output: application/x-custom]",
    );
  });
});

describe("htmlText", () => {
  it("skips scripts, styles and hidden content and keeps empty cells in their columns", () => {
    expect(
      htmlText(
        "<script>alert(1)</script><p>Result</p><div hidden>secret</div><table><tr><th>a</th><th>b</th></tr><tr><td></td><td>2</td></tr></table>",
      ),
    ).toBe("Result\na\tb\n\t2");
  });

  it("leaves out a table with merged cells rather than shifting values", () => {
    expect(
      htmlText(
        '<table><tr><th>group</th><th>dose</th><th>response</th></tr><tr><td rowspan="2">A</td><td>1</td><td>0.5</td></tr><tr><td>5</td><td>0.8</td></tr></table>',
      ),
    ).toBe("[table with merged cells left out]");
  });

  it("keeps preformatted text as written", () => {
    expect(htmlText("<pre>a  b\n  c</pre>")).toBe("a  b\n  c");
  });
});

describe("tableText", () => {
  it("rejects what is not a table preview", () => {
    expect(tableText("not json")).toBeNull();
    expect(tableText('{"schema":{"fields":[{"name":"a"},{"name":"a"}]},"data":[]}')).toBeNull();
  });
});

describe("errorText", () => {
  it("keeps the traceback and adds the cause only when the traceback does not end in it", () => {
    expect(
      errorText({
        name: "ZeroDivisionError",
        message: "division by zero",
        traceback: [
          "\u001b[31m----> 8\u001b[0m 1/0",
          "\u001b[31mZeroDivisionError\u001b[0m: division by zero",
        ],
      }).text,
    ).toBe("----> 8 1/0\nZeroDivisionError: division by zero");
    // SQL gives only a line; the cause must still be there.
    expect(
      errorText({ name: "OperationalError", message: "no such table: t", traceback: ["line 3"] })
        .text,
    ).toBe("line 3\nOperationalError: no such table: t");
    expect(errorText({ name: "Error", message: "boom", traceback: [] }).text).toBe("Error: boom");
  });
});

describe("agentOutputText", () => {
  it("reads progress redraws as the terminal shows them and keeps channels apart", () => {
    expect(
      read([
        { _tag: "stream", channel: "stdout", text: "\r 0%|" },
        { _tag: "stream", channel: "stdout", text: "     |\r 50%|##   |" },
        { _tag: "stream", channel: "stdout", text: "\r100%|#####|\n" },
        { _tag: "stream", channel: "stderr", text: "warning: slow\n" },
        { _tag: "stream", channel: "stdout", text: "done" },
      ]),
    ).toBe("100%|#####|\n[stderr]\nwarning: slow\ndone");
  });

  it("replays cursor moves and line erases instead of leaving stale characters", () => {
    expect(read([{ _tag: "stream", channel: "stdout", text: "10%\u001b[3D20%" }])).toBe("20%");
    expect(read([{ _tag: "stream", channel: "stdout", text: "Processing…\r\u001b[2KDone" }])).toBe(
      "Done",
    );
  });

  // Insert-character (CSI @) replay comes with T3 cf467214c58 in the next alignment; this
  // starts passing then, and `fails` must be removed.
  it.fails("inserts characters the way a terminal does", () => {
    expect(read([{ _tag: "stream", channel: "stdout", text: "ready\r\u001b[2@✓ " }])).toBe(
      "✓ ready",
    );
  });

  it("joins an escape sequence split across chunks before replaying it", () => {
    expect(
      read([
        { _tag: "stream", channel: "stdout", text: "\u001b[3" },
        { _tag: "stream", channel: "stdout", text: "1mred\u001b[0m\n" },
      ]),
    ).toBe("red");
  });

  it("keeps a stream without a final newline apart from the next result", () => {
    expect(
      read([
        { _tag: "stream", channel: "stdout", text: "computing" },
        { _tag: "display", representations: bundle({ "text/plain": "42" }), figure: null },
      ]),
    ).toBe("computing\n42");
  });

  it("numbers attached figures and says which are not attached", () => {
    const text = agentOutputText<number>(
      [
        { _tag: "image", mediaType: "image/png", figure: 0 },
        { _tag: "image", mediaType: "image/png", figure: 1 },
        { _tag: "image", mediaType: "image/svg+xml", figure: null },
      ],
      { budget: 4000, headShare: 0.25, figureNumber: (index) => (index === 1 ? 1 : null) },
    ).text;
    expect(text).toBe("[figure, not attached]\n[figure 1]\n[SVG figure]");
  });

  it("summarizes a failure for outlines, else the start of the result", () => {
    const failed = agentOutputText<number>(
      [
        { _tag: "stream", channel: "stdout", text: "loading\n" },
        { _tag: "error", name: "KeyError", message: "'dose'", traceback: [] },
      ],
      { budget: 4000, headShare: 0.25 },
    );
    expect(failed).toMatchObject({ summary: "KeyError: 'dose'", failed: true });
    expect(
      agentOutputText<number>([{ _tag: "stream", channel: "stdout", text: "mean 4.2\nsd 1" }], {
        budget: 4000,
        headShare: 0.25,
      }),
    ).toMatchObject({ summary: "mean 4.2", failed: false });
  });
});

describe("fitText", () => {
  const lines = (count: number, prefix: string) =>
    Array.from({ length: count }, (_, index) => `${prefix} ${index}`).join("\n");

  it("keeps the start and the end within the budget, gap marked", () => {
    const text = lines(2000, "row");
    const fitted = fitText(text, 4000, 0.25);
    expect(fitted.length).toBeLessThanOrEqual(4000);
    expect(fitted.startsWith("row 0\n")).toBe(true);
    expect(fitted.endsWith("row 1999")).toBe(true);
    expect(fitted).toMatch(/\n\[… \d+ characters left out …\]\n/u);
  });

  it("keeps a failure that falls in the part left out", () => {
    const error = "Traceback\n  File x, line 3\nValueError: bad dose";
    const text = `${lines(1000, "log")}\n${error}\n${lines(1000, "cleanup")}`;
    const at = text.indexOf(error);
    const fitted = fitText(text, 4000, 0.25, [{ start: at, end: at + error.length }]);
    expect(fitted.length).toBeLessThanOrEqual(4000);
    expect(fitted).toContain(error);
    expect(fitted.endsWith("cleanup 999")).toBe(true);
  });

  it("marks only real gaps and never repeats text when a kept part touches the start", () => {
    const text = `${"x".repeat(500)}\n${"E".repeat(750)}\n${"z".repeat(6000)}`;
    const fitted = fitText(text, 4000, 0.25, [{ start: 501, end: 1251 }]);
    expect(fitted.length).toBeLessThanOrEqual(4000);
    expect(fitted).not.toMatch(/-\d+ characters/u);
    expect(fitted.match(/E/gu)?.length).toBe(750);
    const counts = [...fitted.matchAll(/\[… (\d+) characters left out …\]/gu)].map((match) =>
      Number(match[1]),
    );
    const kept = fitted.replaceAll(/\n\[… \d+ characters left out …\]\n/gu, "").length;
    expect(kept + counts.reduce((sum, count) => sum + count, 0)).toBe(text.length);
  });

  it("never splits a surrogate pair", () => {
    const text = "🧪".repeat(3000);
    const fitted = fitText(text, 1000, 0.5);
    expect(fitted.length).toBeLessThanOrEqual(1000);
    expect(fitted).not.toMatch(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u,
    );
  });

  it("returns short text unchanged", () => {
    expect(fitText("ok", 10, 0.25)).toBe("ok");
  });
});

describe("agentOutputText under a cut", () => {
  const failure: AgentOutputRecord<number> = {
    _tag: "error",
    name: "ValueError",
    message: "bad dose",
    traceback: ["Traceback (most recent call last):", '  File "<cell>", line 3, in <module>'],
  };
  const out = (text: string): AgentOutputRecord<number> => ({
    _tag: "stream",
    channel: "stdout",
    text,
  });

  // A notebook cell's limit, and a Compute run's.
  const splits = [
    { budget: 4000, headShare: 0.25 },
    { budget: 30_000, headShare: 8 / 30 },
  ];

  it.each(splits)("keeps a whole short failure between long outputs ($budget)", (split) => {
    const scale = split.budget / 4000;
    const records = [
      out("a".repeat(5000 * scale)),
      failure,
      { _tag: "stream", channel: "stderr", text: "x".repeat(2955 * scale) } as const,
    ];
    const { text } = agentOutputText(records, split);
    expect(text.length).toBeLessThanOrEqual(split.budget);
    expect(text).toContain("line 3, in <module>\nValueError: bad dose");
  });

  it.each(splits)("keeps a short failure's location when the end is long ($budget)", (split) => {
    const { text } = agentOutputText(
      [failure, out("t".repeat((5000 * split.budget) / 4000))],
      split,
    );
    expect(text.length).toBeLessThanOrEqual(split.budget);
    expect(text).toContain("Traceback (most recent call last):");
    expect(text).toContain("line 3, in <module>");
  });

  it("keeps the summary of a failure whose traceback is long", () => {
    const long: AgentOutputRecord<number> = {
      _tag: "error",
      name: "RuntimeError",
      message: "solver diverged",
      traceback: [
        "RuntimeError: solver diverged",
        ...Array.from({ length: 200 }, (_, index) => `  frame ${index}`),
      ],
    };
    const { text, summary } = agentOutputText([out("b".repeat(9000)), long], {
      budget: 4000,
      headShare: 0.25,
    });
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(summary).toBe("RuntimeError: solver diverged");
    expect(text).toContain("RuntimeError: solver diverged");
    expect(text).toContain("frame 199");
  });

  it.each(splits)("keeps the type, cause and location of a long message ($budget)", (split) => {
    const long: AgentOutputRecord<number> = {
      _tag: "error",
      name: "ValueError",
      message: `MIDDLE FAILURE: ${"z".repeat(1200)}`,
      traceback: [
        "Traceback (most recent call last):",
        '  File "<cell>", line 3, in <module>',
        `ValueError: MIDDLE FAILURE: ${"z".repeat(1200)}`,
      ],
    };
    const { text } = agentOutputText(
      [out("x".repeat(72_000)), long, out("y".repeat(72_000))],
      split,
    );
    expect(text.length).toBeLessThanOrEqual(split.budget);
    expect(text).toContain("ValueError: MIDDLE FAILURE: zzz");
    expect(text).toContain("line 3, in <module>");
  });

  it("keeps notices that say output was lost or the run went differently", () => {
    const { text } = agentOutputText(
      [
        out("c".repeat(6000)),
        { _tag: "notice", text: "[output truncated: 2 MB dropped]", integrity: true },
        out("d".repeat(6000)),
        { _tag: "notice", text: "[session restarted]", integrity: true },
        out("e".repeat(6000)),
      ],
      { budget: 4000, headShare: 0.25 },
    );
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text).toContain("[output truncated: 2 MB dropped]");
    expect(text).toContain("[session restarted]");
  });
});

describe("HTML tables that cannot be aligned", () => {
  it("keeps a hidden cell's column empty instead of shifting the row", () => {
    expect(
      htmlText(
        '<table><tr><th>dose</th><th>response</th></tr><tr><td style="visibility:hidden">5</td><td>0.8</td></tr></table>',
      ),
    ).toBe("dose\tresponse\n\t0.8");
  });

  it("leaves out a table with a row span to the end of its group", () => {
    expect(
      htmlText(
        '<table><tr><th>group</th><th>dose</th><th>response</th></tr><tr><td rowspan="0">A</td><td>1</td><td>0.2</td></tr><tr><td>5</td><td>0.8</td></tr></table>',
      ),
    ).toBe("[table with merged cells left out]");
  });

  it("stops at deeply nested markup and says so", () => {
    const deep = `${"<div>".repeat(5000)}x${"</div>".repeat(5000)}`;
    expect(htmlText(`<p>start</p>${deep}`)).toContain("[HTML nested too deeply");
    expect(htmlText(`<p>start</p>${deep}`)).toContain("start");
  });
});

describe("numbers and JSON stay exact", () => {
  it("keeps an integer beyond 2^53 and a JSON array as written", () => {
    expect(
      displayText(
        bundle({
          "text/plain": "<IPython.core.display.JSON object>",
          "application/json": '{"id":9007199254740993}',
        }),
      ),
    ).toContain("9007199254740993");
    expect(
      tableText(
        JSON.stringify({
          schema: { fields: [{ name: "id" }] },
          data: [{ id: 1 }],
        }).replace('"id":1}', '"id":9007199254740993}'),
      ),
    ).toContain("9007199254740993");
  });

  it("names a visual's own text, but drops only a matplotlib figure's repr", () => {
    expect(
      displayText(
        bundle({ "image/png": "x", "text/plain": "<Figure size 640x480 with 1 Axes>" }),
        1,
      ),
    ).toBe("[figure 1]");
    expect(
      displayText(bundle({ "image/png": "x", "text/plain": "<PIL.Image size=20x20>" }), 1),
    ).toContain("<PIL.Image size=20x20>");
  });

  it("names plain text stored out of line instead of reading as no output", () => {
    expect(displayText(bundle({ "text/plain": null }))).toContain("text/plain");
  });

  it("says a table was simplified without claiming rows were left out", () => {
    const table = (rows: number, truncated: boolean) =>
      tableText(
        JSON.stringify({
          schema: { fields: [{ name: "v" }] },
          data: Array.from({ length: rows }, (_, index) => ({ v: index })),
          ...(truncated ? { scientPreview: { truncated: true } } : {}),
        }),
      ) ?? "";
    expect(table(3, true)).toContain("[table preview truncated or simplified]");
    expect(table(150, false)).toContain("[table preview: first 100 of 150 rows]");
  });
});

describe("re-review cases", () => {
  it("leaves out a table whose hidden row spans into a shown one", () => {
    expect(
      htmlText(
        '<table><tr><th>dose</th><th>response</th></tr><tr style="visibility:hidden"><td rowspan="2">5</td><td>0.8</td></tr><tr><td>0.9</td></tr></table>',
      ),
    ).toBe("[table with merged cells left out]");
  });

  it("round-trips JSON exactly, strings that look like markers included", () => {
    const json = '{"a":"\\u0000number:42","b":[1.0,2.50],"c":9007199254740993,"d":7}';
    expect(stringifyJsonLossless(parseJsonLossless(json))).toBe(
      '{"a":"\\u0000number:42","b":[1.0,2.50],"c":9007199254740993,"d":7}',
    );
  });

  it.each([
    { budget: 4000, headShare: 0.25 },
    { budget: 30_000, headShare: 8 / 30 },
  ])("keeps the only location of a long failure ($budget)", (split) => {
    const message = `no such table: ${"x".repeat(1200)}`;
    const { text } = agentOutputText<number>(
      [
        { _tag: "stream", channel: "stdout", text: "a".repeat(40_000) },
        { _tag: "error", name: "OperationalError", message, traceback: ["line 3"] },
        { _tag: "stream", channel: "stdout", text: "b".repeat(40_000) },
      ],
      split,
    );
    expect(text.length).toBeLessThanOrEqual(split.budget);
    expect(text).toContain("line 3\nOperationalError: no such table: xxx");
  });

  it("keeps a stale warning among many repeats of another notice", () => {
    const filler = { _tag: "stream", channel: "stdout", text: "f".repeat(5000) } as const;
    const { text } = agentOutputText<number>(
      [
        filler,
        {
          _tag: "notice",
          text: "[this output changed while it was read; read the cell again]",
          integrity: true,
        },
        ...Array.from({ length: 36 }, () => ({
          _tag: "notice" as const,
          text: "[output not loaded: 70000 bytes, text/plain]",
          integrity: true,
        })),
        filler,
      ],
      { budget: 4000, headShare: 0.25 },
    );
    expect(text.length).toBeLessThanOrEqual(4000);
    expect(text).toContain("[this output changed while it was read");
    expect(text).toContain("[output not loaded");
  });

  it("does not split a pair where long HTML is cut", () => {
    const text = htmlText(`<p>${"a".repeat(199_996)}🧪 tail</p>`);
    expect(text).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/u);
    expect(text).toContain("[HTML cut");
  });

  it("leaves out a table too deep to scan to its cells", () => {
    const table =
      '<table><tr><th>dose</th><th>response</th></tr><tr style="visibility:hidden"><td rowspan="2">5</td><td>0.8</td></tr><tr><td>0.9</td></tr></table>';
    const text = htmlText(`${"<div>".repeat(198)}${table}${"</div>".repeat(198)}`);
    expect(text).toContain("[table nested too deeply; left out]");
    expect(text).not.toContain("0.9");
  });
});
