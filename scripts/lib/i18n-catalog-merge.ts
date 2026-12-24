// Key-by-key three-way merge of the generated GT catalogs, dependency-free for the Git driver. "Ours"
// is Scient, "incoming" T3. A key T3 deleted, or Scient deleted while T3 changed it, is kept for
// `i18n:generate` to judge; one Scient deleted that T3 left alone stays deleted, as in Git.
// Rules: docs/internals/upstream-alignment-protocol.md ("Translation catalogs").

export type Catalog = Record<string, unknown>;

/** One concept whose wording Scient fixes in a locale. Stems match case-insensitively. */
export interface ScientTerm {
  readonly concept: string;
  /**
   * Stems of the concept in the English source, e.g. "snooz". Scient's wording wins a dispute only
   * for a key whose English text uses one: Polish "usypia" also says a computer goes to sleep.
   */
  readonly source: readonly string[];
  /** Stems of Scient's wording, e.g. "uśpi" for "Uśpij", "uśpienie", "uśpione". */
  readonly use: readonly string[];
  /** Stems of the wording Scient replaces, reported when incoming text brings them in. */
  readonly avoid: readonly string[];
  readonly note?: string;
}

/** Locale code (catalog file name without `.json`) → its terms. */
export type ScientTerms = Readonly<Record<string, readonly ScientTerm[]>>;

export interface Dispute {
  readonly key: string;
  readonly base: unknown;
  readonly ours: unknown;
  readonly incoming: unknown;
  readonly choice: "ours" | "incoming";
  /** The Scient term that made ours win. */
  readonly term?: string;
}

export interface TermWarning {
  readonly key: string;
  readonly value: unknown;
  readonly concept: string;
  readonly avoided: string;
}

export interface CatalogMerge {
  readonly catalog: Catalog;
  readonly disputes: readonly Dispute[];
  /** Keys one side deleted and the merge kept for the generator to judge. */
  readonly keptDeletions: { readonly ours: number; readonly incoming: number };
  /** Values the incoming side brought in that use wording Scient's terms replace. */
  readonly termWarnings: readonly TermWarning[];
}

const UNSET = Symbol("unset");
type Slot = unknown;

const slot = (catalog: Catalog, key: string): Slot =>
  Object.hasOwn(catalog, key) ? catalog[key] : UNSET;
const encode = (value: Slot) => (value === UNSET ? "" : JSON.stringify(value));

/** Every string in a message value, lower-cased: plain text, tree branches and JSX children. */
export function messageText(value: unknown): string {
  const parts: string[] = [];
  const visit = (node: unknown) => {
    if (typeof node === "string") parts.push(node);
    else if (Array.isArray(node)) node.forEach(visit);
    else if (node !== null && typeof node === "object") Object.values(node).forEach(visit);
  };
  visit(value);
  return parts.join("\n").toLocaleLowerCase();
}

const usesAny = (text: string, stems: readonly string[]) =>
  stems.find((stem) => text.includes(stem.toLocaleLowerCase()));

/**
 * The order `gt generate` writes (its `keepKeyOrder`): keys already saved keep their place, and
 * each new key follows the saved key that precedes it in `scanned`, so the next generation run
 * leaves the merged order alone.
 */
export function keepKeyOrder(saved: Catalog, data: Catalog, scanned: Catalog): Catalog {
  const added = new Map<string | undefined, string[]>();
  let previous: string | undefined;
  for (const key of new Set([...Object.keys(scanned), ...Object.keys(data)])) {
    if (!Object.hasOwn(data, key)) continue;
    if (Object.hasOwn(saved, key)) {
      previous = key;
      continue;
    }
    const after = added.get(previous);
    if (after) after.push(key);
    else added.set(previous, [key]);
  }
  const order = added.get(undefined) ?? [];
  for (const key of Object.keys(saved)) {
    if (!Object.hasOwn(data, key)) continue;
    order.push(key);
    for (const next of added.get(key) ?? []) order.push(next);
  }
  return Object.fromEntries(order.map((key) => [key, data[key]]));
}

