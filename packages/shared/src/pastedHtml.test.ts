import { describe, expect, it } from "vite-plus/test";

import { pastedHtml, type PastedNode } from "./pastedHtml.ts";

const render = (nodes: ReadonlyArray<PastedNode>): string =>
  nodes
    .map((node) =>
      "text" in node
        ? node.text
        : `<${node.tag}${node.attributes.map(([name, value]) => ` ${name}="${value}"`).join("")}>${render(node.children)}</${node.tag}>`,
    )
    .join("");

const elements = (nodes: ReadonlyArray<PastedNode>): Array<Exclude<PastedNode, { text: string }>> =>
  nodes.flatMap((node) => ("text" in node ? [] : [node, ...elements(node.children)]));

// Each payload, and what may be inserted from it.
const ATTACKS: ReadonlyArray<readonly [string, string]> = [
  ["<script>window.ran=1</script>ok", "ok"],
  ['<img src="x" onerror="window.ran=1">', '<img src="x"></img>'],
  ['<a href="javascript:window.ran=1">x</a>', "<a>x</a>"],
  ['<a href=" JaVaScRiPt:window.ran=1">x</a>', "<a>x</a>"],
  ['<a href="jav&#x09;ascript:window.ran=1">x</a>', "<a>x</a>"],
  ['<a href="data:text/html,<script>window.ran=1</script>">x</a>', "<a>x</a>"],
  ['<a href="vbscript:msgbox(1)">x</a>', "<a>x</a>"],
  ['<iframe srcdoc="<script>parent.ran=1</script>"></iframe>after', "after"],
  ['<iframe src="javascript:parent.ran=1"></iframe>', ""],
  ['<object data="javascript:window.ran=1"></object><embed src="javascript:window.ran=1">', ""],
  [
    '<div style="width: expression(window.ran=1); background: url(javascript:1)">x</div>',
    "<div>x</div>",
  ],
  ["<style>*{background:url(javascript:1)}</style>x", "x"],
  ["<svg><script>window.ran=1</script></svg>", ""],
  ['<svg onload="window.ran=1"><circle r="1"></circle></svg>', ""],
  ['<svg><foreignObject><img src="x" onerror="window.ran=1"></foreignObject></svg>', ""],
  ['<math><mtext><table><mglyph><style><img src="x" onerror="window.ran=1">', ""],
  ['<meta http-equiv="refresh" content="0;url=javascript:window.ran=1">', ""],
  ['<base href="javascript:/"><link rel="import" href="x">', ""],
  ['<form action="javascript:1"><button formaction="javascript:1">b</button></form>', ""],
  ['<img src="data:image/svg+xml,<svg onload=window.ran=1>">', "<img></img>"],
  ['<img src="data:text/html;base64,PHNjcmlwdD4=">', "<img></img>"],
  ['<details open ontoggle="window.ran=1">x</details>', "x"],
  ['<p id="clobber" name="x" class="c" data-x="1" tabindex="1">t</p>', "<p>t</p>"],
  ['<noscript><p title="</noscript><img src=x onerror=window.ran=1>"></noscript>', ""],
  ["<template><script>window.ran=1</script></template>", ""],
  ["<!-- <img src=x onerror=window.ran=1> -->x", "x"],
];

describe("pasted HTML", () => {
  it("keeps nothing that could run script, load a frame or restyle the page", () => {
    for (const [payload, inserted] of ATTACKS) {
      const nodes = pastedHtml(payload);
      expect([payload, render(nodes)]).toEqual([payload, inserted]);
      for (const element of elements(nodes)) {
        for (const [name, value] of element.attributes) {
          expect(name).toMatch(
            /^(href|src|alt|width|height|colspan|rowspan|scope|span|start|reversed|value|title|dir|lang)$/,
          );
          expect(value).not.toMatch(
            /^\s*(?:javascript|vbscript|data:(?!image\/(?:png|gif|jpeg|webp|avif|bmp);))/i,
          );
        }
      }
    }
  });

  it("keeps formatting, structure, web links and raster images", () => {
    expect(
      render(
        pastedHtml(
          '<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:700">Bold</span> <a href="https://example.com/a?b=1">link</a></p></b>' +
            '<table><tr><td colspan="2">c</td></tr></table><ol start="3"><li>i</li></ol>' +
            '<img src="data:image/png;base64,AAAA" alt="dot"><a href="mailto:a@b.c">m</a>',
        ),
      ),
    ).toBe(
      '<b><p dir="ltr"><span>Bold</span> <a href="https://example.com/a?b=1">link</a></p></b>' +
        '<table><tbody><tr><td colspan="2">c</td></tr></tbody></table><ol start="3"><li>i</li></ol>' +
        '<img src="data:image/png;base64,AAAA" alt="dot"></img><a href="mailto:a@b.c">m</a>',
    );
  });
});
