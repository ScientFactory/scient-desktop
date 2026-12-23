import { afterEach, expect, it, vi } from "vite-plus/test";
import { createLatexSurfaceImports, inkAllowed } from "./latexSurfaceImports";

afterEach(() => {
  vi.unstubAllGlobals();
});

it("admits only exact paths and fails closed when storage is invalid or unavailable", () => {
  const getItem = vi.fn(() => '["draft/paper.tex"]');
  vi.stubGlobal("sessionStorage", { getItem });
  expect(inkAllowed("draft/paper.tex")).toBe(true);
  expect(getItem).toHaveBeenCalledWith("scient.ink.files");
  expect(inkAllowed("paper.tex")).toBe(false);
  expect(inkAllowed("draft/Paper.tex")).toBe(false);
  getItem.mockReturnValue('"draft/paper.tex"');
  expect(inkAllowed("draft/paper.tex")).toBe(false);
  getItem.mockReturnValue("[");
  expect(inkAllowed("draft/paper.tex")).toBe(false);
  getItem.mockImplementation(() => {
    throw new Error("storage disabled");
  });
  expect(inkAllowed("draft/paper.tex")).toBe(false);
});

it("warms the worker alongside Ink and joins the pending import without starting standard Visual", async () => {
  vi.stubGlobal("sessionStorage", { getItem: () => '["draft/paper.tex"]' });
  const ready = Promise.withResolvers<void>();
  const gates = {
    surface: vi.fn(async () => ({ ScientLatexSurface: () => null })),
    visual: vi.fn(async () => ({ LatexProjectVisualEditor: () => null })),
    ink: vi.fn(async () => {
      await ready.promise;
      return { default: () => null };
    }),
    warm: vi.fn(async () => {}),
  };
  const { loadInkSurface, preloadLatexVisual } = createLatexSurfaceImports({
    surface: gates.surface,
    visual: gates.visual,
    ink: { load: gates.ink, warm: gates.warm },
  });
  expect(gates.warm).not.toHaveBeenCalled();
  expect(gates.ink).not.toHaveBeenCalled();
  preloadLatexVisual("draft/paper.tex");
  await vi.waitFor(() => {
    expect(gates.surface).toHaveBeenCalledOnce();
    expect(gates.ink).toHaveBeenCalledOnce();
    expect(gates.warm).toHaveBeenCalledOnce();
  });
  const requested = loadInkSurface();
  expect(loadInkSurface()).toBe(requested);
  ready.resolve();
  expect((await requested).default).toBeTypeOf("function");
  expect(gates.visual).not.toHaveBeenCalled();
  preloadLatexVisual("other/paper.tex");
  await vi.waitFor(() => expect(gates.visual).toHaveBeenCalledOnce());
  expect(gates.warm).toHaveBeenCalledOnce();
});
