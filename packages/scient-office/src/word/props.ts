import {
  isText,
  type Packed,
  WORD,
  type WordElement,
  type WordNode,
  type WordShell,
} from "./tree.ts";

/** Holders of settings that two people may change at once, each setting on its own. */
const HOLDERS = new Set(["pPr", "rPr", "tblPr", "tblPrEx", "trPr", "tcPr", "sectPr"]);
export const isHolder = (name: string) => HOLDERS.has(name);

/** The order Word's schema asks for (ECMA-376 Part 1, 17.3.1.26, 17.3.2.28, 17.4 and 17.6.17). */
const ORDER = new Map(
  Object.entries({
    pPr: "pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange",
    rPr: "ins del moveFrom moveTo rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange",
    tblPr:
      "tblStyle tblpPr tblOverlap bidiVisual tblStyleRowBandSize tblStyleColBandSize tblW jc tblCellSpacing tblInd tblBorders shd tblLayout tblCellMar tblLook tblCaption tblDescription tblPrChange",
    tcPr: "cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign hideMark headers cellIns cellDel cellMerge tcPrChange",
    sectPr:
      "headerReference footerReference footnotePr endnotePr type pgSz pgMar paperSrc pgBorders lnNumType pgNumType cols formProt vAlign noEndnote titlePg textDirection bidi rtlGutter docGrid printerSettings sectPrChange",
  }).map(([holder, names]) => [holder, new Map(names.split(" ").map((name, i) => [name, i]))]),
);

export type Setting = readonly [name: string, value: Packed];

const shellIn = (packed: Packed) =>
  typeof packed === "string" || "s" in packed ? null : (packed[0] as WordShell);

/** A holder's settings by name. Two of one name, such as two header links, get a number. */
export function settingsOf(children: ReadonlyArray<Packed>): Setting[] {
  const seen = new Map<string, number>();
  return children.map((packed) => {
    const shell = shellIn(packed);
    const kind = shell?.attributes.find((a) => a.localName === "type")?.value;
    let name = shell === null ? "text" : shell.localName;
    if (shell !== null && shell.namespaceUri !== WORD) name += `|${shell.namespaceUri}`;
    if (/^(?:header|footer)Reference$/u.test(name)) name += `:${kind ?? "default"}`;
    const times = seen.get(name) ?? 0;
    seen.set(name, times + 1);
    return [times === 0 ? name : `${name}#${times}`, packed] as const;
  });
}

const rank = (holder: string, name: string) =>
  name === "" || name === holder
    ? -1
    : (ORDER.get(holder)?.get(name.replace(/[:#|].*$/su, "")) ?? 1000);

/** Settings with some of them set anew, or taken away by an empty value. */
export function withSettings(
  holder: string,
  settings: ReadonlyArray<Setting>,
  changes: ReadonlyMap<string, Packed | "">,
): Setting[] {
  const rest = new Map(changes);
  const kept = settings.flatMap(([name, value]): Setting[] => {
    const now = rest.get(name);
    rest.delete(name);
    return now === undefined ? [[name, value]] : now === "" ? [] : [[name, now]];
  });
  const added = [...rest]
    .filter(([, value]) => value !== "")
    .toSorted(([a], [b]) => (a < b ? -1 : 1));
  for (const [name, value] of added) {
    const at = kept.findIndex(([other]) => rank(holder, other) > rank(holder, name));
    kept.splice(at < 0 ? kept.length : at, 0, [name, value as Packed]);
  }
  return kept;
}

/** What makes one list of settings another: the new value of each that differs, or "". */
export function settingChanges(
  before: ReadonlyArray<Setting>,
  after: ReadonlyArray<Setting>,
): Array<[string, Packed | ""]> {
  const had = new Map(before);
  const changes: Array<[string, Packed | ""]> = [];
  for (const [name, value] of after) {
    const was = had.get(name);
    if (was === undefined || (was !== value && JSON.stringify(was) !== JSON.stringify(value)))
      changes.push([name, value]);
    had.delete(name);
  }
  for (const name of had.keys()) changes.push([name, ""]);
  return changes;
}

export const childNamed = (node: WordElement, name: string) =>
  node.children.find((c) => !isText(c) && c.localName === name) as WordElement | undefined;
export const attributeOf = (node: WordNode | undefined, name: string) =>
  node === undefined || isText(node)
    ? undefined
    : node.attributes.find((a) => a.localName === name)?.value;
