import { describe, expect, it, vi } from "vite-plus/test";
import katex from "katex";

import { renderScientTexToHtml } from "./katexRuntime";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

describe("renderScientTexToHtml", () => {
  it("returns null for TeX KaTeX cannot parse, instead of error markup", () => {
    expect(renderScientTexToHtml("\\badcmd", false)).toBeNull();
    expect(renderScientTexToHtml("{unbalanced", false)).toBeNull();
  });

  it("typesets an equation that fails only because of an unescaped percent", () => {
    const html = renderScientTexToHtml("\\text{3.18% yield}", false);

    expect(html).not.toBeNull();
    expect(html).toContain("yield");
  });
});

it.each([
  String.raw`\href{https://example.test}{x}`,
  String.raw`\includegraphics{https://example.test/a.png}`,
])("keeps active TeX commands inert: %s", (tex) => {
  const html = renderScientTexToHtml(tex, false);
  expect(html).not.toBeNull();
  expect(html).toContain("katex");
  expect(html).toContain("<math");
  expect(html).not.toMatch(/<(?:a|img)\b/u);
  expect(html).not.toMatch(/(?:href|src)=["']https:/u);

  // The same active command would create a resource/link if trust were enabled.
  const trusted = katex.renderToString(tex, { trust: true, throwOnError: true, strict: "ignore" });
  expect(trusted).toMatch(/(?:href|src)=["']https:\/\/example\.test/u);
});
