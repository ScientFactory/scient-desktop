#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- a one-shot catalog tool; synchronous Node APIs keep it small.
// Fills a language's GT catalogs in batches that a translator (person or agent) works through.
//
//   vp run i18n:translate export <locale> <dir> [--batch-size 300] [--skip-kept-by <locale>]
//   vp run i18n:translate check <locale> <dir>/<app>-NNN.json
//   vp run i18n:translate apply <locale> <dir>
//   vp run i18n:translate isolate <locale>
//
// `export` writes `<app>-NNN.json` batches of every key whose <locale> value is still the English
// text. `--skip-kept-by de` leaves out keys German also keeps in English (names, commands, code).
// Each batch is `{ app, locale, entries: { key: english } }`: a message as an ICU string, printed
// from its catalog tree, and a JSX entry as its tree. The translator writes `<app>-NNN.out.json`
// as `{ key: translation }` in the same form, keeping every key, placeholder and JSX element.
// `check` reports what `apply` would reject in one batch, so a translator can fix it first.
// `apply` checks each translation against its English and writes the good ones into the
// catalogs as trees. GT's checker compares messages: variables, select branches, tags and plural
// count markers must match the English, and plurals must cover every plural form the language
// has. Rejected entries go to `rejected.json` with the reason; they stay English, so the next
// `export` offers them again.
// For a right-to-left language, `apply` isolates the plain variables of each message
// (`lib/i18n-isolate.ts`); `isolate` does it once over the language's existing catalogs.
// Docs: docs/internals/14_i18n.md ("Filling a language").
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import {
  checkTranslation,
  getPluralCategories,
  icuToMessage,
  messageTreeToIcu,
} from "@generaltranslation/icu/convert";
import { isMessageTree, type MessageNode, type MessageTree } from "@generaltranslation/icu";

import { localeDirection } from "@t3tools/shared/localeDirection";
import { isolateMessageVariables } from "./lib/i18n-isolate.ts";

type Catalog = Record<string, unknown>;
interface Batch {
  readonly app: string;
  readonly locale: string;
  readonly entries: Record<string, unknown>;
}

const root = NodePath.resolve(import.meta.dirname, "..");
const APPS = ["apps/web", "apps/mobile", "apps/desktop"];

const catalogPath = (app: string, locale: string) =>
  NodePath.join(root, app, "src/i18n/translations", `${locale}.json`);
const readJson = (file: string) => JSON.parse(NodeFS.readFileSync(file, "utf8"));
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

function usage(): never {
  console.error(
    "usage: i18n-translate export <locale> <dir> [--batch-size N] [--skip-kept-by <locale>]\n" +
      "       i18n-translate check <locale> <dir>/<app>-NNN.json\n" +
      "       i18n-translate apply <locale> <dir>\n" +
      "       i18n-translate isolate <locale>",
  );
  process.exit(2);
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index === -1) return undefined;
  const value = args[index + 1];
  if (value === undefined) usage();
  args.splice(index, 2);
  return value;
}

/** A `<T>` entry holds element and variable objects, which a message tree cannot. */
const isJsx = (entry: unknown) => !isMessageTree(entry);

/** What a batch offers the translator: an ICU string for a message, the tree for a JSX entry. */
const exported = (english: unknown) =>
  isJsx(english) ? english : messageTreeToIcu(english as MessageTree);

const PLURAL_KINDS = new Set(["plural", "selectordinal"]);
const isPlural = (kind: unknown) => typeof kind === "string" && PLURAL_KINDS.has(kind);
const pluralType = (kind: string) => (kind === "selectordinal" ? "ordinal" : "cardinal");
type Parts = readonly [name: string, kind?: string, children?: unknown, offset?: number];
type Branches = Record<string, MessageTree>;
const asNode = (parts: readonly unknown[]) => parts as unknown as MessageNode;
const nodes = (tree: MessageTree): readonly MessageNode[] =>
  typeof tree === "string" ? [tree] : tree;

/**
 * Rebuilds a tree bottom-up. `visit` gets each node with its branches rebuilt and the plural its
 * count marker `#` stands for, and returns the nodes that replace it.
 */
