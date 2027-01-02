import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("gt-react", async (importOriginal) =>
  (await import("~/scient/testing/englishGTReact")).englishGTReact(await importOriginal()),
);

const testState = vi.hoisted(() => ({
  resources: [] as Array<unknown>,
  environments: new Set<unknown>(),
  assetState: "success" as "success" | "loading" | "failure",
}));

vi.mock("~/state/server", async (original) => {
  const actual = await original<typeof import("~/state/server")>();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: () => "render-server-config",
    },
  };
});
vi.mock("@effect/atom-react", async () => {
  const { AsyncResult } = await import("effect/reactivity");
  return {
    useAtomValue: (atom: unknown) =>
      atom === "render-server-config" ? null : AsyncResult.initial(),
    useAtomRefresh: () => vi.fn(),
  };
});
vi.mock("../assets/assetUrls", () => ({
  // Single static render. The retained-image hook handles reconnects across renders.
  useShownImageAssetUrlState: (_environmentId: unknown, _resource: unknown, state: unknown) =>
    state,
  useAssetUrlRefresh: () => vi.fn(),
  useAssetUrlState: (environmentId: unknown, resource: unknown) => {
    testState.environments.add(environmentId);
    testState.resources.push(resource);
    if (testState.assetState === "loading") return { _tag: "Loading" };
    if (testState.assetState === "failure") return { _tag: "Failure", refresh: vi.fn() };
    return {
      _tag: "Success",
      url: "https://signed.test/workspace-image.svg",
    };
  },
}));
vi.mock("../hooks/useTheme", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../hooks/useTheme")>()),
  useTheme: () => ({ resolvedTheme: "dark" }),
  useRenderedAppearance: () => "dark",
}));
vi.mock("../state/use-atom-query-runner", () => ({ useAtomQueryRunner: () => vi.fn() }));
vi.mock("../state/use-atom-command", () => ({ useAtomCommand: () => vi.fn() }));
vi.mock("../state/environments", async (original) => ({
  ...(await original()),
  useEnvironment: () => undefined,
}));
vi.mock("../state/session", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../state/session")>()),
  usePreparedConnection: () => ({ _tag: "None" }),
  useEnvironmentScope: () => false,
}));
vi.mock("../state/entities", () => ({
  readThreadShell: () => null,
  useProjects: () => [],
  useServerConfigs: () => new Map(),
}));
vi.mock("../remoteOpen", () => ({
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }),
}));
vi.mock("../editorPreferences", () => ({
  useOpenInPreferredEditor: () => vi.fn(),
  usePreferredEditor: () => [null, vi.fn()],
}));
vi.mock("~/lib/openPullRequestLink", () => ({
  findProjectOnChangeRequestHost: () => undefined,
  parseChangeRequestUrl: () => null,
  resolvePullRequestPreviewTarget: () => null,
  useOpenChangeRequestLink: () => vi.fn(),
}));

import ChatMarkdown from "./ChatMarkdown";
import { FileMarkdownPreview } from "./files/FileMarkdownPreview";
import { markdownPieces } from "./files/markdownPieces";

const threadRef = {
  environmentId: EnvironmentId.make("env-windows"),
  threadId: ThreadId.make("thread-windows"),
};

function render(
  markdown: string,
  parseRawHtml = true,
  contentDirection?: "auto" | "ltr" | "rtl",
): string {
  return renderToStaticMarkup(
    <ChatMarkdown
      cwd={"C:\\Users\\shawn\\project"}
      threadRef={threadRef}
      text={markdown}
      parseRawHtml={parseRawHtml}
      {...(contentDirection === undefined ? {} : { contentDirection })}
    />,
  );
}

function renderWithoutThread(markdown: string): string {
  return renderToStaticMarkup(<ChatMarkdown cwd={"C:\\Users\\shawn\\project"} text={markdown} />);
}

function renderFilePreview(cwd: string, relativePath: string, text: string): string {
  return renderToStaticMarkup(
    <FileMarkdownPreview
      cwd={cwd}
      relativePath={relativePath}
      piece={markdownPieces(text, true)[0]!}
      threadRef={threadRef}
      workspaceMutationId={null}
    />,
  );
}

