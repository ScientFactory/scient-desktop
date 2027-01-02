import { preloadChunk } from "~/lib/chunkReloadGuard";

/** Share one import between the file read and React.lazy. A failed preload
 * cannot poison a later open. If React already joined it, let that demand
 * make its own normal attempt before reporting a chunk error. */
export function warmableLatexImport<T>(load: () => Promise<T>) {
  let warming: Promise<T> | undefined;
  let requested: Promise<T> | undefined;
  return {
    preload() {
      if (warming || requested) return;
      preloadChunk(() => {
        warming = load().catch((error: unknown) => {
          warming = undefined;
          throw error;
        });
        return warming;
      });
    },
    open() {
      requested ??= (warming ? warming.catch(load) : load()).catch((error: unknown) => {
        requested = undefined;
        throw error;
      });
      return requested;
    },
  };
}

function createLatexSurfaceImports<S, V>(loaders: {
  surface: () => Promise<{ ScientLatexSurface: S }>;
  visual: () => Promise<{ LatexProjectVisualEditor: V }>;
}) {
  const surface = warmableLatexImport(() =>
    loaders.surface().then(({ ScientLatexSurface }) => ({ default: ScientLatexSurface })),
  );
  const visual = warmableLatexImport(() =>
    loaders
      .visual()
      .then(({ LatexProjectVisualEditor }) => ({ default: LatexProjectVisualEditor })),
  );
  function preloadLatexVisual() {
    surface.preload();
    visual.preload();
  }
  return {
    loadLatexSurface: surface.open,
    loadProjectVisual: visual.open,
    preloadLatexVisual,
  };
}

export const { loadLatexSurface, loadProjectVisual, preloadLatexVisual } =
  createLatexSurfaceImports({
    surface: () => import("../latex/source/ScientLatexSurface"),
    visual: () => import("../latex/scientTeX/LatexProjectVisualEditor"),
  });