function rebuild(
  tree: MessageTree,
  visit: (node: MessageNode, plural: string | undefined) => readonly MessageNode[],
  plural?: string,
): MessageTree {
  if (typeof tree === "string") return tree;
  return tree.flatMap((node) => {
    if (!Array.isArray(node)) return visit(node, plural);
    const [name, kind, children, offset] = node as Parts;
    if (kind === "tag") {
      return visit(asNode([name, kind, rebuild(children as MessageTree, visit, plural)]), plural);
    }
    if (kind !== "select" && !isPlural(kind)) return visit(node, plural);
    const inner = kind === "select" ? plural : offset ? undefined : name;
    const branches = Object.fromEntries(
      Object.entries(children as Branches).map(([key, branch]) => [
        key,
        rebuild(branch, visit, inner),
      ]),
    );
    const rebuilt = offset === undefined ? [name, kind, branches] : [name, kind, branches, offset];
    return visit(asNode(rebuilt), plural);
  }) as MessageTree;
}

/**
 * GT's checker tells `#` from `{count}`. It lets a form for one number omit a `#`, but does not
 * see a `#` inside a nested select, so a message is checked once with each spelling.
 */
const markerAsVariable = (tree: MessageTree) =>
  rebuild(tree, (node, plural) => (node === 0 && plural !== undefined ? [[plural]] : [node]));

/** `{count}` directly in its own plural, as `#`. */
function countAsMarker(tree: MessageTree, plural?: string): MessageTree {
  if (typeof tree === "string") return tree;
  return tree.map((node) => {
    if (!Array.isArray(node)) return node;
    const [name, kind, children, offset] = node as Parts;
    if (kind === undefined) return name === plural ? 0 : node;
    if (kind === "tag") return [name, kind, countAsMarker(children as MessageTree, plural)];
    if (kind !== "select" && !isPlural(kind)) return node;
    const inner = isPlural(kind) && !offset ? name : undefined;
    const branches = Object.fromEntries(
      Object.entries(children as Branches).map(([key, branch]) => [
        key,
        countAsMarker(branch, inner),
      ]),
    );
    return offset === undefined ? [name, kind, branches] : [name, kind, branches, offset];
  }) as MessageTree;
}

/** Each variable a tree reads, with the kind of its plural when it has one. */
function variables(tree: MessageTree) {
  const found = new Map<string, string | undefined>();
  rebuild(tree, (node) => {
    if (Array.isArray(node)) {
      const [name, kind] = node as Parts;
      if (kind === undefined || isPlural(kind)) found.set(name, found.get(name) ?? kind);
    }
    return [node];
  });
  return found;
}

/** Plural `name`'s branches, at each place it occurs in the tree. */
function pluralBranches(tree: MessageTree, name: string): Branches[] {
  const found: Branches[] = [];
  rebuild(tree, (node) => {
    if (Array.isArray(node)) {
      const [variable, kind, branches, offset] = node as Parts;
      if (variable === name && isPlural(kind) && !offset) found.push(branches as Branches);
    }
    return [node];
  });
  return found;
}

/** The tree with plural `name` replaced by its `other` branch, `#` there reading as `{name}`. */
function dropPlural(tree: MessageTree, name: string) {
  const own = "\u0000";
  return rebuild(tree, (node) => {
    if (!Array.isArray(node)) return [node];
    const [variable, kind, branches, offset] = node as Parts;
    if (variable !== name || !isPlural(kind) || offset) return [node];
    const other = (branches as Branches).other ?? "";
    return nodes(
      rebuild(other, (inner, plural) => (inner === 0 && plural === own ? [[name]] : [inner]), own),
    );
  });
}

/**
 * A language with one plural form may drop a plural; the English is then checked as that plural's
 * `other` branch. Not when an exact `=N` branch would be lost, or the translation leaves out a
 * variable that `other` reads.
 */
function collapsePlurals(source: MessageTree, translation: MessageTree, locale: string) {
  const to = variables(translation);
  for (const [name, kind] of variables(source)) {
    if (kind === undefined || to.get(name) !== undefined) continue;
    if (getPluralCategories(locale, pluralType(kind))?.length !== 1) continue;
    const occurrences = pluralBranches(source, name);
    if (occurrences.length === 0) continue;
    for (const branches of occurrences) {
      if (Object.keys(branches).some((key) => key.startsWith("="))) {
        return { reason: `"${name}" has exact =N forms; keep the plural with those branches` };
      }
      const other = dropPlural(
        [[name, kind, { other: branches.other ?? "" }]] as MessageTree,
        name,
      );
      const missing = [...variables(other).keys()].filter((variable) => !to.has(variable));
      if (missing.length > 0) {
        return {
          reason: `dropping plural "${name}" loses ${missing.map((v) => `{${v}}`).join(", ")}`,
        };
      }
    }
    const collapsed = dropPlural(source, name);
    source = collapsed;
  }
  return { source };
}

