import "../../index.css";

import {
  EnvironmentId,
  ThreadId,
  type ComposerCitation,
  type DataTableColumn,
  type DataTablePage,
  type DataTableQuery,
  type OfficeRowsCitation,
} from "@t3tools/contracts";
import { useState, type ReactNode, type RefObject } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import type { ChatComposerHandle } from "~/components/chat/ChatComposer";
import { ComposerHandleContext } from "~/composerHandleContext";
import { render } from "../../../test/render";
import { CellQuoteActions, type CellQuotable } from "../office/cellQuote";
import { OfficeFileContext } from "../office/officeQuote";
import { DataGrid, type DataGridReveal } from "./DataGrid";

const COLUMNS: ReadonlyArray<DataTableColumn> = [
  { name: "קבוצה", type: "text", label: "VARCHAR" },
  { name: "ממוצע", type: "integer", label: "BIGINT" },
  { name: "n", type: "integer", label: "BIGINT" },
];
const ROWS = [
  ["שינה מלאה", "82", "40"],
  ["שינה חלקית", "64", "38"],
  ["ללא שינה", "51", "42"],
  ["תנומה", "70", "35"],
];

async function loadPage(query: DataTableQuery): Promise<DataTablePage> {
  const sorted = query.sort
    ? ROWS.toSorted(
        (left, right) =>
          (Number(left[query.sort!.column]) - Number(right[query.sort!.column])) *
          (query.sort!.descending ? -1 : 1),
      )
    : ROWS;
  const rows = sorted.slice(query.offset, query.offset + query.limit);
  return {
    columns: COLUMNS,
    columnCount: COLUMNS.length,
    rowCount: ROWS.length,
    matchCount: ROWS.length,
    truncated: false,
    offset: query.offset,
    rows: rows.map((cells, index) => ({ label: String(query.offset + index + 1), cells })),
  };
}

const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };

/** As the data file table composes them: the grid offers its cells, the bar quotes them. */
function QuotableTable(props: {
  readonly reveal?: DataGridReveal | null;
  readonly onRevealed?: () => void;
}) {
  const [quotable, setQuotable] = useState<CellQuotable | null>(null);
  return (
    <OfficeFileContext value={{ citeThread: thread, cwd: "/project", path: "data/sleep.csv" }}>
      <CellQuoteActions quotable={quotable} onDismiss={() => setQuotable(null)} />
      <DataGrid
        label="sleep.csv"
        revision="1"
        loadPage={loadPage}
        onQuotable={setQuotable}
        reveal={props.reveal ?? null}
        onRevealed={props.onRevealed}
      />
    </OfficeFileContext>
  );
}

function renderTable(composer: Pick<ChatComposerHandle, "citeText">, table: ReactNode) {
  const host = document.createElement("div");
  host.style.cssText = "width: 520px; height: 360px; display: flex; flex-direction: column;";
  const composerRef = { current: composer as ChatComposerHandle };
  return render(
    <ComposerHandleContext value={composerRef as RefObject<ChatComposerHandle | null>}>
      {table}
    </ComposerHandleContext>,
    { container: host, router: false },
  );
}

it("asks in chat about rows of a sorted table with their column names, and selects them again", async () => {
  const citeText = vi.fn<(citation: ComposerCitation) => boolean>(() => true);
  {
    await using screen = await renderTable({ citeText }, <QuotableTable />);
    await expect.element(screen.getByText("שינה מלאה")).toBeVisible();
    await screen.getByRole("columnheader", { name: /ממוצע/ }).getByRole("button").click();
    await screen.getByRole("columnheader", { name: /ממוצע/ }).getByRole("button").click();
    await expect
      .element(screen.getByRole("columnheader", { name: /ממוצע/ }))
      .toHaveAttribute("aria-sort", "descending");
    // The first row, sorted, is "שינה מלאה"; Shift and the arrows take two rows of two columns.
    await screen.getByText("שינה מלאה").click();
    await expect.element(page.getByRole("button", { name: "Ask in chat" })).not.toBeInTheDocument();
    await userEvent.keyboard("{Shift>}{ArrowDown}{ArrowRight}{/Shift}");
    await page.getByRole("button", { name: "Ask in chat", exact: true }).click();
  }
  expect(citeText).toHaveBeenCalledOnce();
  const quote = citeText.mock.calls[0]![0] as OfficeRowsCitation;
  expect(quote).toEqual({
    kind: "office",
    version: 1,
    environmentId: thread.environmentId,
    threadId: thread.threadId,
    cwd: "/project",
    path: "data/sleep.csv",
    unit: "rows",
    rows: { first: 1, last: 2 },
    columns: { first: { index: 0, name: "קבוצה" }, last: { index: 1, name: "ממוצע" } },
    view: { sort: { column: { index: 1, name: "ממוצע" }, descending: true } },
    text: "קבוצה\tממוצע\nשינה מלאה\t82\nתנומה\t70",
  });

  // Opened again, the table takes the quote's order and selects the same rows.
  const onRevealed = vi.fn();
  const { rows, columns, view } = quote;
  await using screen = await renderTable(
    { citeText },
    <QuotableTable reveal={{ rows, columns, ...(view ? { view } : {}) }} onRevealed={onRevealed} />,
  );
  await expect
    .element(screen.getByRole("columnheader", { name: /ממוצע/ }))
    .toHaveAttribute("aria-sort", "descending");
  await vi.waitFor(() => {
    const selected = [
      ...screen.container.querySelectorAll('[role="gridcell"][aria-selected="true"]'),
    ].map((cell) => cell.textContent);
    expect(selected).toEqual(["שינה מלאה", "82", "תנומה", "70"]);
  });
  expect(onRevealed).toHaveBeenCalled();
});

it("offers a single cell on a right-click", async () => {
  const citeText = vi.fn<(citation: ComposerCitation) => boolean>(() => true);
  await using screen = await renderTable({ citeText }, <QuotableTable />);
  const cell = screen.getByText("64");
  await expect.element(cell).toBeVisible();
  cell
    .element()
    .dispatchEvent(new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true }));
  await page.getByRole("button", { name: "Ask in chat", exact: true }).click();
  expect(citeText.mock.calls[0]![0]).toMatchObject({
    unit: "rows",
    rows: { first: 2, last: 2 },
    columns: { first: { index: 1, name: "ממוצע" }, last: { index: 1, name: "ממוצע" } },
    text: "ממוצע\n64",
  });
  expect(citeText.mock.calls[0]![0]).not.toHaveProperty("view");
});
