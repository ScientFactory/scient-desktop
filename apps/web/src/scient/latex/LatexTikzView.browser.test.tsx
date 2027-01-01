import { act, fakeTimers, render as _fixtureRender } from "../../../test/render";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientLatexArtworkRequest } from "@t3tools/contracts/scientLatex";

import { expect, it, vi } from "vite-plus/test";

const captured = vi.hoisted(() => ({
  requests: [] as Array<ScientLatexArtworkRequest>,
  response: { _tag: "unavailable", message: "Synthetic compiler response" } as
    | { _tag: "unavailable"; message: string }
    | {
        _tag: "ready";
        pdfBase64: string;
        raster?: { pngBase64: string; widthPoints: number; heightPoints: number };
      },
  pdfLoads: vi.fn(),
}));
vi.mock("@t3tools/client-runtime/state/scient-latex", () => ({
  renderEnvironmentLatexArtwork: ({ request }: { request: ScientLatexArtworkRequest }) => {
    captured.requests.push(request);
    return request;
  },
}));
vi.mock("~/lib/runtime", () => ({
  runtime: {
    runPromise: async () => captured.response,
  },
}));
vi.mock("~/state/session", () => ({ readPreparedConnection: () => ({}) }));
vi.mock("../pdf/pdfRuntime", () => ({ startPdfDocumentLoad: captured.pdfLoads }));

import { LatexTikzArtwork as Artwork } from "./LatexTikzView";
import { useState, type ComponentProps } from "react";
import { LatexLocalSourcePanel, LocalArtworkContext } from "./LatexLocalSourcePanel";

function LatexTikzArtwork(props: ComponentProps<typeof Artwork>) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const target = root?.querySelector(".scient-latex-tikz");
  const [outlet, setOutlet] = useState<HTMLDivElement | null>(null);
  return (
    <LocalArtworkContext value={target && outlet ? { target, outlet } : null}>
      <div ref={setRoot}>
        <Artwork {...props} />
      </div>
      <div ref={setOutlet} />
    </LocalArtworkContext>
  );
}

async function runPreview(panel: HTMLElement) {
  await expect
    .poll(() => panel.querySelector("button")?.textContent)
    .toBe("Run this drawing preview");
  panel.querySelector("button")!.click();
}

it("retains the PDF renderer for responses without native pixels", async () => {
  await using _fixture = _createFixture();

  captured.requests.length = 0;
  const destroy = vi.fn(async () => {});
  const render = vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() }));
  captured.pdfLoads.mockReset();
  captured.pdfLoads.mockReturnValue({
    promise: Promise.resolve({
      getPage: async () => ({
        getViewport: ({ scale }: { scale: number }) => ({ width: 72 * scale, height: 36 * scale }),
        render,
      }),
    }),
    destroy,
  });
  captured.response = { _tag: "ready", pdfBase64: "JVBERg==" };
  const panel = document.createElement("div");
  panel.className = "scient-latex-figure-panel";
  panel.style.width = "420px";
  document.body.append(panel);
  const root = _fixture.stack.use(await _fixtureRender(null, { container: panel, router: false }));
  try {
    await root.rerender(
      <LatexTikzArtwork
        source={String.raw`\begin{tikzpicture}\draw(0,0)--(1,1);\end{tikzpicture}`}
        preamble="\\usepackage{tikz}"
        environmentId={EnvironmentId.make("pdf-fallback-test")}
        cwd="/synthetic"
        relativePath="main.tex"
      />,
    );
    await runPreview(panel);
    await expect.poll(() => panel.querySelector("canvas")?.hidden).toBe(false);
    const painted = panel.querySelector("canvas")!;
    expect([painted.width, painted.height]).toEqual([192, 96]);
    expect([painted.style.width, painted.style.height]).toEqual(["96px", "48px"]);
    expect(captured.pdfLoads).toHaveBeenCalledOnce();
    expect(render).toHaveBeenCalledOnce();
    expect(destroy).toHaveBeenCalledOnce();
  } finally {
    await root.unmount();
    panel.remove();
    captured.response = { _tag: "unavailable", message: "Synthetic compiler response" };
    captured.pdfLoads.mockReset();
  }
});

it("releases a raster that finishes decoding after its editor is unmounted", async () => {
  await using _fixture = _createFixture();

  captured.requests.length = 0;
  captured.pdfLoads.mockClear();
  let finishDecode!: (bitmap: ImageBitmap) => void;
  const decode = vi.spyOn(window, "createImageBitmap").mockImplementation(
    () =>
      new Promise<ImageBitmap>((resolve) => {
        finishDecode = resolve;
      }),
  );
  const close = vi.fn();
  captured.response = {
    _tag: "ready",
    pdfBase64: "synthetic",
    raster: { pngBase64: "AA==", widthPoints: 3, heightPoints: 1.5 },
  };
  const panel = document.createElement("div");
  panel.className = "scient-latex-figure-panel";
  panel.style.width = "420px";
  document.body.append(panel);
  const root = _fixture.stack.use(await _fixtureRender(null, { container: panel, router: false }));
  let unmounted = false;
  try {
    await root.rerender(
      <LatexTikzArtwork
        source={String.raw`\begin{tikzpicture}\draw(0,0)--(1,1);\end{tikzpicture}`}
        preamble="\\usepackage{tikz}"
        environmentId={EnvironmentId.make("canceled-raster-test")}
        cwd="/synthetic"
        relativePath="main.tex"
      />,
    );
    await runPreview(panel);
    await expect.poll(() => decode.mock.calls.length).toBe(1);
    const canvas = panel.querySelector("canvas")!;
    const paint = vi.spyOn(canvas.getContext("2d")!, "drawImage");
    await root.unmount();
    unmounted = true;
    finishDecode({ width: 8, height: 4, close } as ImageBitmap);
    await expect.poll(() => close.mock.calls.length).toBe(1);
    expect(paint).not.toHaveBeenCalled();
    expect(captured.pdfLoads).not.toHaveBeenCalled();
  } finally {
    if (!unmounted) await root.unmount();
    decode.mockRestore();
    panel.remove();
    captured.response = { _tag: "unavailable", message: "Synthetic compiler response" };
  }
});