/** Each `select` in the tree as `name: branch keys`, so repeated selects are compared one by one. */
function selectShapes(tree: MessageTree) {
  const shapes: string[] = [];
  rebuild(tree, (node) => {
    if (Array.isArray(node)) {
      const [name, kind, branches] = node as Parts;
      if (kind === "select")
        shapes.push(
          `${name}: ${Object.keys(branches as Branches)
            .sort()
            .join(", ")}`,
        );
    }
    return [node];
  });
  return shapes.sort();
}

function checkMessage(english: MessageTree, translation: MessageTree, locale: string) {
  const collapsed = collapsePlurals(english, translation, locale);
  if (!("source" in collapsed)) return collapsed.reason;
  const from = selectShapes(collapsed.source);
  const to = selectShapes(translation);
  if (!same(from, to)) return `select branches differ: expected ${from.join("; ")}`;
  let reason: string | null = null;
  for (const spell of [countAsMarker, markerAsVariable]) {
    const problem = checkTranslation(
      spell(collapsed.source),
      { tree: spell(translation), formats: {} },
      { locale },
    );
    if (problem === undefined) return null;
    reason ??= problem;
  }
  return reason;
}

type JsxObject = Record<string, unknown>;
const isObject = (node: unknown): node is JsxObject =>
  node !== null && typeof node === "object" && !Array.isArray(node);

/**
 * Why a JSX translation's elements or variables differ from the English, or null. Strings may
 * change and move; elements pair by their id `i`, and branches (`b`) by key. A `<Plural>` may add
 * the language's forms, each shaped like the English form of that name or else `other`.
 */
function jsxDiff(
  english: unknown,
  translation: unknown,
  locale: string,
  at = "JSX",
): string | null {
  if (typeof english === "string") {
    return typeof translation === "string" ? null : `${at}: expected text`;
  }
  if (Array.isArray(english)) {
    if (!Array.isArray(translation)) return `${at}: elements or variables differ`;
    const from = english.filter((child) => typeof child !== "string");
    const to = translation.filter((child) => typeof child !== "string");
    if (from.length !== to.length) return `${at}: elements or variables differ`;
    for (const [index, child] of from.entries()) {
      const id = isObject(child) ? child.i : undefined;
      const match =
        id === undefined ? to[index] : to.find((other) => isObject(other) && other.i === id);
      const diff = jsxDiff(child, match, locale, at);
      if (diff !== null) return diff;
    }
    return null;
  }
  if (!isObject(english)) {
    return same(english, translation) ? null : `${at}: elements or variables differ`;
  }
  if (
    !isObject(translation) ||
    !same(Object.keys(english).sort(), Object.keys(translation).sort())
  ) {
    return `${at}: elements or variables differ`;
  }
  for (const [key, value] of Object.entries(english)) {
    // `t` names an element or a branch kind (`p`, `s`); `v` and `k` a variable's type and name.
    const fixed = key === "t" || key === "v" || key === "k";
    if (fixed && !same(value, translation[key])) return `${at}: elements or variables differ`;
    const diff = fixed
      ? null
      : key === "b" && isObject(value) && isObject(translation.b)
        ? jsxBranchDiff(english.t, value, translation.b, locale, at)
        : jsxDiff(value, translation[key], locale, at);
    if (diff !== null) return diff;
  }
  return null;
}

function jsxBranchDiff(
  kind: unknown,
  english: JsxObject,
  translation: JsxObject,
  locale: string,
  at: string,
): string | null {
  const forms = new Set<string>(new Intl.PluralRules(locale).resolvedOptions().pluralCategories);
  const plural = kind === "p";
  for (const key of Object.keys(english)) {
    if (!plural && !Object.hasOwn(translation, key)) return `${at}: branch "${key}" is missing`;
  }
  for (const [key, branch] of Object.entries(translation)) {
    // GT v12 picks a `<Plural>` branch by its plural form only; a form the English lacks reads as `other`.
    const reference = Object.hasOwn(english, key)
      ? english[key]
      : plural && forms.has(key)
        ? english.other
        : undefined;
    if (reference === undefined) return `${at}: branch "${key}" is not in the English`;
    const diff = jsxDiff(reference, branch, locale, `${at} branch "${key}"`);
    if (diff !== null) return diff;
  }
  return null;
}