export function mergeCatalogs(input: {
  readonly base: Catalog;
  readonly ours: Catalog;
  readonly incoming: Catalog;
  readonly terms?: readonly ScientTerm[];
  /**
   * The English source text of a key, when known. A term decides a dispute only for a key whose
   * source uses its concept; without a source no term applies. Term warnings need no source.
   */
  readonly source?: (key: string) => string | undefined;
}): CatalogMerge {
  const { base, ours, incoming, terms = [], source } = input;
  const merged: Catalog = {};
  const disputes: Dispute[] = [];
  const termWarnings: TermWarning[] = [];
  const keptDeletions = { ours: 0, incoming: 0 };

  const warnIfAvoided = (key: string, value: unknown) => {
    const text = messageText(value);
    for (const term of terms) {
      const avoided = usesAny(text, term.avoid);
      if (avoided) termWarnings.push({ key, value, concept: term.concept, avoided });
    }
  };
  const take = (key: string, value: Slot, fromIncoming: boolean) => {
    if (value === UNSET) return;
    merged[key] = value;
    if (fromIncoming) warnIfAvoided(key, value);
  };

  for (const key of new Set([...Object.keys(ours), ...Object.keys(incoming)])) {
    const b = slot(base, key);
    const o = slot(ours, key);
    const t = slot(incoming, key);
    const [bJson, oJson, tJson] = [encode(b), encode(o), encode(t)];
    if (oJson === tJson) {
      take(key, o, false);
    } else if (oJson === bJson) {
      if (t === UNSET) {
        keptDeletions.incoming += 1;
        take(key, o, false);
      } else take(key, t, true);
    } else if (tJson === bJson) {
      // Ours changed or deleted the key and the incoming side left it: ours stands, as in Git.
      take(key, o, false);
    } else if (o === UNSET) {
      // Ours deleted a key the incoming side changed: keep the change for the generator to judge.
      keptDeletions.ours += 1;
      take(key, t, true);
    } else if (t === UNSET) {
      keptDeletions.incoming += 1;
      take(key, o, false);
    } else {
      const oursText = messageText(o);
      const incomingText = messageText(t);
      const sourceText = source?.(key)?.toLocaleLowerCase();
      const term =
        sourceText === undefined
          ? undefined
          : terms.find(
              (candidate) =>
                usesAny(sourceText, candidate.source) &&
                usesAny(oursText, candidate.use) &&
                !usesAny(incomingText, candidate.use),
            );
      const choice = term ? "ours" : "incoming";
      disputes.push({
        key,
        base: b === UNSET ? undefined : b,
        ours: o,
        incoming: t,
        choice,
        ...(term ? { term: term.concept } : {}),
      });
      take(key, choice === "ours" ? o : t, choice === "incoming");
    }
  }

  return {
    catalog: keepKeyOrder(ours, merged, incoming),
    disputes,
    keptDeletions,
    termWarnings,
  };
}

/** Whether two catalogs hold the same entries in the same order. */
export const sameCatalog = (left: Catalog, right: Catalog) =>
  JSON.stringify(left) === JSON.stringify(right);

// Committed catalogs are `vp fmt` output (width 320, objects collapsed): a value stays on one line
// when it fits with the comma after it, unless it lists several multi-entry arrays or objects.
const PRINT_WIDTH = 320;

