import { expect, it } from "vite-plus/test";
import {
  overlaps,
  privateExample,
  selectionRequest,
  validateSuggestion,
  type Task,
  type Kind,
} from "./latexPrivateSuggestions";

it("runs all ten local actions with only explicitly requested excerpts", async () => {
  const examples: [Task, Kind, string, string][] = [
    ["rewrite", "prose", "Direct multiplication", "Direct calculation"],
    ["shorten", "prose", "all three probabilities", "the probabilities"],
    ["explain", "prose", "stationary", "Stationary"],
    ["english", "prose", "שלוש תחנות", "three stations"],
    ["hebrew", "prose", "three stations", "שלוש תחנות"],
    ["notation", "inline", "d_t=a_t-c_t", "d_t, a_t, c_t"],
    ["references", "reference", "\\ref{prop:limit}", "No reference was verified"],
    [
      "theorem",
      "prose",
      "The unique stationary distribution",
      "Draft theorem. The unique stationary distribution",
    ],
    ["equation", "inline", "d_t=a_t-c_t", "d_t = a_t-c_t"],
    ["cross", "prose", "three stations", "stations"],
  ];
  for (const [task, kind, text, expected] of examples) {
    const request = selectionRequest(task, text, "the stations")!;
    expect(request).toEqual(
      task === "cross" ? { task, text, related: "the stations" } : { task, text },
    );
    const result = await privateExample(request, new AbortController().signal);
    expect(result).toBe(await privateExample(request, new AbortController().signal));
    const checked = validateSuggestion(result, request, kind)!;
    expect(checked.text).toContain(expected);
    expect(checked.kind).toBe(
      ["notation", "references", "theorem", "cross", "explain"].includes(task) ? "advice" : "edit",
    );
  }
});

it("refuses injected addresses, structural edits, diagnostics as edits, and overlapping requests", () => {
  const request = selectionRequest("rewrite", "text")!;
  const edit = { kind: "edit", text: "example" };
  for (const bad of [
    "",
    "null",
    "{}",
    1,
    '{"kind":"edit","text":"a","text":"b"}',
    ...[
      [edit, edit],
      { ...edit, path: "elsewhere.tex" },
      { ...edit, from: 0, to: 1 },
      { ...edit, edits: [edit] },
      ...[
        "\\input{x}",
        "x% comment",
        "$1$",
        "#",
        "a\nb",
        "<img>",
        "x\u202e",
        "",
        "a".repeat(513),
      ].map((text) => ({ ...edit, text })),
    ].map((x) => JSON.stringify(x)),
  ])
    expect(validateSuggestion(bad, request, "prose")).toBeNull();
  for (const task of ["explain", "references", "theorem", "notation", "cross"] as const)
    expect(validateSuggestion(JSON.stringify(edit), { ...request, task }, "prose")).toBeNull();
  expect(validateSuggestion(JSON.stringify(edit), request, "protected")).toBeNull();
  expect(
    validateSuggestion(
      JSON.stringify({ ...edit, text: "x = 9" }),
      { task: "equation", text: "x=1" },
      "inline",
    ),
  ).toBeNull();
  expect(selectionRequest("cross", "x")).toBeNull();
  expect(selectionRequest("rewrite", "")).toBeNull();
  const a = { path: "a", from: 10, to: 20 };
  expect(overlaps(a, a)).toBe(true);
  expect(overlaps(a, { ...a, from: 15 })).toBe(true);
  expect(overlaps(a, { ...a, path: "b" })).toBe(false);
  expect(overlaps(a, { ...a, from: 20, to: 25 })).toBe(false);
});
