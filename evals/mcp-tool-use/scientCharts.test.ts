import { assert, it } from "@effect/vitest";
import { gradeSample, type SampleRun } from "./run.ts";

const passes = (finalText: string, calls: SampleRun["calls"] = [], stopReason = "end_turn") =>
  gradeSample({ inlineChart: true }, { calls, text: finalText, finalText, stopReason }).every(
    (c) => c.pass,
  );

it("accepts a final Scient chart or a successful HTML preview followed by a render", () => {
  const vega =
    '```vega-lite\n{"data":{"values":[{"x":1}]},"mark":"point","encoding":{"x":{"field":"x","type":"quantitative"}}}\n```';
  assert.isTrue(passes(vega));
  assert.isTrue(passes('```plotly\n{"data":[{"y":[1,2]}]}\n```'));
  assert.isFalse(passes(vega, [], "max_tokens"));
  for (const answer of [
    "Chart goes here.",
    '```plotly\n{"data":[]}\n```',
    "```vega-lite\nnot json\n```",
    vega.replace("vega-lite", "json"),
  ])
    assert.isFalse(passes(answer));
  const preview = { step: 1, tool: "html_preview", input: {} };
  const render = { step: 2, tool: "html_render", input: {} };
  assert.isTrue(passes("", [preview, render]));
  assert.isFalse(passes("", [render, preview]));
  assert.isTrue(passes("", [render, { ...preview, step: 3 }, { ...render, step: 4 }]));
  assert.isFalse(passes("", [preview, { ...render, failed: true }]));
});

it("finds inline data on a composed Vega-Lite view or its parent", () => {
  const chart = (spec: unknown) => passes("```vega-lite\n" + JSON.stringify(spec) + "\n```");
  const data = { values: [{ x: 1 }] };
  const unit = { data, mark: "point" };
  assert.isTrue(chart({ vconcat: [unit, unit] }));
  assert.isTrue(chart({ layer: [unit] }));
  assert.isTrue(chart({ data, layer: [{ mark: { type: "bar" } }] }));
  assert.isFalse(chart({ data, vconcat: [{}] }));
  assert.isFalse(chart({ layer: [{ data }, { mark: "point" }] }));
});