/** Plural forms the language has that a JSX `<Plural>` translation leaves to its `other` branch. */
function jsxPluralGaps(node: unknown, locale: string): string | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const gap = jsxPluralGaps(child, locale);
      if (gap !== null) return gap;
    }
    return null;
  }
  if (node === null || typeof node !== "object") return null;
  const record = node as Record<string, unknown>;
  const data = record.d as { t?: unknown; b?: Record<string, unknown> } | undefined;
  if (data?.t === "p" && data.b !== undefined) {
    const branches = Object.keys(data.b);
    const missing = new Intl.PluralRules(locale)
      .resolvedOptions()
      .pluralCategories.filter((form) => !branches.includes(form));
    if (missing.length > 0) return `<Plural> lacks ${missing.join(", ")}`;
  }
  for (const value of Object.values(record)) {
    const gap = jsxPluralGaps(value, locale);
    if (gap !== null) return gap;
  }
  return null;
}

/** The tree to write for a translation, or why it cannot be written. */
function review(
  english: unknown,
  translation: unknown,
  locale: string,
): { tree: unknown } | { reason: string } {
  if (!isJsx(english)) {
    if (typeof translation !== "string") return { reason: "expected an ICU string" };
    if (translation.trim().length === 0) return { reason: "empty" };
    let tree: MessageTree;
    try {
      tree = icuToMessage(translation).tree;
    } catch (error) {
      return { reason: `does not parse: ${error instanceof Error ? error.message : error}` };
    }
    const reason = checkMessage(english as MessageTree, tree, locale);
    return reason === null ? { tree } : { reason };
  }
  if (typeof translation === "string")
    return { reason: "expected the JSX structure, got a string" };
  const diff = jsxDiff(english, translation, locale);
  if (diff !== null) return { reason: diff };
  const gap = jsxPluralGaps(translation, locale);
  return gap === null ? { tree: translation } : { reason: gap };
}

function exportBatches(locale: string, dir: string, batchSize: number, keptBy: string | undefined) {
  NodeFS.mkdirSync(dir, { recursive: true });
  let total = 0;
  for (const app of APPS) {
    // An app that does not ship the language (Hebrew has no mobile catalog) has nothing to fill.
    if (!NodeFS.existsSync(catalogPath(app, locale))) continue;
    const english: Catalog = readJson(catalogPath(app, "en"));
    const target: Catalog = readJson(catalogPath(app, locale));
    const reference: Catalog | undefined = keptBy ? readJson(catalogPath(app, keptBy)) : undefined;
    const pending = Object.keys(english).filter(
      (key) =>
        same(target[key], english[key]) &&
        !(reference !== undefined && same(reference[key], english[key])),
    );
    const name = NodePath.basename(app);
    for (let start = 0; start < pending.length; start += batchSize) {
      const keys = pending.slice(start, start + batchSize);
      const batch: Batch = {
        app,
        locale,
        entries: Object.fromEntries(keys.map((key) => [key, exported(english[key])])),
      };
      const file = NodePath.join(
        dir,
        `${name}-${String(start / batchSize + 1).padStart(3, "0")}.json`,
      );
      NodeFS.writeFileSync(file, `${JSON.stringify(batch, null, 2)}\n`);
    }
    console.log(`${app}: ${pending.length} to translate`);
    total += pending.length;
  }
  console.log(`${total} strings in ${dir}`);
}

interface Rejection {
  readonly app: string;
  readonly english: unknown;
  readonly translation: unknown;
  readonly reason: string;
}

/** Splits one batch's output into translations to write and rejections; stale keys are skipped. */
function reviewBatch(batch: Batch, out: Record<string, unknown>, english: Catalog, locale: string) {
  const accepted: Array<[string, unknown]> = [];
  const rejected: Record<string, Rejection> = {};
  for (const key of Object.keys(batch.entries)) {
    const source = english[key];
    // The source moved on since the export: the key is gone or its English changed.
    if (source === undefined || !same(exported(source), batch.entries[key])) continue;
    if (!Object.hasOwn(out, key)) {
      rejected[key] = { app: batch.app, english: source, translation: null, reason: "missing" };
      continue;
    }
    const translation = out[key];
    if (same(translation, batch.entries[key])) continue; // Kept in English on purpose.
    const result = review(source, translation, locale);
    if ("tree" in result) {
      if (!same(result.tree, source)) accepted.push([key, result.tree]);
    } else {
      rejected[key] = {
        app: batch.app,
        english: batch.entries[key],
        translation,
        reason: result.reason,
      };
    }
  }
  return { accepted, rejected };
}

