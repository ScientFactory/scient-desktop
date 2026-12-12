import {
  render as _fixtureRender,
  type Screen,
  stubGlobal as _fixtureStubGlobal,
  act,
} from "../../../test/render";

import type { ScientDocumentPageInput } from "@t3tools/contracts";

import { describe, expect, it, vi } from "vite-plus/test";

import * as katex from "../math/katexRuntime";
import { countDocumentBlocks, DocumentPageTracker } from "./documentPageReadiness";
import { ScientDocumentPage, SHORT_CODE_BLOCK_LINES } from "./ScientDocumentPage";

vi.mock("../diagrams/mermaidRuntime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../diagrams/mermaidRuntime")>();
  return {
    ...actual,
    renderMermaidDiagram: vi.fn(async (source: string) => {
      if (source.includes("chunk")) {
        throw new actual.MermaidRenderError({
          cause: new TypeError("Failed to fetch dynamically imported module: /assets/mermaid.js"),
        });
      }
      return { svg: '<svg data-test-diagram="yes"><text>Rendered diagram</text></svg>' };
    }),
  };
});

async function _cleanupFixture0(_fixture: _Fixture) {
  while (_fixture.root0.length > 0) await act(() => _fixture.root0.pop()!.unmount());
  _clearOwnedDOM(_fixture);
}

const input = (markdown: string, overrides: Partial<ScientDocumentPageInput> = {}) =>
  ({
    protocol: 1,
    captureId: "0f8fad5b-d9cb-469f-a165-70867728950e",
    documentKind: "workspace-file",
    sourceDigest: `sha256:${"a".repeat(64)}`,
    profile: "document",
    title: "Fixture title",
    language: null,
    direction: "auto",
    createdAt: null,
    markdown,
    assets: [
      {
        id: "image-0001",
        role: "image",
        fileName: "plot.png",
        mediaType: "image/png",
        content: { _tag: "captured", path: "assets/0001.png" },
      },
      {
        id: "image-0002",
        role: "image",
        fileName: "missing.png",
        mediaType: "application/octet-stream",
        content: { _tag: "unavailable", reason: "missing" },
      },
      {
        id: "attachment-1",
        role: "attachment",
        fileName: "data.csv",
        mediaType: "text/csv",
        content: { _tag: "unavailable", reason: "unsupported" },
      },
    ],
    warnings: [{ code: "resource-unresolved", message: "Bundle warning one." }],
    ...overrides,
  }) satisfies ScientDocumentPageInput;

async function renderPage(
  _fixture: _Fixture,
  page: ScientDocumentPageInput,
  renderWarnings: string[] = [],
  inputUrl = new URL("https://environment.test/api/assets/token/document.json"),
) {
  const container = document.createElement("div");
  document.body.append(_ownDOM(_fixture, container));
  const root = _fixture.stack.use(
    await _fixtureRender(null, { container: container, router: false }),
  );
  _fixture.root0.push(root);
  const tracker = new DocumentPageTracker();
  await act(async () => {
    await root.rerender(
      <ScientDocumentPage
        input={page}
        inputUrl={inputUrl}
        katex={katex}
        tracker={tracker}
        renderWarnings={renderWarnings}
      />,
    );
  });
  await vi.waitFor(() =>
    expect(container.querySelector('[data-scient-diagram="pending"]')).toBeNull(),
  );
  return { article: container.querySelector<HTMLElement>("article")!, tracker };
}

