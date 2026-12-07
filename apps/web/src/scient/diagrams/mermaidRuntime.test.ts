import { describe, expect, it } from "vite-plus/test";

import { rebaseMermaidSvgIds } from "./mermaidRuntime";

describe("rebaseMermaidSvgIds", () => {
  it("rebases marker, mask, link, style, and accessibility references together", () => {
    const svg = `<svg aria-labelledby="title-id description-id">
      <title id="title-id">Lifecycle</title>
      <desc id='description-id'>A description</desc>
      <defs><marker id="arrow-id"></marker><mask id="mask-id"></mask></defs>
      <style>#node-id{marker-end:url(#arrow-id)}</style>
      <g id="node-id" aria-describedby="description-id" mask="url('#mask-id')">
        <a href="#node-id"><path marker-end="url(#arrow-id)" /></a>
      </g>
    </svg>`;

    const rebased = rebaseMermaidSvgIds(svg, "instance-a");

    expect(rebased).not.toContain('id="title-id"');
    expect(rebased).not.toContain("#arrow-id");
    expect(rebased).not.toContain('aria-labelledby="title-id description-id"');
    expect(rebased).toContain('id="instance-a-0"');
    expect(rebased).toContain('aria-labelledby="instance-a-0 instance-a-1"');
    expect(rebased).toContain("url(#instance-a-2)");
    expect(rebased).toContain("url('#instance-a-3')");
    expect(rebased).toContain('href="#instance-a-4"');
    expect(rebased).toContain('aria-describedby="instance-a-1"');
  });
});
