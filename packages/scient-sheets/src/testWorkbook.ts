import { strToU8, zipSync } from "fflate";

/** Makes a small workbook file from its sheets' XML. For tests only. */
export function makeWorkbook(
  sheets: Readonly<Record<string, string>>,
  extra: {
    readonly names?: string;
    readonly strings?: string;
    readonly properties?: string;
    readonly parts?: Readonly<Record<string, string>>;
    /** The number each sheet keeps when its tab moves or gets another name. Counted from 1 when left out. */
    readonly ids?: readonly number[];
  } = {},
): Uint8Array {
  const names = Object.keys(sheets);
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const office = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const packaged = "http://schemas.openxmlformats.org/package/2006";
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const strings = extra.strings !== undefined;
  const parts: Record<string, string> = {
    "[Content_Types].xml": `${head}<Types xmlns="${packaged}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/>${names.map((_, index) => `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="${type}.worksheet+xml"/>`).join("")}<Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/>${strings ? `<Override PartName="/xl/sharedStrings.xml" ContentType="${type}.sharedStrings+xml"/>` : ""}</Types>`,
    "_rels/.rels": `${head}<Relationships xmlns="${packaged}/relationships"><Relationship Id="rId1" Type="${office}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    "xl/workbook.xml": `${head}<workbook xmlns="${main}" xmlns:r="${office}">${extra.properties ?? ""}<sheets>${names.map((name, index) => `<sheet name="${name}" sheetId="${extra.ids?.[index] ?? index + 1}" r:id="rId${index + 1}"/>`).join("")}</sheets>${extra.names ?? ""}</workbook>`,
    "xl/_rels/workbook.xml.rels": `${head}<Relationships xmlns="${packaged}/relationships">${names.map((_, index) => `<Relationship Id="rId${index + 1}" Type="${office}/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`).join("")}<Relationship Id="rId90" Type="${office}/styles" Target="styles.xml"/>${strings ? `<Relationship Id="rId91" Type="${office}/sharedStrings" Target="sharedStrings.xml"/>` : ""}</Relationships>`,
    // Styles: 0 General, 1 text, 2 dd/mm/yyyy, 3 0.00 in bold, 4 percent, 5 mm/dd/yyyy, 6 unlocked.
    "xl/styles.xml": `${head}<styleSheet xmlns="${main}"><numFmts count="2"><numFmt numFmtId="164" formatCode="dd/mm/yyyy"/><numFmt numFmtId="165" formatCode="mm/dd/yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="7"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${[
      [49, 0],
      [164, 0],
      [2, 1],
      [9, 0],
      [165, 0],
    ]
      .map(
        ([format, font]) =>
          `<xf numFmtId="${format}" fontId="${font}" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`,
      )
      .join(
        "",
      )}<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyProtection="1"><protection locked="0"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    ...(strings
      ? { "xl/sharedStrings.xml": `${head}<sst xmlns="${main}">${extra.strings}</sst>` }
      : {}),
  };
  Object.assign(parts, extra.parts);
  for (const [index, name] of names.entries())
    parts[`xl/worksheets/sheet${index + 1}.xml`] =
      `${head}<worksheet xmlns="${main}" xmlns:r="${office}">${sheets[name]}</worksheet>`;
  return zipSync(
    Object.fromEntries(Object.entries(parts).map(([name, source]) => [name, strToU8(source)])),
    // The same workbook is the same file, whenever it is made.
    { mtime: "2026-01-02T03:04:06" },
  );
}

export function textCell(at: string, value: string, style = 0): string {
  return `<c r="${at}" s="${style}" t="inlineStr"><is><t>${value}</t></is></c>`;
}

export function numberCell(at: string, value: number, style = 0): string {
  return `<c r="${at}" s="${style}"><v>${value}</v></c>`;
}