describe("ScientDocumentPage", () => {
  it("renders the complete document in print form without chat interaction", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const longCode = Array.from({ length: SHORT_CODE_BLOCK_LINES + 5 }, (_, i) => `line ${i}`);
    const { article, tracker } = await renderPage(
      _fixture,
      input(
        [
          "Intro with $x^2$ and a [web link](https://example.com) and [a file](notes/other.md).",
          "",
          "## Section",
          "",
          "$$",
          "\\frac{1}{2}",
          "$$",
          "",
          "```ts",
          "const short = 1;",
          "```",
          "",
          "```python",
          ...longCode,
          "```",
          "",
          "| A | B |",
          "| - | - |",
          "| 1 | 2 |",
          "",
          '![Plot](scient-asset:image-0001 "Figure caption") ![Gone](scient-asset:image-0002)',
          "",
          "![Remote](https://example.com/r.png) ![Local](figures/x.png)",
          "",
          "[data.csv](scient-asset:attachment-1)",
          "",
          "<details><summary>More</summary>Hidden text</details>",
          "",
          '<iframe src="https://example.com"></iframe>',
          "",
          "```mermaid",
          "flowchart LR",
          "  A --> B",
          "```",
          "",
          "```vega-lite",
          "{}",
          "```",
          "",
          "[jump](#section)",
        ].join("\n"),
      ),
      ["A limitation found while rendering."],
    );

    // The title becomes the level-one heading the PDF outline needs.
    expect(article.querySelector("h1")?.textContent).toBe("Fixture title");
    expect(article.querySelector("a[href='https://example.com']")?.textContent).toBe("web link");
    expect(article.querySelector(".scient-document-inert-link")?.textContent).toBe("a file");
    expect(article.querySelector("a[href*='notes/other.md']")).toBeNull();
    expect(article.querySelector(".scient-document-attachment")?.textContent).toBe(
      "data.csv (attachment: data.csv)",
    );
    const image = article.querySelector<HTMLImageElement>("img[data-scient-asset='image-0001']");
    expect(image?.getAttribute("src")).toBe(
      "https://environment.test/api/assets/token/assets/0001.png",
    );
    expect(article.textContent).toContain("Figure caption");
    expect(article.textContent).toContain("Image unavailable: missing.png (not found)");
    expect(article.textContent).toContain("Remote image not included: https://example.com/r.png");
    expect(article.textContent).toContain("Image unavailable: Local");
    expect(article.querySelector("details")?.hasAttribute("open")).toBe(true);
    expect(article.querySelector("iframe")).toBeNull();
    expect(article.querySelector("[data-scient-math='display'] .katex")).not.toBeNull();
    expect(article.querySelector("[data-scient-math='inline'] .katex")).not.toBeNull();
    const codeBlocks = article.querySelectorAll("[data-scient-code-block]");
    expect(codeBlocks).toHaveLength(3);
    expect(codeBlocks[0]?.hasAttribute("data-short")).toBe(true);
    expect(codeBlocks[1]?.hasAttribute("data-short")).toBe(false);
    expect(article.querySelector("[data-scient-diagram='rendered'] svg")).not.toBeNull();
    expect(article.querySelector(".scient-document-notes")?.textContent).toContain(
      "Bundle warning one.",
    );
    expect(article.querySelector(".scient-document-notes")?.textContent).toContain(
      "A limitation found while rendering.",
    );
    expect(countDocumentBlocks(article)).toMatchObject({
      headings: 3,
      tables: 1,
      codeBlocks: 3,
      inlineMath: 1,
      displayMath: 1,
      diagrams: 1,
      images: 1,
    });
    expect(tracker.diagnostics.map((diagnostic) => diagnostic.code).toSorted()).toEqual([
      "missing-image",
      "raw-html-sanitized",
      "remote-image-omitted",
      "unsupported-diagram-language",
    ]);
    expect(tracker.diagnostics.every((diagnostic) => diagnostic.severity === "warning")).toBe(true);
  });

  describe("a captured image that does not display", () => {
    const capturedBytes = Uint8Array.from(
      atob(
        "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAACXBIWXMAAAABAAAAAQBPJcTWAAAAFElEQVR4nGNkIBGwjGoY1TB8NQAAYgAAPn161xsAAAAASUVORK5CYII=",
      ),
      (character) => character.charCodeAt(0),
    );
    const capturedDigest = crypto.subtle
      .digest("SHA-256", capturedBytes)
      .then(
        (bytes) =>
          `sha256:${Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("")}`,
      );
    const withDigest = (sha256?: string) =>
      input("![Plot](scient-asset:image-0001)\n", {
        assets: [
          {
            id: "image-0001",
            role: "image",
            fileName: "plot.png",
            mediaType: "image/png",
            content: {
              _tag: "captured",
              path: "assets/0001.png",
              ...(sha256 === undefined ? {} : { sha256 }),
            },
          },
        ],
      });

    async function _cleanupFixture1(_fixture: _Fixture) {
      vi.unstubAllGlobals();
    }

    async function fail(
      _fixture: _Fixture,
      page: ScientDocumentPageInput,
      served: () => Promise<Response>,
      event: "error" | "load" = "error",
      size = { width: 0, height: 0 },
    ) {
      const verification = Promise.withResolvers<void>();
      const fetchCapture = vi.fn(async () => {
        await verification.promise;
        return served();
      });
      _fixture.stack.use(_fixtureStubGlobal("fetch", fetchCapture));
      const nativeDecode = event === "load" && size.width > 0;
      const rendered = await renderPage(
        _fixture,
        page,
        [],
        nativeDecode ? new URL("/test/fixtures/document.json", window.location.href) : undefined,
      );
      try {
        const image = rendered.article.querySelector("img")!;
        if (nativeDecode) {
          await vi.waitFor(() => expect(image.complete).toBe(true));
          expect(image.naturalWidth).toBeGreaterThan(0);
        } else {
          Object.defineProperty(image, "naturalWidth", { value: size.width });
          Object.defineProperty(image, "naturalHeight", { value: size.height });
          await act(async () => {
            image.dispatchEvent(new Event(event));
          });
        }
      } finally {
        verification.resolve();
      }
      // The page fetches and hashes the image again before it decides; wait
      // for that work, which the tracker holds open, to finish.
      await act(async () => {
        expect(await rendered.tracker.settle(5_000)).toBe(true);
      });
      return { ...rendered, fetchCapture };
    }

    it("prints a placeholder and an export note when it was served but does not decode", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));

      const { article, tracker, fetchCapture } = await fail(
        _fixture,
        withDigest(await capturedDigest),
        async () => new Response(capturedBytes),
        "error",
      );
      expect(fetchCapture).toHaveBeenCalledWith(
        "https://environment.test/api/assets/token/assets/0001.png",
        { credentials: "omit", cache: "no-store" },
      );
      expect(article.textContent).toContain("Image could not be displayed: plot.png");
      expect(article.querySelectorAll("img")).toHaveLength(0);
      expect(tracker.failed).toBe(false);
      expect(tracker.diagnostics).toEqual([
        {
          severity: "warning",
          code: "missing-image",
          detail: 'The image "plot.png" could not be decoded and is shown as a placeholder.',
        },
      ]);
      expect([...tracker.unresolvedAssets]).toEqual([]);
    });

    it("checks a captured image that decodes against the capture, and keeps it", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));

      const { article, tracker, fetchCapture } = await fail(
        _fixture,
        withDigest(await capturedDigest),
        async () => new Response(capturedBytes),
        "load",
        { width: 320, height: 180 },
      );
      expect(article.querySelector("img[data-scient-asset='image-0001']")).not.toBeNull();
      expect(fetchCapture).toHaveBeenCalledOnce();
      expect([...tracker.verifiedAssets]).toEqual(["image-0001"]);
      expect(tracker.diagnostics).toEqual([]);
    });

    it("refuses a captured image that decodes but is not the captured bytes", async () => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));

      const { article, tracker } = await fail(
        _fixture,
        withDigest(await capturedDigest),
        async () => new Response(new TextEncoder().encode("a different, decodable image")),
        "load",
        { width: 320, height: 180 },
      );
      // The image itself displayed; the page still is not the capture.
      expect(article.querySelector("img[data-scient-asset='image-0001']")).not.toBeNull();
      expect(tracker.failed).toBe(true);
      expect(tracker.diagnostics).toEqual([
        {
          severity: "fatal",
          code: "resource-unresolved",
          detail: 'The captured image "plot.png" does not match the capture.',
        },
      ]);
      expect([...tracker.unresolvedAssets]).toEqual(["image-0001"]);
    });

    it.each([
      [
        "was never served",
        async () => new Response(null, { status: 404 }),
        'The captured image "plot.png" could not be loaded.',
      ],
      [
        "was served with other bytes than the capture",
        async () => new Response(new TextEncoder().encode("substituted")),
        'The captured image "plot.png" does not match the capture.',
      ],
    ])("refuses the page when it %s", async (_case, served, detail) => {
      await using _fixture = _createFixture();
      _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));
      _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));

      const { article, tracker } = await fail(_fixture, withDigest(await capturedDigest), served);
      expect(article.textContent).toContain("Image could not be displayed: plot.png");
      expect(tracker.failed).toBe(true);
      expect(tracker.diagnostics).toEqual([
        { severity: "fatal", code: "resource-unresolved", detail },
      ]);
      expect([...tracker.unresolvedAssets]).toEqual(["image-0001"]);
    });
  });

  it("treats a Mermaid runtime failure as fatal, not as a labelled placeholder", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { article, tracker } = await renderPage(_fixture, input("```mermaid\nchunk\n```\n"));
    expect(article.querySelector("[data-scient-diagram='error']")).not.toBeNull();
    expect(tracker.diagnostics).toEqual([
      expect.objectContaining({ severity: "fatal", code: "diagram-incomplete" }),
    ]);
  });

  it.each([
    ["YAML", "---\ntitle: Field notes\nauthor: Someone\ntags: [a, b]\n---\n"],
    ["TOML", '+++\ntitle = "Field notes"\nauthor = "Someone"\n+++\n'],
  ])("drops %s front matter instead of printing it", async (_kind, frontMatter) => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { article } = await renderPage(
      _fixture,
      input(`${frontMatter}\nBody paragraph.\n\n## Methods\n\nMore.\n`, {
        title: "Field notes",
      }),
    );
    expect(article.textContent).not.toMatch(/author|Someone|tags|title/u);
    expect(article.querySelector("hr")).toBeNull();
    // The front matter title titles the document; no heading comes from the metadata.
    expect(
      [...article.querySelectorAll(":scope > h1, :scope > h2")].map(
        (heading) => heading.textContent,
      ),
    ).toEqual(["Field notes", "Methods"]);
    expect(article.querySelector("p")?.textContent).toBe("Body paragraph.");
  });

  it("uses the conversation layout and the resolved text direction", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const { article } = await renderPage(
      _fixture,
      input("## You · 27 Sep 2026\n\nשלום עולם, זו שאלה ארוכה בעברית.\n", {
        profile: "chat",
        documentKind: "conversation",
      }),
    );
    expect(article.classList.contains("scient-document--conversation")).toBe(true);
    expect(article.getAttribute("dir")).toBe("rtl");
    expect(article.dataset.scientDocument).toBe("conversation");
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    _ownedDOM: [] as Node[],

    stack,
    cleanup,
    root0: [] as Screen[],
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

function _ownDOM<T extends Node>(_fixture: _Fixture, node: T): T {
  _fixture._ownedDOM.push(node);
  _fixture.stack.defer(() => {
    node.parentNode?.removeChild(node);
  });
  return node;
}
function _clearOwnedDOM(_fixture: _Fixture) {
  for (const node of _fixture._ownedDOM.splice(0)) node.parentNode?.removeChild(node);
}
