import { expect, it, vi } from "vite-plus/test";
import * as Schema from "effect/Schema";
import {
  getLocalStorageItem,
  setLocalStorageItem,
  removeLocalStorageItem,
} from "~/hooks/useLocalStorage";
import { createLatexSurfaceImports, warmableLatexImport } from "./latexSurfaceImports";
import { intendsLatexVisual } from "../latex/latexPreviewMode";

it("starts both imports before either resolves and joins the same loads", async () => {
  const started: string[] = [];
  const surface = Promise.withResolvers<void>();
  const visual = Promise.withResolvers<void>();
  const { loadLatexSurface, loadProjectVisual, preloadLatexVisual } = createLatexSurfaceImports({
    surface: async () => {
      started.push("surface");
      await surface.promise;
      return { ScientLatexSurface: () => null };
    },
    visual: async () => {
      started.push("visual");
      await visual.promise;
      return { LatexProjectVisualEditor: () => null };
    },
  });
  expect(started).toEqual([]);
  preloadLatexVisual();
  preloadLatexVisual();
  await vi.waitFor(() => expect([...started].sort()).toEqual(["surface", "visual"]));
  const outer = loadLatexSurface();
  const editor = loadProjectVisual();
  expect(loadLatexSurface()).toBe(outer);
  expect(loadProjectVisual()).toBe(editor);
  visual.resolve();
  expect((await editor).default).toBeTypeOf("function");
  surface.resolve();
  expect((await outer).default).toBeTypeOf("function");
});

it.each([true, false])("allows demand to retry a failed preload, joined %s", async (joined) => {
  const gate = Promise.withResolvers<string>();
  const load = vi.fn(async () => "retry").mockImplementationOnce(() => gate.promise);
  const chunk = warmableLatexImport(load);
  chunk.preload();
  chunk.preload();
  const inFlight = joined ? chunk.open() : undefined;
  expect(load).toHaveBeenCalledOnce();
  gate.reject(new Error("offline"));
  await gate.promise.catch(() => {});
  expect(await (inFlight ?? chunk.open())).toBe("retry");
  chunk.preload();
  expect(await chunk.open()).toBe("retry");
  expect(load).toHaveBeenCalledTimes(2);
});

it("does not retry failed speculation on its own or repeatedly retry demand", async () => {
  const load = vi.fn(async () => {
    throw new Error("offline");
  });
  const chunk = warmableLatexImport(load);
  chunk.preload();
  await Promise.resolve();
  await Promise.resolve();
  expect(load).toHaveBeenCalledOnce();
  await expect(chunk.open()).rejects.toThrow("offline");
  expect(load).toHaveBeenCalledTimes(2);
});

it("respects explicit modes, stored Split side, legacy choices and source reveals", () => {
  const mode = "scient.latexPreviewMode";
  const side = "scient.latexSplitPreview";
  const saved = [mode, side].map((key) => ({
    key,
    value: getLocalStorageItem(key, Schema.String),
  }));
  try {
    removeLocalStorageItem(mode);
    removeLocalStorageItem(side);
    expect(intendsLatexVisual(undefined, null)).toBe(true);
    expect(intendsLatexVisual(undefined, 4)).toBe(false);
    expect(intendsLatexVisual("source", null)).toBe(false);
    expect(intendsLatexVisual("pdf", null)).toBe(false);
    setLocalStorageItem(mode, "pdf", Schema.String);
    expect(intendsLatexVisual(undefined, null)).toBe(false);
    expect(intendsLatexVisual("visual", null)).toBe(true);
    expect(intendsLatexVisual("split", null)).toBe(false);
    setLocalStorageItem(mode, "visual", Schema.String);
    expect(intendsLatexVisual("split", null)).toBe(true);
    setLocalStorageItem(mode, "split", Schema.String);
    setLocalStorageItem(side, "pdf", Schema.String);
    expect(intendsLatexVisual(undefined, null)).toBe(false);
    setLocalStorageItem(side, "visual", Schema.String);
    expect(intendsLatexVisual(undefined, null)).toBe(true);
    setLocalStorageItem(mode, "source", Schema.String);
    expect(intendsLatexVisual(undefined, null)).toBe(false);
    expect(intendsLatexVisual("visual", 4)).toBe(true);
  } finally {
    for (const { key, value } of saved) {
      if (value === null) removeLocalStorageItem(key);
      else setLocalStorageItem(key, value, Schema.String);
    }
  }
});
