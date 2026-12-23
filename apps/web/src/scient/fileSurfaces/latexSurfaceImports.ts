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

export function createLatexSurfaceImports<S, V, I>(loaders: {
  surface: () => Promise<{ ScientLatexSurface: S }>;
  visual: () => Promise<{ LatexProjectVisualEditor: V }>;
  ink?: { load: () => Promise<I>; warm: () => Promise<void> } | undefined;
}) {
  const surface = warmableLatexImport(() =>
    loaders.surface().then(({ ScientLatexSurface }) => ({ default: ScientLatexSurface })),
  );
  const visual = warmableLatexImport(() =>
    loaders
      .visual()
      .then(({ LatexProjectVisualEditor }) => ({ default: LatexProjectVisualEditor })),
  );
  const ink = loaders.ink && warmableLatexImport(loaders.ink.load);
  function loadInkSurface() {
    if (!ink) return Promise.reject(new Error("Ink is only available in development."));
    return ink.open();
  }
  function preloadLatexVisual(path?: string) {
    surface.preload();
    if (ink && loaders.ink && path !== undefined && inkAllowed(path)) {
      ink.preload();
      // Warm independently of the component import. An idle worker can expire
      // between opens, so ask its own idempotent loader on each intended open.
      preloadChunk(loaders.ink.warm);
      return;
    }
    visual.preload();
  }
  return {
    loadLatexSurface: surface.open,
    loadProjectVisual: visual.open,
    loadInkSurface,
    preloadLatexVisual,
  };
}

export const { loadLatexSurface, loadProjectVisual, loadInkSurface, preloadLatexVisual } =
  createLatexSurfaceImports({
    surface: () => import("../latex/ScientLatexSurface"),
    visual: () => import("../latex/LatexProjectVisualEditor"),
    ink: import.meta.env.DEV
      ? {
          load: () => import("../latex/ink/InkSurface"),
          warm: () =>
            import("../latex/visualProcessing").then(({ warmVisualProcessing }) =>
              warmVisualProcessing(),
            ),
        }
      : undefined,
  });

export function inkAllowed(path: string) {
  if (!import.meta.env.DEV) return false;
  try {
    const allow: unknown = JSON.parse(sessionStorage.getItem("scient.ink.files") ?? "[]");
    return Array.isArray(allow) && allow.includes(path);
  } catch {
    return false;
  }
}