function checkBatch(locale: string, batchFile: string) {
  const batch: Batch = readJson(batchFile);
  const out: Record<string, unknown> = readJson(batchFile.replace(/\.json$/, ".out.json"));
  const { accepted, rejected } = reviewBatch(
    batch,
    out,
    readJson(catalogPath(batch.app, "en")),
    locale,
  );
  for (const [key, rejection] of Object.entries(rejected)) {
    console.log(JSON.stringify({ key, reason: rejection.reason, english: rejection.english }));
  }
  console.log(`${accepted.length} good, ${Object.keys(rejected).length} to fix`);
  if (Object.keys(rejected).length > 0) process.exitCode = 1;
}

function applyBatches(locale: string, dir: string) {
  const isolated = isolatedFor(locale);
  const catalogs = new Map<string, { english: Catalog; target: Catalog; changed: number }>();
  const rejected: Record<string, Rejection> = {};
  let missingOutputs = 0;
  for (const file of NodeFS.readdirSync(dir).sort()) {
    if (!file.endsWith(".json") || file.endsWith(".out.json") || file === "rejected.json") continue;
    const batch: Batch = readJson(NodePath.join(dir, file));
    if (batch.locale !== locale) continue;
    const outFile = NodePath.join(dir, file.replace(/\.json$/, ".out.json"));
    if (!NodeFS.existsSync(outFile)) {
      missingOutputs += 1;
      continue;
    }
    let catalog = catalogs.get(batch.app);
    if (catalog === undefined) {
      catalog = {
        english: readJson(catalogPath(batch.app, "en")),
        target: readJson(catalogPath(batch.app, locale)),
        changed: 0,
      };
      catalogs.set(batch.app, catalog);
    }
    const review = reviewBatch(batch, readJson(outFile), catalog.english, locale);
    for (const [key, translation] of review.accepted) catalog.target[key] = isolated(translation);
    catalog.changed += review.accepted.length;
    Object.assign(rejected, review.rejected);
  }
  for (const [app, { target, changed }] of catalogs) {
    NodeFS.writeFileSync(catalogPath(app, locale), `${JSON.stringify(target, null, 2)}\n`);
    console.log(`${app}: ${changed} translations applied`);
  }
  NodeFS.writeFileSync(
    NodePath.join(dir, "rejected.json"),
    `${JSON.stringify(rejected, null, 2)}\n`,
  );
  console.log(
    `${Object.keys(rejected).length} rejected (see ${NodePath.join(dir, "rejected.json")})`,
  );
  if (missingOutputs > 0) console.log(`${missingOutputs} batches have no .out.json yet`);
  console.log("Next: vp fmt apps/*/src/i18n/translations, then vp run i18n:check.");
}

/** A message with its variables isolated when the language reads right to left; JSX as it is. */
function isolatedFor(locale: string) {
  const rightToLeft = localeDirection(locale) === "rtl";
  return (entry: unknown) =>
    rightToLeft && isMessageTree(entry) ? isolateMessageVariables(entry) : entry;
}

function isolateCatalogs(locale: string) {
  if (localeDirection(locale) !== "rtl") {
    console.error(`${locale} reads left to right: its variables need no isolation.`);
    process.exit(2);
  }
  const isolated = isolatedFor(locale);
  for (const app of APPS) {
    const file = catalogPath(app, locale);
    if (!NodeFS.existsSync(file)) continue;
    const english: Catalog = readJson(catalogPath(app, "en"));
    const catalog: Catalog = readJson(file);
    let changed = 0;
    for (const [key, value] of Object.entries(catalog)) {
      // A value still equal to its English text is untranslated: it shows in English.
      if (same(value, english[key])) continue;
      const next = isolated(value);
      if (same(next, value)) continue;
      catalog[key] = next;
      changed += 1;
    }
    if (changed > 0) NodeFS.writeFileSync(file, `${JSON.stringify(catalog, null, 2)}\n`);
    console.log(`${app}: ${changed} messages isolated`);
  }
}

const args = process.argv.slice(2);
const batchSize = Number(option(args, "--batch-size") ?? 300);
const keptBy = option(args, "--skip-kept-by");
const [command, locale, dir] = args;
if (locale === undefined || locale === "en") usage();
if (dir === undefined && command !== "isolate") usage();
if (!NodeFS.existsSync(catalogPath(APPS[0]!, locale))) {
  console.error(
    `No ${locale}.json catalog: add the locale to each gt.config.json and run i18n:generate.`,
  );
  process.exit(2);
}
if (command === "isolate") isolateCatalogs(locale);
else if (dir === undefined) usage();
else if (command === "export") exportBatches(locale, NodePath.resolve(dir), batchSize, keptBy);
else if (command === "check") checkBatch(locale, NodePath.resolve(dir));
else if (command === "apply") applyBatches(locale, NodePath.resolve(dir));
else usage();