function copiedMarkdownFrom(html: string): string {
  const copy = /data-markdown-copy="([^"]*)"/.exec(html)?.[1]?.replaceAll("&quot;", '"');
  expect(copy).toBeDefined();
  return copy ?? "";
}

describe("ChatMarkdown workspace images", () => {
  beforeEach(() => {
    testState.resources = [];
    testState.environments.clear();
    testState.assetState = "success";
  });

  it.each([
    [
      "/workspace/project",
      "docs/README.md",
      "/workspace/project/docs/images/diagram.png",
      "docs/images/diagram.png",
    ],
    [
      "C:\\Users\\shawn\\project",
      "docs\\README.md",
      "C:\\Users\\shawn\\project\\docs\\images\\diagram.png",
      "docs/images/diagram.png",
    ],
    // A folder name ending in `:05` is not a line suffix.
    [
      "/workspace/project",
      "2026-11-23T14:05/README.md",
      "/workspace/project/2026-11-23T14:05/images/diagram.png",
      "2026-11-23T14:05/images/diagram.png",
    ],
  ])(
    "uses rooted asset access for standalone, inline, and centered images beside a file in %s",
    (cwd, relativePath, expectedPath, expectedRelativePath) => {
      for (const markdown of [
        "![diagram](images/diagram.png)",
        'Inline <img src="images/diagram.png" width="36" height="24"> badge.',
        '<p align="center"><img src="images/diagram.png" width="240"></p>',
      ]) {
        testState.resources = [];
        renderFilePreview(cwd, relativePath, markdown);

        expect(testState.resources).toEqual([
          {
            _tag: "workspace-file",
            cwd,
            relativePath: expectedRelativePath,
            threadId: threadRef.threadId,
            path: expectedPath,
          },
        ]);
      }
    },
  );

  it("loads every Windows workspace path form through a signed asset URL", () => {
    const imagePath = "C:/Users/shawn/project/.t3/workspace-image.svg";
    const html = render(
      [
        "![relative](.t3/workspace-image.svg)",
        `![absolute](${imagePath})`,
        `![file URL](file:///${imagePath})`,
      ].join("\n\n"),
    );

    expect(testState.resources).toEqual([
      {
        _tag: "workspace-file",
        cwd: "C:\\Users\\shawn\\project",
        relativePath: ".t3/workspace-image.svg",
        threadId: threadRef.threadId,
        path: "C:\\Users\\shawn\\project\\.t3\\workspace-image.svg",
      },
      {
        _tag: "workspace-file",
        cwd: "C:\\Users\\shawn\\project",
        relativePath: ".t3/workspace-image.svg",
        threadId: threadRef.threadId,
        path: "C:\\Users\\shawn\\project\\.t3\\workspace-image.svg",
      },
      {
        _tag: "workspace-file",
        cwd: "C:\\Users\\shawn\\project",
        relativePath: ".t3/workspace-image.svg",
        threadId: threadRef.threadId,
        path: "C:\\Users\\shawn\\project\\.t3\\workspace-image.svg",
      },
    ]);
    expect(html.match(/<img[^>]+src="https:\/\/signed\.test\/workspace-image\.svg"/g)).toHaveLength(
      3,
    );
    expect([...testState.environments]).toEqual([threadRef.environmentId]);
    // An SVG drawn by anything but an image could run its scripts.
    expect(html).not.toMatch(/<(?:iframe|object|embed)\b/);
    expect(html.match(/data-scient-inline-workspace-image="true"/g)).toHaveLength(3);
    expect(
      html.match(/<img[^>]+class="[^"]*max-h-\[32rem\] max-w-full object-contain/g),
    ).toHaveLength(3);
    expect(html.match(/data-scient-visual-card[^>]+class="[^"]*max-w-full/g)).toHaveLength(3);
    expect(html).not.toContain("Image unavailable");
  });

  it("signs images on the workspace UNC share without contacting another share", () => {
    const cwd = "\\\\server\\share";
    const html = renderToStaticMarkup(
      <ChatMarkdown
        cwd={cwd}
        threadRef={threadRef}
        text={[
          "![authorized](file://server/share/workspace-image.svg)",
          "![different host](file://another-server/share/workspace-image.svg)",
          "![different share](file://server/another-share/workspace-image.svg)",
        ].join("\n\n")}
      />,
    );
    expect(testState.resources).toEqual([
      {
        _tag: "workspace-file",
        cwd,
        relativePath: "workspace-image.svg",
        threadId: threadRef.threadId,
        path: "\\\\server\\share\\workspace-image.svg",
      },
    ]);
    expect(html.match(/<img[^>]+src="https:\/\/signed\.test\/workspace-image\.svg"/g)).toHaveLength(
      1,
    );
  });

  it("loads a POSIX absolute path and file URI through a signed asset URL", () => {
    const html = renderToStaticMarkup(
      <ChatMarkdown
        cwd="/workspace/project"
        threadRef={threadRef}
        text={[
          "![absolute](/tmp/embed-test/2.png)",
          "![file URL](file:///tmp/embed-test/5.png)",
        ].join("\n\n")}
      />,
    );

    expect(testState.resources).toEqual([
      { _tag: "media-file", threadId: threadRef.threadId, path: "/tmp/embed-test/2.png" },
      { _tag: "media-file", threadId: threadRef.threadId, path: "/tmp/embed-test/5.png" },
    ]);
    expect(html).not.toContain("Image unavailable");
  });

  it("normalizes a drive-absolute src in raw image HTML", () => {
    const html = render(String.raw`<img src="D:\screens\workspace-image.svg" alt="raw">`);

    expect(testState.resources).toEqual([
      {
        _tag: "media-file",
        threadId: threadRef.threadId,
        path: "D:/screens/workspace-image.svg",
      },
    ]);
    expect(html).toContain("https://signed.test/workspace-image.svg");
  });

  it("escapes a closing bracket in authored image alt text", () => {
    const markdown = String.raw`![build\] badge](badge.svg)`;

    expect(copiedMarkdownFrom(render(markdown))).toBe(markdown);
  });

  // regression: c0e09f323a fix(web): render nested markdown images correctly (#8501)
  it("escapes a literal backslash in authored image alt text", () => {
    const markdown = String.raw`![folder\\name](badge.svg)`;

    expect(copiedMarkdownFrom(render(markdown))).toBe(markdown);
  });

  it("escapes a literal backslash before a quote in an authored image title", () => {
    const html = render(
      String.raw`<img src="images/logo.svg" alt="logo" title="Path \&quot;Title\&quot;">`,
    );

    expect(copiedMarkdownFrom(html)).toBe(
      String.raw`![logo](images/logo.svg "Path \\\"Title\\\"")`,
    );
  });

  it("keeps standalone workspace images and BiDi in literal-HTML mode", () => {
    testState.assetState = "loading";

    const html = render(
      [
        "שלב ראשון → שלב שני",
        "![loading](.t3/workspace-image.svg)",
        "<script>globalThis.__scientXss = 1</script>",
      ].join("\n\n"),
      false,
      "rtl",
    );

    expect(html).toContain("שלב ראשון ← שלב שני");
    expect(html).toContain("Loading image…");
    expect(html).toContain('data-scient-inline-workspace-image="true"');
    expect(html).toContain("&lt;script&gt;globalThis.__scientXss = 1&lt;/script&gt;");
    expect(html).not.toMatch(/<script(?:\s|>)/iu);
  });

  it("never passes a workspace source to a raw image when thread context is unavailable", () => {
    const html = renderWithoutThread(
      "![file URL](file:///C:/Users/shawn/project/workspace-image.svg)",
    );

    expect(testState.resources).toEqual([]);
    expect(html).toContain("Image preview is unavailable without an active workspace.");
    expect(html).toContain('data-scient-inline-workspace-image-pending="unavailable"');
    expect(html).not.toContain("file://");
  });

  it("blocks unsupported image schemes instead of passing them to a raw image", () => {
    const html = render("![unsupported](content://media/image/1)");

    expect(testState.resources).toEqual([]);
    expect(html).toContain("Image unavailable");
    expect(html).not.toContain("content://");
  });

  it("shows remote images as a referenced link without requesting them", () => {
    const html = render("![remote](https://example.com/image.png)");

    expect(testState.resources).toEqual([]);
    expect(html).not.toMatch(/<img[^>]*src="https:\/\/example\.com/);
    expect(html).toContain('href="https://example.com/image.png"');
    expect(html).toContain(">Load image</button>");
    expect(html).not.toContain("Image unavailable");
  });
});
