import { describe, it } from "@effect/vitest";
import { BROWSER_PDF_EXPORT_MAX_BYTES } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect, vi } from "vite-plus/test";

import { createBrowserPdfRenderer } from "./BrowserPdfRenderer.ts";

const page = {
  sourceUrl: "https://example.test/report.html",
  title: "Report",
  warnings: [],
  sourceSignals: {
    bodyTextLength: 120,
    imageCount: 2,
    brokenImageCount: 0,
    canvasCount: 0,
    videoCount: 0,
    iframeCount: 0,
    scrollWidth: 900,
    scrollHeight: 2_400,
  },
} as const;

function preview() {
  return {
    isDestroyed: () => false,
    isLoading: () => false,
    getURL: () => page.sourceUrl,
    on: () => {},
    off: () => {},
    insertCSS: async () => "pagination-css",
    removeInsertedCSS: vi.fn(async () => undefined),
  };
}

describe("BrowserPdfRenderer", () => {
  it.effect("fits only repeated screen-authored page sets to the paper viewport", () =>
    Effect.gen(function* () {
      const printedScales: number[] = [];
      const webContents = {
        ...preview(),
        printToPDF: async (options: { readonly scale: number }) => {
          printedScales.push(options.scale);
          return Buffer.from("%PDF-1.7\nsynthetic");
        },
      };
      const layouts = [
        { repeatedPageCanvases: true, hasAuthoredPageSize: false },
        { repeatedPageCanvases: true, hasAuthoredPageSize: true },
        { repeatedPageCanvases: false, hasAuthoredPageSize: false },
      ] as const;

      for (const documentLayout of layouts) {
        const render = createBrowserPdfRenderer({
          waitForReadiness: async () => ({ ...page, documentLayout }),
        });
        yield* render(webContents as never);
      }

      expect(printedScales).toEqual([0.75, 1, 1]);
    }),
  );

  it.effect("rejects oversized output before it crosses the desktop IPC boundary", () =>
    Effect.gen(function* () {
      const webContents = {
        ...preview(),
        printToPDF: async () => ({ byteLength: BROWSER_PDF_EXPORT_MAX_BYTES + 1 }),
      };
      const render = createBrowserPdfRenderer({ waitForReadiness: async () => page });

      const exit = yield* Effect.exit(render(webContents as never));

      expect(exit._tag).toBe("Failure");
      if (exit._tag === "Failure") {
        expect(String(exit.cause)).toContain("exportPdf.tooLarge");
      }
      expect(webContents.removeInsertedCSS).toHaveBeenCalledWith("pagination-css");
    }),
  );

  it.effect("discards output if the main frame navigates during Chromium printing", () =>
    Effect.gen(function* () {
      const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
      const printStarted = Promise.withResolvers<void>();
      const print = Promise.withResolvers<Buffer>();
      const webContents = {
        ...preview(),
        on: (event: string, listener: (...args: unknown[]) => void) => {
          const current = listeners.get(event) ?? new Set();
          current.add(listener);
          listeners.set(event, current);
        },
        off: (event: string, listener: (...args: unknown[]) => void) => {
          listeners.get(event)?.delete(listener);
        },
        printToPDF: () => {
          printStarted.resolve();
          return print.promise;
        },
      };
      const render = createBrowserPdfRenderer({ waitForReadiness: async () => page });

      const fiber = yield* Effect.forkChild(render(webContents as never), {
        startImmediately: true,
      });
      yield* Effect.promise(() => printStarted.promise);
      for (const listener of listeners.get("did-start-navigation") ?? []) {
        listener({} as Electron.Event, "https://example.test/other.html", false, true);
      }
      print.resolve(Buffer.from("%PDF-1.7\nwrong-page"));

      const exit = yield* Fiber.await(fiber);
      expect(exit._tag).toBe("Failure");
      if (exit._tag === "Failure") {
        expect(String(exit.cause)).toContain("exportPdf.surfaceChanged");
      }
      expect(webContents.removeInsertedCSS).toHaveBeenCalledWith("pagination-css");
      expect([...listeners.values()].every((registered) => registered.size === 0)).toBe(true);
    }),
  );
});
