import { describe, expect, it } from "vite-plus/test";

import { sanitizePage, templatePicture } from "./templatePreviews";

describe("template pictures", () => {
  it("keeps a page as drawn but nothing that runs, loads, edits or takes focus", async () => {
    await using _fixture = _createFixture();

    const stored =
      '<div data-page-width="816" data-page-height="1056">' +
      '<div class="scient-latex-page-stage" id="stage" style="width: 816px">' +
      '<p contenteditable="true" tabindex="0" onclick="alert(1)">Weekly notes</p>' +
      '<a href="javascript:alert(1)">link</a><span onerror="alert(1)">x</span>' +
      "<script>alert(1)</script><iframe></iframe>" +
      "</div></div>";
    const picture = templatePicture(null, stored);
    expect(picture).toMatchObject({ kind: "page", width: 816, height: 1056 });
    const html = picture?.kind === "page" ? picture.html : "";
    expect(html).toContain("Weekly notes");
    expect(html).toContain('style="width: 816px"');
    for (const unsafe of [
      "onclick",
      "onerror",
      "javascript:",
      "<script",
      "<iframe",
      "contenteditable",
      "tabindex",
      'id="stage"',
    ])
      expect(html).not.toContain(unsafe);
  });

  it("keeps durable raster figures and drops transient URLs and loading styles", async () => {
    await using _fixture = _createFixture();

    const picture = templatePicture(
      null,
      '<div data-page-width="816" data-page-height="1056">' +
        '<img src="https://assets.test/figure?token=expires" srcset="https://assets.test/large 2x">' +
        '<img src="data:image/png;base64,AAAA"><div style="background-image: url(https://assets.test/image)"></div>' +
        '<svg><use href="https://assets.test/external.svg#image"/></svg></div>',
    );
    const html = picture?.kind === "page" ? picture.html : "";
    expect(html).toContain("data:image/png;base64,AAAA");
    expect(html).not.toContain("https:");
    expect(html).not.toContain("srcset");
  });

  it("keeps no style or attribute that can fetch a resource", async () => {
    await using _fixture = _createFixture();

    const element = document.createElement("div");
    element.innerHTML =
      '<p style="width: 10px; background-image: image-set(&quot;https://attacker.example/a.png&quot; 1x)">a</p>' +
      '<p style="background: u\\72l(https://attacker.example/b.png); color: red">b</p>' +
      '<p style="--x: url(https://attacker.example/c.png)">c</p>' +
      '<svg><rect fill="url(https://attacker.example/d.svg#p)"></rect><rect fill="url(#local)"></rect>' +
      '<rect fill="u\\72l(https://attacker.example/e.svg#p)"></rect>' +
      '<rect filter="url(#local) url(https://attacker.example/f.svg#p)"></rect></svg>' +
      '<p style="width: 10px">d</p>';
    sanitizePage(element);
    const html = element.innerHTML;
    expect(html).not.toContain("attacker.example");
    expect(html).toContain("width: 10px");
    expect(html).toContain('fill="url(#local)"');
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    stack,
    cleanup,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