it("requires a new action whenever any preview input changes", async () => {
  await using _fixture = _createFixture();

  captured.requests.length = 0;
  captured.response = { _tag: "unavailable", message: "Synthetic compiler response" };
  const panel = document.createElement("div");
  panel.className = "scient-latex-figure-panel";
  panel.style.width = "420px";
  document.body.append(panel);
  const root = _fixture.stack.use(await _fixtureRender(null, { container: panel, router: false }));
  const original = {
    source: String.raw`\begin{tikzpicture}\draw(0,0)--(1,1);\end{tikzpicture}`,
    preamble: "\\usepackage{tikz}",
    environmentId: EnvironmentId.make("admission-test"),
    cwd: "/synthetic",
    relativePath: "main.tex",
    algorithmNumber: 1,
  };
  const changes = {
    source: String.raw`\begin{tikzpicture}\draw(0,0)--(2,2);\end{tikzpicture}`,
    preamble: "\\usepackage{tikz}\n\\newcommand{\\example}{changed}",
    environmentId: EnvironmentId.make("different-environment"),
    cwd: "/different-project",
    relativePath: "different.tex",
    algorithmNumber: 2,
  };
  try {
    using _clock = fakeTimers();
    await root.rerender(<LatexTikzArtwork {...original} />);
    await expect.poll(() => panel.textContent).toContain("this is not a sandbox");
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(captured.requests).toEqual([]);
    await runPreview(panel);
    await vi.waitFor(() => expect(captured.requests).toHaveLength(1));
    expect(captured.requests[0]).toMatchObject({
      authorization: "execute-host-tex",
      preamble: original.preamble,
      source: original.source,
      workspaceRoot: original.cwd,
      relativePath: original.relativePath,
    });
    // One mount walks every input; each starts from a freshly admitted original.
    for (const [index, field] of (
      ["source", "preamble", "relativePath", "cwd", "environmentId", "algorithmNumber"] as const
    ).entries()) {
      const admitted = index + 1;
      await root.rerender(<LatexTikzArtwork {...original} {...{ [field]: changes[field] }} />);
      await expect
        .poll(() => panel.querySelector("button")?.textContent, { message: `${field} changed` })
        .toBe("Run this drawing preview");
      expect(panel.querySelector("canvas")?.hidden, field).toBe(true);
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(captured.requests.length, field).toBe(admitted);
      // Returning to previously admitted text must not revive the old action.
      await root.rerender(<LatexTikzArtwork {...original} />);
      await expect
        .poll(() => panel.querySelector("button")?.textContent, { message: `${field} restored` })
        .toBe("Run this drawing preview");
      await act(() => vi.advanceTimersByTimeAsync(200));
      expect(captured.requests.length, field).toBe(admitted);
      await runPreview(panel);
      await vi.waitFor(() => expect(captured.requests, field).toHaveLength(admitted + 1));
    }
  } finally {
    await root.unmount();
    panel.remove();
  }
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

it("previews a renamed grid and uses the author's bar colour without executing TeX", async () => {
  const grid = String.raw`\newcommand{\tile}[4]{\begin{tikzpicture}
    \foreach \x/\y in {#4} \fill[gray!50] (\x,\y) rectangle +(1,1);
    \draw (0.01,0.01) grid (#2+0.99,#2+0.99);
    \foreach \x/\y in {#3} \filldraw (\x,\y) circle (6pt);
    \end{tikzpicture}}`;
  const chart = String.raw`\begin{tikzpicture}[x=1cm,y=1cm,font=\small]
    \draw[black] (0,0) -- (4,0);
    \foreach \x/\v/\lab in {1/2/A,3/4/B}{
      \fill[red] (\x-.3,0) rectangle (\x+.3,\v);
      \node[above] at (\x,\v) {$\v$};
      \node[below] at (\x,0) {\lab};
    }
    \end{tikzpicture}`;
  const panel = (draft: string) => (
    <LatexLocalSourcePanel
      path="paper.tex"
      from={0}
      setup={grid}
      original={draft}
      draft={draft}
      readOnly
      pending={false}
      slots={[]}
      schematic
      error={null}
      anchor={null}
      onOutlet={() => {}}
      onChange={() => {}}
      onApply={() => {}}
      onClose={() => {}}
    />
  );
  captured.requests.length = 0;
  await using screen = await _fixtureRender(panel(chart), { router: false });
  screen.container.style.setProperty("--scient-color-red", "#ff0000");
  const bar = screen.container.querySelector("rect")!;
  expect(getComputedStyle(bar).fill).toBe("rgb(255, 0, 0)");
  await screen.rerender(panel("$\\tile{scale=0.8}{1}{1/1}{1/0}$"));
  expect(screen.container.querySelector("[data-grid-preview]")).not.toBeNull();
  expect(captured.requests).toHaveLength(0);
});