function isWide(codePoint: number) {
  return (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    (codePoint >= 0x231a && codePoint <= 0x231b) ||
    (codePoint >= 0x2329 && codePoint <= 0x232a) ||
    (codePoint >= 0x23e9 && codePoint <= 0x23ec) ||
    codePoint === 0x23f0 ||
    codePoint === 0x23f3 ||
    (codePoint >= 0x25fd && codePoint <= 0x25fe) ||
    (codePoint >= 0x2614 && codePoint <= 0x2615) ||
    (codePoint >= 0x2648 && codePoint <= 0x2653) ||
    codePoint === 0x267f ||
    codePoint === 0x2693 ||
    codePoint === 0x26a1 ||
    (codePoint >= 0x26aa && codePoint <= 0x26ab) ||
    (codePoint >= 0x26bd && codePoint <= 0x26be) ||
    (codePoint >= 0x26c4 && codePoint <= 0x26c5) ||
    codePoint === 0x26ce ||
    codePoint === 0x26d4 ||
    codePoint === 0x26ea ||
    (codePoint >= 0x26f2 && codePoint <= 0x26f3) ||
    codePoint === 0x26f5 ||
    codePoint === 0x26fa ||
    codePoint === 0x26fd ||
    codePoint === 0x2705 ||
    (codePoint >= 0x270a && codePoint <= 0x270b) ||
    codePoint === 0x2728 ||
    codePoint === 0x274c ||
    codePoint === 0x274e ||
    (codePoint >= 0x2753 && codePoint <= 0x2755) ||
    codePoint === 0x2757 ||
    (codePoint >= 0x2795 && codePoint <= 0x2797) ||
    codePoint === 0x27b0 ||
    codePoint === 0x27bf ||
    (codePoint >= 0x2b1b && codePoint <= 0x2b1c) ||
    codePoint === 0x2b50 ||
    codePoint === 0x2b55 ||
    (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
    (codePoint >= 0x3041 && codePoint <= 0x33ff) ||
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0xa000 && codePoint <= 0xa4cf) ||
    (codePoint >= 0xa960 && codePoint <= 0xa97f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x1f300 && codePoint <= 0x1f64f) ||
    (codePoint >= 0x1f900 && codePoint <= 0x1f9ff) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  );
}

// Controls, combining marks and format characters such as the bidi isolates take no column.
const ZERO_WIDTH = /^[\p{Cc}\p{Mn}\p{Me}\p{Cf}]$/u;

/** Display width as the formatter measures it: wide East Asian characters count two. */
export function textWidth(text: string) {
  let width = 0;
  for (const character of text) {
    if (ZERO_WIDTH.test(character)) continue;
    width += isWide(character.codePointAt(0) ?? 0) ? 2 : 1;
  }
  return width;
}

// Catalog values are parsed JSON; this separates objects from arrays and scalars when printing.
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The one-line form, or undefined when the value must break. */
function flat(value: unknown): string | undefined {
  if (isRecord(value)) {
    const entries: string[] = [];
    for (const [key, entry] of Object.entries(value)) {
      const text = flat(entry);
      if (text === undefined) return undefined;
      entries.push(`${JSON.stringify(key)}: ${text}`);
    }
    return entries.length === 0 ? "{}" : `{ ${entries.join(", ")} }`;
  }
  if (!Array.isArray(value)) return JSON.stringify(value);
  if (mustBreakArray(value)) return undefined;
  const items: string[] = [];
  for (const item of value) {
    const text = flat(item);
    if (text === undefined) return undefined;
    items.push(text);
  }
  return `[${items.join(", ")}]`;
}

function mustBreakArray(value: readonly unknown[]) {
  return (
    value.length > 1 &&
    value.every(
      (item, index) =>
        (Array.isArray(item) ? item.length > 1 : isRecord(item) && Object.keys(item).length > 1) &&
        (index === value.length - 1 || Array.isArray(item) === Array.isArray(value[index + 1])),
    )
  );
}

/** Prints `value` at `indent`; `prefix` is what precedes it on its line, `suffix` what follows. */
function print(value: unknown, indent: string, prefix: string, suffix: string): string {
  const oneLine = flat(value);
  if (oneLine !== undefined && textWidth(indent + prefix + oneLine + suffix) <= PRINT_WIDTH) {
    return `${indent}${prefix}${oneLine}${suffix}`;
  }
  const inner = `${indent}  `;
  if (isRecord(value)) {
    const keys = Object.keys(value);
    const lines = keys.map((key, index) =>
      print(value[key], inner, `${JSON.stringify(key)}: `, index < keys.length - 1 ? "," : ""),
    );
    return `${indent}${prefix}{\n${lines.join("\n")}\n${indent}}${suffix}`;
  }
  if (Array.isArray(value) && value.length > 0) {
    const lines = value.map((item, index) =>
      print(item, inner, "", index < value.length - 1 ? "," : ""),
    );
    return `${indent}${prefix}[\n${lines.join("\n")}\n${indent}]${suffix}`;
  }
  return `${indent}${prefix}${oneLine ?? JSON.stringify(value)}${suffix}`;
}

/** The catalog as `vp fmt` leaves it, with a final newline. */
export function formatCatalog(catalog: Catalog): string {
  return `${print(catalog, "", "", "")}\n`;
}
