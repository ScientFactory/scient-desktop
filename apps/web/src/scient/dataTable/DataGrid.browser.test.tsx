import "../../index.css";

import type { DataTableColumn, DataTablePage, DataTableQuery } from "@t3tools/contracts/scientData";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { DataGrid } from "./DataGrid";

const ROWS = 1_000_000;
const COLUMNS: ReadonlyArray<DataTableColumn> = [
  { name: "id", type: "integer", label: "int64" },
  { name: "value", type: "number", label: "float64" },
  { name: "label", type: "text", label: "object" },
  { name: "when", type: "datetime", label: "datetime64[ns]" },
];

function syntheticTable(requests: Array<DataTableQuery>) {
  return async (query: DataTableQuery): Promise<DataTablePage> => {
    requests.push(query);
    const matches = query.search === "" ? ROWS : ROWS / 10;
    const end = Math.min(matches, query.offset + query.limit);
    const rows = [];
    for (let position = query.offset; position < end; position++) {
      const row = query.sort?.descending ? matches - 1 - position : position;
      const id = query.search === "" ? row : row * 10;
      rows.push({
        label: String(id + 1),
        cells: [
          String(id),
          (id / 7).toFixed(4),
          id % 3 === 0 ? null : `sample ${id}`,
          "2024-01-01",
        ],
      });
    }
    return {
      columns: COLUMNS,
      columnCount: COLUMNS.length,
      rowCount: ROWS,
      matchCount: matches,
      truncated: false,
      offset: query.offset,
      rows,
    };
  };
}

describe("DataGrid", () => {
  it("applies and clears a numeric filter in the grid's page query", async () => {
    const host = document.createElement("div");
    host.style.cssText = "width: 420px; height: 420px; display: flex; flex-direction: column;";
    const requests: Array<DataTableQuery> = [];
    await using screen = await render(
      <DataGrid
        label="measurements.csv"
        revision="1"
        enableMinimumFilter
        loadPage={syntheticTable(requests)}
      />,
      { container: host, router: false },
    );
    await screen.getByRole("button", { name: "Grid actions" }).click();
    await page.getByRole("menuitem", { name: "Filter rows…" }).click();
    const picker = page.getByRole("combobox", { name: "Numeric column" });
    await expect.element(picker).toHaveTextContent("id");
    await picker.click();
    await page.getByRole("option", { name: "value", exact: true }).click();
    await expect.element(picker).toHaveTextContent("value");
    await page.getByRole("spinbutton", { name: "Keep values at or above" }).fill("0.5");
    await page.getByRole("button", { name: "Apply filter" }).click();
    await vi.waitFor(() => expect(requests.at(-1)?.minimum).toEqual({ column: 1, value: 0.5 }));
    await expect.element(screen.getByText("Filter applied · value ≥ 0.5")).toBeVisible();
    await screen.getByRole("button", { name: "Grid actions" }).click();
    await page.getByRole("menuitem", { name: "Filter rows…" }).click();
    await page.getByRole("button", { name: "Clear filter" }).click();
    await vi.waitFor(() => expect(requests.at(-1)?.minimum).toBeUndefined());
  });
});
