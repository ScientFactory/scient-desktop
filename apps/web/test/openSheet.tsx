import { makeWorkbook, numberCell } from "@scientfactory/scient-sheets/testing";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { StrictMode } from "react";
import { expect, vi } from "vite-plus/test";

import Spreadsheet from "~/components/files/office/Spreadsheet";
import { randomUUID } from "~/lib/utils";
import { startWorkspaceFocusIn } from "~/lib/workspaceFocus";
import type { SheetAnalytics } from "~/scient/sheets/sheetAnalytics";
import { SheetDocument } from "~/scient/sheets/sheetDocument";
import { SheetEditContext } from "~/scient/sheets/sheetEditContext";
import { SheetEditor } from "~/scient/sheets/SheetEditor";
import { SheetToolbar } from "~/scient/sheets/SheetToolbar";
import { render } from "./render";

import "~/index.css";

/** Waits for the workbook's worker, which can take seconds to start on a busy computer. */
export const until = <T,>(check: () => T) => vi.waitFor(check, { timeout: 10_000 });

/** Shows a workbook open for editing, in a panel whose width can change. */
export async function openSheet(
  onError: (error: unknown) => void = (error) => {
    throw error;
  },
  analytics?: SheetAnalytics,
) {
  const rows = Array.from(
    { length: 60 },
    (_, i) =>
      `<row r="${i + 1}">${Array.from("ABCDEFGHIJKLMNOPQRST", (col, j) => numberCell(col + (i + 1), (i + 1) * 100 + j + 1)).join("")}</row>`,
  );
  const bytes = new Uint8Array(
    makeWorkbook({
      Measurements: `<sheetData>${rows.join("")}</sheetData>`,
      "Mia's mice": `<sheetData><row r="1">${numberCell("A1", 7)}${numberCell("B1", 8)}</row></sheetData>`,
    }),
  ).buffer;
  const panel = document.createElement("div");
  panel.style.cssText = "display:flex;width:720px;height:440px";
  panel.className = "bg-background text-foreground";
  panel.dataset.workspaceArea = "panel";
  panel.dataset.workspaceOrder = "4";
  document.body.append(panel);
  await using cleanup = new AsyncDisposableStack();
  cleanup.defer(() => panel.remove());
  cleanup.defer(startWorkspaceFocusIn(document));
  let sheet: SheetDocument | null = null;
  let unfollow: (() => void) | undefined;
  const file = {
    environmentId: EnvironmentId.make("local"),
    cwd: "/project",
    relativePath: `resize-${randomUUID()}.xlsx`,
  };
  cleanup.use(
    await render(
      // As in the app: development builds mount everything twice.
      <StrictMode>
        <SheetEditContext
          value={{
            file,
            open: (original) =>
              new SheetDocument(original, file, "ask", vi.fn(), randomUUID, analytics),
            Editor: SheetEditor,
            Toolbar: SheetToolbar,
            reload: vi.fn(),
            onDocument: (opened) => {
              unfollow?.();
              unfollow = opened ? analytics?.follow(opened, opened.original, 1) : undefined;
              sheet = opened;
            },
          }}
        >
          <Spreadsheet
            bytes={bytes}
            original={bytes}
            view={{ digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } }}
            onDetails={vi.fn()}
            onError={onError}
          />
        </SheetEditContext>
      </StrictMode>,
      { container: panel },
    ),
  );
  const grid = await until(() => {
    const handle = sheet?.snapshot().grid;
    if (!handle?.rect({ top: 0, left: 0, bottom: 0, right: 0 }))
      throw new Error("Waiting for cells");
    return handle;
  });
  const root = grid.root;
  const canvas = root.querySelector("canvas")!;
  const resize = async (width: number) => {
    panel.style.width = `${width}px`;
    await until(() => expect(canvas.clientWidth).toBe(root.clientWidth));
  };
  const dispose = cleanup.move();
  /** The grid on show now, which is another one for each sheet. */
  const shown = () => sheet!.snapshot().grid!;
  const snapshot = () => sheet!.snapshot();
  return {
    root,
    grid,
    shown,
    snapshot,
    panel,
    resize,
    [Symbol.asyncDispose]: () => dispose.disposeAsync(),
  };
}
