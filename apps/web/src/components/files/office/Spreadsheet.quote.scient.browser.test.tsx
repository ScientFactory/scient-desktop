import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerCitation, OfficeCellsCitation } from "@t3tools/contracts/fileCitations";
import JSZip from "jszip";
import type { RefObject } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { ChatComposerHandle } from "~/components/chat/ChatComposer";
import { ComposerHandleContext } from "~/composerHandleContext";
import { useRightPanelStore } from "~/rightPanelStore";
import { OfficeFileContext, openOfficeCitation } from "~/scient/office/officeQuote";
import { act, render } from "../../../../test/render";
import Spreadsheet from "./Spreadsheet";

import "~/index.css";

const cell = (ref: string, value: string | number) =>
  typeof value === "number"
    ? `<c r="${ref}"><v>${value}</v></c>`
    : `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;

/** Two sheets; the second, in Hebrew, holds a small table. */
async function workbook() {
  const archive = new JSZip();
  const names = ["Notes", "תוצאות"];
  archive.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`,
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships>${names.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`,
  );
  archive.file(
    "xl/worksheets/sheet1.xml",
    `<worksheet><sheetData><row r="1">${cell("A1", "first sheet")}</row></sheetData></worksheet>`,
  );
  archive.file(
    "xl/worksheets/sheet2.xml",
    `<worksheet><sheetData><row r="1">${cell("A1", "קבוצה")}${cell("B1", "ממוצע")}</row><row r="2">${cell("A2", "שינה מלאה")}${cell("B2", 82)}</row><row r="3">${cell("A3", "שינה חלקית")}${cell("B3", 64)}</row></sheetData></worksheet>`,
  );
  return archive.generateAsync({ type: "arraybuffer" });
}

it("asks in chat about cells selected in a Hebrew sheet and reopens the attachment with them selected", async () => {
  const citeText = vi.fn<(citation: ComposerCitation) => boolean>(() => true);
  const composerRef = { current: { citeText } as unknown as ChatComposerHandle };
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
  const attachment = {
    id: "sheet-attachment",
    name: "שינה.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    sizeBytes: 2048,
  };
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:640px;height:420px";
  await using screen = await render(
    <ComposerHandleContext value={composerRef as RefObject<ChatComposerHandle | null>}>
      <OfficeFileContext value={{ citeThread: thread, attachment }}>
        <Spreadsheet
          bytes={await workbook()}
          view={{ digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } }}
          onDetails={vi.fn()}
          onError={(error) => {
            throw error;
          }}
        />
      </OfficeFileContext>
    </ComposerHandleContext>,
    { container, router: false },
  );
  await screen.getByRole("tab", { name: "תוצאות" }).click();
  const grid = screen.getByRole("grid", { name: "תוצאות" });
  await expect.element(grid).toBeVisible();
  // The arrows move once the sheet's cells are read; a cell with a value offers Ask in chat, and
  // Shift and the arrows take a block.
  await vi.waitFor(async () => {
    grid.element().focus();
    await userEvent.keyboard("{ArrowUp}{ArrowUp}{ArrowDown}");
    expect(grid.element().getAttribute("aria-activedescendant")).toBe("office-cell-1-0");
  });
  await expect.element(page.getByRole("button", { name: "Ask in chat" })).toBeVisible();
  await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowDown}{/Shift}");
  await page.getByRole("button", { name: "Ask in chat", exact: true }).click();
  expect(citeText).toHaveBeenCalledOnce();
  const quote = citeText.mock.calls[0]![0] as OfficeCellsCitation;
  expect(quote).toEqual({
    kind: "office",
    version: 1,
    environmentId: thread.environmentId,
    threadId: thread.threadId,
    attachment,
    unit: "cells",
    sheet: "תוצאות",
    range: { top: 1, left: 0, bottom: 2, right: 1 },
    text: "שינה מלאה\t82\nשינה חלקית\t64",
  });
  await expect.element(page.getByRole("button", { name: "Ask in chat" })).not.toBeInTheDocument();

  // Back on the first sheet, the quote's chip brings its sheet back with its cells selected.
  await screen.getByRole("tab", { name: "Notes" }).click();
  await expect.element(screen.getByRole("grid", { name: "Notes" })).toBeVisible();
  await act(() =>
    openOfficeCitation(
      { ...quote, range: { top: 0, left: 1, bottom: 2, right: 1 } },
      "/project",
      (_surface, run) => run(),
    ),
  );
  expect(useRightPanelStore.getState().byThreadKey[scopedThreadKey(thread)]?.activeSurfaceId).toBe(
    "attachment:sheet-attachment",
  );
  const reopened = screen.getByRole("grid", { name: "תוצאות" });
  await expect.element(reopened).toHaveAttribute("aria-activedescendant", "office-cell-0-1");
});

it("offers a single cell to Ask in chat on a right-click", async () => {
  const citeText = vi.fn<(citation: ComposerCitation) => boolean>(() => true);
  const composerRef = { current: { citeText } as unknown as ChatComposerHandle };
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:640px;height:420px";
  await using screen = await render(
    <ComposerHandleContext value={composerRef as RefObject<ChatComposerHandle | null>}>
      <OfficeFileContext value={{ citeThread: thread, cwd: "/project", path: "data/sleep.xlsx" }}>
        <Spreadsheet
          bytes={await workbook()}
          view={{ digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } }}
          onDetails={vi.fn()}
          onError={(error) => {
            throw error;
          }}
        />
      </OfficeFileContext>
    </ComposerHandleContext>,
    { container, router: false },
  );
  await screen.getByRole("tab", { name: "תוצאות" }).click();
  const grid = screen.getByRole("grid", { name: "תוצאות" });
  await expect.element(grid).toBeVisible();
  const canvas = grid.element().querySelector("canvas")!;
  // Once the sheet has drawn its cells, a right-click on B3 selects it and offers it.
  await vi.waitFor(async () => {
    const box = canvas.getBoundingClientRect();
    const at = { clientX: box.left + 44 + 64 + 20, clientY: box.top + 20 + 2 * 20 + 10 };
    await act(() =>
      grid
        .element()
        .dispatchEvent(
          new MouseEvent("contextmenu", { ...at, button: 2, bubbles: true, cancelable: true }),
        ),
    );
    expect(grid.element().getAttribute("aria-activedescendant")).toBe("office-cell-2-1");
  });
  await page.getByRole("button", { name: "Ask in chat", exact: true }).click();
  expect(citeText.mock.calls[0]![0]).toMatchObject({
    cwd: "/project",
    path: "data/sleep.xlsx",
    unit: "cells",
    sheet: "תוצאות",
    range: { top: 2, left: 1, bottom: 2, right: 1 },
    text: "64",
  });
});
