import type { OfficeApp, OfficeContent } from "@scientfactory/analytics/office";
import { strFromU8, unzipSync } from "fflate";

/** What a file is like. Closed names and counts only: nothing it says, and no name in it. */
export interface OfficeFacts {
  readonly sizeBytes: number;
  /** Slides, sheets, or pages as the program that saved the file counted them. */
  readonly itemCount?: number;
  /** Absent when nobody could look. */
  readonly contains?: OfficeContent[];
  /** Some parts were too large to look at, so more can be there. */
  readonly containsPartial?: boolean;
}

/** Parts that are there only when the file has such a thing. */
const PARTS: ReadonlyArray<readonly [RegExp, OfficeContent]> = [
  [/\/charts\/chart[^/]*\.xml$/u, "charts"],
  [/\/diagrams\//u, "diagrams"],
  [/\/embeddings\//u, "embedded-files"],
  [/\/media\/[^/]+\.(?:mp4|m4v|mov|avi|wmv|mp3|m4a|wav)$/iu, "media"],
  [/\/media\//u, "images"],
  [/vbaProject\.bin$/u, "macros"],
  [/^_xmlsignatures\//u, "protected"],
  [/^(?:word|ppt|xl)\/(?:comments|threadedComments)/u, "comments"],
  [/^word\/(?:header|footer)\d*\.xml$/u, "headers-footers"],
  [/^ppt\/notesSlides\//u, "notes"],
  [/^xl\/pivotTables\//u, "pivot-tables"],
  [/^xl\/tables\//u, "tables"],
  [/^xl\/externalLinks\//u, "external-links"],
  [/^xl\/connections\.xml$/u, "data-connections"],
];
/** Marks in the XML that say the same of what has no part of its own. */
const MARKS: Readonly<Record<OfficeApp, ReadonlyArray<readonly [RegExp, OfficeContent]>>> = {
  word: [
    [/<w:(?:ins|del|moveFrom|moveTo) /u, "tracked-changes"],
    [/<w:tbl>/u, "tables"],
    [/<w:(?:bidi|rtl)\/>/u, "right-to-left"],
    [/<w:(?:foot|end)noteReference /u, "notes"],
    [/<w:sdt>/u, "content-controls"],
    [/<w:(?:fldSimple|instrText)[ >]/u, "fields"],
    [
      /<w:(?:instrText(?: [^>]*)?>|fldSimple [^>]*w:instr=")\s*ADDIN (?:ZOTERO|EN\.CITE|CSL_CITATION|Mendeley)|<w:citation\/>/u,
      "citations",
    ],
    [/<m:oMath[ >]/u, "equations"],
    [/<w:documentProtection /u, "protected"],
  ],
  powerpoint: [
    [/<a:tbl>/u, "tables"],
    [/ rtl="(?:1|true)"/u, "right-to-left"],
    [/<p:timing[ >]/u, "animations"],
    [/<p:grpSp>/u, "groups"],
    [/<m:oMath[ >]/u, "equations"],
    [/:sectionLst[ >]/u, "sections"],
    [/<p:modifyVerifier /u, "protected"],
  ],
  excel: [
    [/<conditionalFormatting[ >]/u, "conditional-formats"],
    [/<dataValidation /u, "data-rules"],
    [/<mergeCell /u, "merged-cells"],
    [/<f [^>]*t="array"/u, "array-formulas"],
    [/ rightToLeft="(?:1|true)"/u, "right-to-left"],
    [/<sheetProtection |<workbookProtection /u, "protected"],
    [/<definedName /u, "defined-names"],
    [/ state="(?:hidden|veryHidden)"/u, "hidden-sheets"],
  ],
};
const READ: Readonly<Record<OfficeApp, RegExp>> = {
  word: /^word\/(?:document|settings)\.xml$/u,
  powerpoint: /^ppt\/(?:presentation\.xml|slides\/slide\d+\.xml)$/u,
  excel: /^xl\/(?:workbook\.xml|worksheets\/sheet\d+\.xml)$/u,
};
const ITEMS = {
  powerpoint: /^ppt\/slides\/slide\d+\.xml$/u,
  excel: /^xl\/worksheets\/sheet\d+\.xml$/u,
};
const PROPERTIES = "docProps/app.xml";
const MOST_PART_BYTES = 8 * 1024 * 1024;
const MOST_READ_BYTES = 24 * 1024 * 1024;

export function officeFactsOf(app: OfficeApp, bytes: Uint8Array): OfficeFacts {
  const found = new Set<OfficeContent>();
  let items = 0;
  let read = 0;
  let isPartial = false as boolean;
  let parts: ReturnType<typeof unzipSync>;
  try {
    parts = unzipSync(bytes, {
      filter: ({ name, originalSize }) => {
        for (const [part, content] of PARTS)
          if (part.test(name)) {
            found.add(content);
            break;
          }
        if (app !== "word" && ITEMS[app].test(name)) items += 1;
        if (!READ[app].test(name) && !(app === "word" && name === PROPERTIES)) return false;
        const fits = originalSize <= MOST_PART_BYTES && read + originalSize <= MOST_READ_BYTES;
        if (fits) read += originalSize;
        else isPartial = true;
        return fits;
      },
    });
  } catch {
    return { sizeBytes: bytes.byteLength };
  }
  for (const [name, part] of Object.entries(parts)) {
    const xml = strFromU8(part);
    if (name === PROPERTIES) items = Number(/<Pages>(\d{1,6})<\/Pages>/u.exec(xml)?.[1] ?? 0);
    else for (const [mark, content] of MARKS[app]) if (mark.test(xml)) found.add(content);
  }
  return {
    sizeBytes: bytes.byteLength,
    ...(items > 0 && { itemCount: items }),
    contains: [...found],
    ...(isPartial && { containsPartial: true }),
  };
}
