import { describe, it } from "@effect/vitest";
import { BROWSER_PDF_EXPORT_MAX_BYTES } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { expect, vi } from "vite-plus/test";

import { createBrowserPdfRenderer } from "./BrowserPdfRenderer.ts";

const signals = {
  bodyTextLength: 120,
  imageCount: 2,
  brokenImageCount: 0,
  canvasCount: 0,
  videoCount: 0,
  iframeCount: 0,
  scrollWidth: 900,
  scrollHeight: 2_400,
} as const;

describe("BrowserPdfRenderer", () => {
  it.effect("fits only repeated screen-authored page sets to the paper viewport", () =>
    Effect.gen(function* () {
      const printedScales: number[] = [];
      const webContents = {
        isDestroyed: () => false,
        isLoading: () => false,
        getURL: () => "https://example.test/report.html",
        on: vi.fn(),
        off: vi.fn(),
        insertCSS: vi.fn(async () => "pagination-css"),
        removeInsertedCSS: vi.fn(async () => undefined),
        printToPDF: vi.fn(async (options: { readonly scale: number }) => {
          printedScales.push(options.scale);
          return Buffer.from("%PDF-1.7\nsynthetic");
        }),
      };
      const layouts = [
        { repeatedPageCanvases: true, hasAuthoredPageSize: false },
        { repeatedPageCanvases: true, hasAuthoredPageSize: true },
        { repeatedPageCanvases: false, hasAuthoredPageSize: false },
      ] as const;

      for (const documentLayout of layouts) {
        const render = createBrowserPdfRenderer({
          waitForReadiness: async () => ({
            sourceUrl: "https://example.test/report.html",
            title: "Report",
            sourceSignals: signals,
            warnings: [],
            documentLayout,
          }),
        });
        yield* render(webContents as never);
      }

      expect(printedScales).toEqual([0.75, 1, 1]);
    }),
  );

  it.effect("rejects oversized output before it crosses the desktop IPC boundary", () =>
    Effect.gen(function* () {
      const webContents = {
        isDestroyed: () => false,
        isLoading: () => false,
        getURL: () => "https://example.test/report.html",
        on: vi.fn(),
        off: vi.fn(),
        insertCSS: vi.fn(async () => "pagination-css"),
        removeInsertedCSS: vi.fn(async () => undefined),
        printToPDF: vi.fn(async () => ({ byteLength: BROWSER_PDF_EXPORT_MAX_BYTES + 1 })),
      };
      const render = createBrowserPdfRenderer({
        waitForReadiness: async () => ({
          sourceUrl: "https://example.test/report.html",
          title: "Report",
          sourceSignals: signals,
          warnings: [],
        }),
      });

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
      let printStarted = false;
      let finishPrint: (value: Buffer) => void = () => {
        throw new Error("print did not start");
      };
      const printPromise = new Promise<Buffer>((resolve) => {
        finishPrint = resolve;
      });
      const removeInsertedCSS = vi.fn(async () => undefined);
      const webContents = {
        isDestroyed: () => false,
        isLoading: () => false,
        getURL: () => "https://example.test/report.html",
        on: (event: string, listener: (...args: unknown[]) => void) => {
          const current = listeners.get(event) ?? new Set();
          current.add(listener);
          listeners.set(event, current);
        },
        off: (event: string, listener: (...args: unknown[]) => void) => {
          listeners.get(event)?.delete(listener);
        },
        insertCSS: async () => "pagination-css",
        removeInsertedCSS,
        printToPDF: () => {
          printStarted = true;
          return printPromise;
        },
      };
      const render = createBrowserPdfRenderer({
        waitForReadiness: async () => ({
          sourceUrl: "https://example.test/report.html",
          title: "Report",
          sourceSignals: signals,
          warnings: [],
        }),
      });

      const fiber = yield* Effect.forkChild(render(webContents as never), {
        startImmediately: true,
      });
      yield* Effect.promise(() => vi.waitFor(() => expect(printStarted).toBe(true)));
      for (const listener of listeners.get("did-start-navigation") ?? []) {
        listener({} as Electron.Event, "https://example.test/other.html", false, true);
      }
      finishPrint(Buffer.from("%PDF-1.7\nwrong-page"));

      const exit = yield* Fiber.await(fiber);
      expect(exit._tag).toBe("Failure");
      if (exit._tag === "Failure") {
        expect(String(exit.cause)).toContain("exportPdf.surfaceChanged");
      }
      expect(removeInsertedCSS).toHaveBeenCalledWith("pagination-css");
      expect([...listeners.values()].every((registered) => registered.size === 0)).toBe(true);
    }),
  );
});
