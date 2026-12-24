import { describe, expect, it } from "vite-plus/test";
import { detectType, load, parse } from "pele/lazy";
import { blockedMermaidResources, mermaidModelResources } from "./blockedMermaidResources";

describe("authored diagram resource notices", () => {
  it.each([
    `flowchart LR\nA@{ img: "https://example.invalid/resource" } --> B`,
    `sequenceDiagram\nparticipant A\nproperties A: {"icon":"https://example.invalid/resource"}\nA->>A: hi`,
    `sequenceDiagram\nparticipant A\nproperties A: {"\\u0069con":"https://example.invalid/\\u0072esource"}\nA->>A: hi`,
  ])("names only parsed image/actor resource fields: %s", async (source) => {
    await load(detectType(source));
    const resources = mermaidModelResources(parse(source));
    expect(resources).toEqual(["https://example.invalid/resource"]);
    expect(blockedMermaidResources(source, resources)).toEqual([
      "https://example.invalid/resource",
    ]);
  });

  it("still names resource-bearing styles, decoded CSS escapes and ignored configuration", () => {
    expect(
      blockedMermaidResources(
        "stateDiagram-v2\nclassDef c fill:red; background-image:u\\72l(https://example.invalid/a.png)",
      ),
    ).toContain("https://example.invalid/a.png");
    expect(
      blockedMermaidResources(
        '%%{init: {"themeCSS": "@font-face{src:url(https://example.invalid/font.woff2)}"}}%%\nflowchart LR\nA',
      ),
    ).toContain("https://example.invalid/font.woff2");
  });
});
