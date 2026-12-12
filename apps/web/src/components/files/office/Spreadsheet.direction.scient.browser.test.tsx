// Sheet tabs in a right-to-left interface: the first sheet sits on the right, so ArrowLeft moves
// to the next sheet, its neighbour on the left, as ArrowRight does left to right.
import JSZip from "jszip";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import { render } from "../../../../test/render";
import Spreadsheet from "./Spreadsheet";

import "~/index.css";

async function workbook(names: readonly string[]) {
  const archive = new JSZip();
  archive.file(
    "xl/workbook.xml",
    `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names.map((name, index) => `<sheet name="${name}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets></workbook>`,
  );
  archive.file(
    "xl/_rels/workbook.xml.rels",
    `<Relationships>${names.map((_, index) => `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}</Relationships>`,
  );
  names.forEach((_, index) =>
    archive.file(
      `xl/worksheets/sheet${index + 1}.xml`,
      `<worksheet><sheetData><row r="1"><c r="A1"><v>${index}</v></c></row></sheetData></worksheet>`,
    ),
  );
  return archive.generateAsync({ type: "arraybuffer" });
}

it.each([
  ["ltr", "ArrowRight"],
  ["rtl", "ArrowLeft"],
] as const)("moves to the next sheet tab in a %s interface with %s", async (direction, key) => {
  const container = document.createElement("div");
  container.dir = direction;
  container.style.cssText = "display:flex;width:400px;height:300px";
  document.body.append(container);
  using _container = { [Symbol.dispose]: () => container.remove() };
  await using screen = await render(
    <Spreadsheet
      bytes={await workbook(["One", "Two", "Three"])}
      view={{ digitWidth: 7, themeFonts: { major: "Calibri Light", minor: "Calibri" } }}
      onDetails={vi.fn()}
      onError={vi.fn()}
    />,
    { container },
  );
  const first = screen.getByRole("tab", { name: "One" });
  await expect.element(first).toBeVisible();
  first.element().focus();
  await userEvent.keyboard(`{${key}}`);
  expect(document.activeElement?.textContent).toBe("Two");
});
