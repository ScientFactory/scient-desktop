import { detachedSourceText } from "@scientfactory/scient-document";
import {
  createMarkdownSourceLedger,
  type MarkdownSourceBlock,
  type MarkdownSourceLedger,
} from "@scientfactory/scient-markdown";
import { type Node as ProseMirrorNode } from "prosemirror-model";

import { findScientBackslashMathSpans } from "~/scient/math/scientMathText";
import { makeFaithfulMarkdownParse } from "./faithfulParse";
import { scientMarkdownEnvironmentId, scientMarkdownParseContext } from "./parseContext";
import { scientMarkdownReferenceDefinitions } from "./referenceLinks";
import { scientMarkdownParser, scientMarkdownSchema, withMarkdownSourceId } from "./schema";
import {
  ScientMarkdownWriteback,
  writebackSnapshotOf,
  type ScientMarkdownSourceChange,
} from "./writeback";

const COMMONMARK_BLOCK_KINDS = new Set<MarkdownSourceBlock["kind"]>([
  "blockquote",
  "break",
  "code",
  "heading",
  "list",
  "paragraph",
  "table",
  "thematicBreak",
]);

export interface ScientMarkdownProjection {
  readonly ledger: MarkdownSourceLedger;
  readonly baselineDocument: ProseMirrorNode;
  readonly document: ProseMirrorNode;
  readonly parseEnvironment: MarkdownParseEnvironment;
}

export interface MarkdownParseEnvironment {
  readonly references?: Readonly<Record<string, { readonly href: string; readonly title: string }>>;
}

/** Reference definitions of a whole document, as markdown-it collects them while parsing. */
export function scientMarkdownParseEnvironment(
  source: string,
  ledger: MarkdownSourceLedger,
): MarkdownParseEnvironment {
  // References belong to the document, not the paragraph using them.
  return ledger.hasReferenceDefinitions ? scientMarkdownReferenceDefinitions(source) : {};
}

/** Whether two environments resolve every reference label the same way. */
export function sameScientMarkdownReferences(
  before: MarkdownParseEnvironment,
  after: MarkdownParseEnvironment,
): boolean {
  const a = before.references ?? {};
  const b = after.references ?? {};
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => a[key]?.href === b[key]?.href && a[key]?.title === b[key]?.title)
  );
}

export interface ScientMarkdownProjectedSource {
  readonly source: string;
  readonly blockRanges: ReadonlyArray<{
    readonly from: number;
    readonly to: number;
  }>;
  /**
   * Where `source` can differ from the source written back before it (`change.basedOn`), or
   * null when it was built whole. A hint for the writeback adopting it, never a patch itself.
   */
  readonly change?: ScientMarkdownSourceChange | null;
}

function rawBlock(block: MarkdownSourceBlock): ProseMirrorNode {
  const nodeType = scientMarkdownSchema.nodes.raw_block;
  if (!nodeType) throw new Error("Scient Markdown schema is missing raw_block.");
  return nodeType.create({ source: block.source, sourceId: block.id, sourceKind: block.kind });
}

function displayMathBlock(block: MarkdownSourceBlock): ProseMirrorNode {
  const nodeType = scientMarkdownSchema.nodes.display_math;
  if (!nodeType) throw new Error("Scient Markdown schema is missing display_math.");
  const trimmed = block.source.trim();
  if (!trimmed.startsWith("$$") || !trimmed.endsWith("$$") || trimmed.length < 4) {
    return rawBlock(block);
  }
  const tex = trimmed.slice(2, -2).replace(/^\r?\n|\r?\n$/gu, "");
  return nodeType.create({ tex, delimiter: "$$", sourceId: block.id });
}

function backslashDisplayMathBlock(block: MarkdownSourceBlock): ProseMirrorNode | null {
  const trimmed = block.source.trim();
  const spans = findScientBackslashMathSpans(trimmed);
  const span = spans.length === 1 ? spans[0] : undefined;
  if (!span || span.delimiter !== "\\[" || span.start !== 0 || span.end !== trimmed.length) {
    return null;
  }
  const nodeType = scientMarkdownSchema.nodes.display_math;
  if (!nodeType) throw new Error("Scient Markdown schema is missing display_math.");
  const tex = span.content.replace(/^\r?\n|\r?\n$/gu, "");
  return nodeType.create({ tex, delimiter: "\\[", sourceId: block.id });
}

function footnoteDefinitionBlock(block: MarkdownSourceBlock): ProseMirrorNode | null {
  const match = /^\[\^([^\]\r\n]+)\]:/u.exec(block.source);
  if (!match?.[1]) return null;
  const nodeType = scientMarkdownSchema.nodes.footnote_definition;
  if (!nodeType) throw new Error("Scient Markdown schema is missing footnote_definition.");
  return nodeType.create({ label: match[1], source: block.source, sourceId: block.id });
}

const parseFaithfully = makeFaithfulMarkdownParse(scientMarkdownParser);

const NODE_NAMES_BY_BLOCK_KIND: Partial<Record<MarkdownSourceBlock["kind"], ReadonlySet<string>>> =
  {
    blockquote: new Set(["blockquote"]),
    code: new Set(["code_block"]),
    heading: new Set(["heading"]),
    list: new Set(["bullet_list", "ordered_list"]),
    paragraph: new Set(["paragraph"]),
    table: new Set(["table"]),
    thematicBreak: new Set(["horizontal_rule"]),
  };

// Blocks that carry a text direction; a `<div dir>` around anything else
// would be dropped the next time the block is rewritten.
const DIRECTABLE_BLOCK_KINDS = new Set<MarkdownSourceBlock["kind"]>([
  "heading",
  "paragraph",
  "table",
]);

/** Whether the rich node is the kind of block the source ledger found. */
function matchesBlockKind(block: MarkdownSourceBlock, node: ProseMirrorNode): boolean {
  // A `<div dir>` region is one ledger "paragraph" around the block it directs.
  const kind = block.directionWrappedKind ?? block.kind;
  if (block.directionWrappedKind && !DIRECTABLE_BLOCK_KINDS.has(kind)) return false;
  const names = NODE_NAMES_BY_BLOCK_KIND[kind];
  return !names || names.has(node.type.name);
}

// Nested syntax the rich document cannot carry. Inside a quote or list it
// would be dropped or escaped the next time the container is rewritten, so
// such a container stays editable source.
const SOURCE_ONLY_NESTED_KINDS = new Set([
  "definition",
  "footnoteDefinition",
  "html",
  "math",
  "toml",
  "yaml",
]);

// A heading is one line in Markdown. An atom or mark whose source spans lines
// (a multi-line equation, citation or link title) cannot be written back into
// it, at the top level or inside a quote or list.
function headingsAreOneLine(node: ProseMirrorNode): boolean {
  let oneLine = true;
  const checkAttrs = (attrs: ProseMirrorNode["attrs"]) => {
    for (const value of Object.values(attrs)) {
      if (typeof value === "string" && /[\r\n]/u.test(value)) oneLine = false;
    }
  };
  const check = (heading: ProseMirrorNode) =>
    heading.forEach((child) => {
      checkAttrs(child.attrs);
      for (const mark of child.marks) checkAttrs(mark.attrs);
    });
  if (node.type.name === "heading") check(node);
  node.descendants((descendant) => {
    if (descendant.type.name === "heading") check(descendant);
    return oneLine;
  });
  return oneLine;
}

function parseBlockUncached(
  block: MarkdownSourceBlock,
  environment: MarkdownParseEnvironment,
): ProseMirrorNode {
  if (block.kind === "math") return displayMathBlock(block);
  const backslashDisplayMath = backslashDisplayMathBlock(block);
  if (backslashDisplayMath) return backslashDisplayMath;
  const footnote = footnoteDefinitionBlock(block);
  if (footnote) return footnote;
  if (!COMMONMARK_BLOCK_KINDS.has(block.kind)) return rawBlock(block);
  // A block the rich editor cannot show faithfully stays editable source: a
  // dropped node, a different kind of block, or nested syntax it cannot carry
  // would hide content that a later edit then removes from the file.
  if (block.nestedBlockKinds.some((kind) => SOURCE_ONLY_NESTED_KINDS.has(kind))) {
    return rawBlock(block);
  }
  if (block.styleTags === "unreadable") return rawBlock(block);
  const context = {
    ...scientMarkdownParseContext(environment),
    nestedTooDeep: false,
    styleTags: [] as string[],
  };
  const parsed = parseFaithfully(block.source, context);
  if (!parsed || parsed.childCount !== 1 || context.nestedTooDeep) return rawBlock(block);
  // The editor's reader pairs style tags itself, and its math and code rules differ from the
  // ledger's: a pair read differently would be rewritten with another meaning.
  const pairs = block.styleTags;
  if (
    context.styleTags.length !== pairs.length ||
    context.styleTags.some((pair, index) => pair !== pairs[index])
  )
    return rawBlock(block);
  const node = parsed.child(0);
  if (!matchesBlockKind(block, node) || !headingsAreOneLine(node)) return rawBlock(block);
  return withMarkdownSourceId(node, block.id);
}

/**
 * Parsed blocks keyed by all their parse reads (kind, source, nested syntax, style tags, and the
 * definitions a bracket can use). Entries outlive their document, so no string in them may be a
 * V8 slice of its text: a miss parses from its one copied key, with owned definitions.
 */
const BLOCK_CACHE_ENTRIES = 4096;
/**
 * Budget in estimated bytes: strings at 2 bytes per code unit (Latin-1 text takes half), and each
 * node or mark above the roughly 75 bytes measured with its attributes, fragment and arrays.
 */
const BLOCK_CACHE_BYTES = 12 * 1024 * 1024;
const BLOCK_CACHE_MAX_SOURCE = 64 * 1024;
const BYTES_PER_CODE_UNIT = 2;
const CACHED_OBJECT_BYTES = 96;
/** A string that may be its own copy rather than a slice of the key, besides its characters. */
const STRING_HEADER_BYTES = 24;
const blockCache = new Map<string, { readonly node: ProseMirrorNode; readonly weight: number }>();
let blockCacheWeight = 0;

function blockCacheKey(block: MarkdownSourceBlock, environment: MarkdownParseEnvironment): string {
  // Every field but the last is free of the separator, so no two keys read alike.
  return [
    // Only text with a bracket can use a reference definition.
    block.source.includes("[") ? scientMarkdownEnvironmentId(environment) : "",
    block.kind,
    block.directionWrappedKind ?? "",
    block.nestedBlockKinds.join(","),
    // JSON escapes control characters, the separator among them.
    JSON.stringify(block.styleTags),
    block.source,
  ].join("\u0002");
}

type ReferenceDefinitions = NonNullable<MarkdownParseEnvironment["references"]>;
type ReferenceDefinition = ReferenceDefinitions[string];

const NO_REFERENCES: MarkdownParseEnvironment = {};
const ownedDefinitionCopies = new WeakMap<object, ReferenceDefinition>();
const ownedEnvironments = new WeakMap<ReferenceDefinitions, MarkdownParseEnvironment>();

function isDefinition(value: unknown): value is ReferenceDefinition {
  if (typeof value !== "object" || value === null) return false;
  const { href, title } = value as Partial<Record<"href" | "title", unknown>>;
  return typeof href === "string" && typeof title === "string";
}

/**
 * Definitions read exactly as `environment` reads them (any label a lookup finds: inherited,
 * non-enumerable or `__proto__`), each definition read copied once. Their destinations and
 * titles are often slices of the whole document text, which a cached link would keep alive.
 */
function ownedEnvironment(
  block: MarkdownSourceBlock,
  environment: MarkdownParseEnvironment,
): MarkdownParseEnvironment {
  const references = environment.references;
  // Without a bracket no definition is read, the same assumption the key makes.
  if (!references || !block.source.includes("[")) return NO_REFERENCES;
  let owned = ownedEnvironments.get(references);
  if (!owned) {
    // Parses only look labels up (markdown-it adds a definition it meets to the parse context).
    // The target holds nothing, so no proxy invariant ties a lookup to the original definition.
    const lookups = new Proxy(Object.create(null) as ReferenceDefinitions, {
      get: (_target, label) => {
        const definition: unknown = Reflect.get(references, label);
        if (!isDefinition(definition)) return definition;
        let copy = ownedDefinitionCopies.get(definition);
        if (!copy) {
          copy = {
            href: detachedSourceText(definition.href),
            title: detachedSourceText(definition.title),
          };
          ownedDefinitionCopies.set(definition, copy);
        }
        return copy;
      },
    });
    owned = { references: lookups };
    ownedEnvironments.set(references, owned);
  }
  return owned;
}

/** What a cached entry keeps alive: its key, the node's strings, and its objects, in bytes. */
function cachedWeight(key: string, node: ProseMirrorNode): number {
  let weight = key.length * BYTES_PER_CODE_UNIT;
  const countString = (value: string) => {
    weight += STRING_HEADER_BYTES + value.length * BYTES_PER_CODE_UNIT;
  };
  const countAttributes = (attrs: ProseMirrorNode["attrs"]) => {
    for (const value of Object.values(attrs)) {
      if (typeof value === "string") countString(value);
    }
  };
  const count = (descendant: ProseMirrorNode) => {
    weight += CACHED_OBJECT_BYTES * (1 + descendant.marks.length);
    // Text is usually a slice of the key; counted again in case the parse made its own copy.
    if (descendant.isText) countString(descendant.text!);
    countAttributes(descendant.attrs);
    // A short reference can retain a large link destination or title from a different block.
    for (const mark of descendant.marks) countAttributes(mark.attrs);
  };
  count(node);
  node.descendants(count);
  return weight;
}

function parseBlock(
  block: MarkdownSourceBlock,
  environment: MarkdownParseEnvironment,
): ProseMirrorNode {
  if (block.source.length > BLOCK_CACHE_MAX_SOURCE) return parseBlockUncached(block, environment);
  const key = blockCacheKey(block, environment);
  const cached = blockCache.get(key);
  if (cached) {
    // Most recently used last.
    blockCache.delete(key);
    blockCache.set(key, cached);
    const node = cached.node;
    return node.attrs.sourceId === block.id ? node : withMarkdownSourceId(node, block.id);
  }
  // The one copy: the source is the key's last field, so the block reads its text from there.
  const owned = detachedSourceText(key);
  const ownedBlock: MarkdownSourceBlock = {
    ...block,
    id: detachedSourceText(block.id),
    source: owned.slice(owned.length - block.source.length),
  };
  const node = parseBlockUncached(ownedBlock, ownedEnvironment(block, environment));
  const weight = cachedWeight(owned, node);
  blockCache.set(owned, { node, weight });
  blockCacheWeight += weight;
  for (const [oldest, entry] of blockCache) {
    if (blockCache.size <= BLOCK_CACHE_ENTRIES && blockCacheWeight <= BLOCK_CACHE_BYTES) break;
    blockCache.delete(oldest);
    blockCacheWeight -= entry.weight;
  }
  return node;
}

/** The rich node for one ledger block, as a fresh projection builds it. */
export function parseScientMarkdownBlock(
  block: MarkdownSourceBlock,
  environment: MarkdownParseEnvironment,
): ProseMirrorNode {
  return parseBlock(block, environment);
}

/** The document a projection of `ledger` shows: one node per block, or one empty paragraph. */
export function scientMarkdownDocument(children: ProseMirrorNode[]): ProseMirrorNode {
  if (children.length === 0) {
    const paragraph = scientMarkdownSchema.nodes.paragraph?.create();
    if (!paragraph) throw new Error("Scient Markdown schema is missing paragraph.");
    children.push(paragraph);
  }
  const document = scientMarkdownSchema.topNodeType.createAndFill(null, children);
  if (!document) throw new Error("Unable to create the Scient Markdown document.");
  return document;
}

/** A projection of a ledger parsed elsewhere (a worker, or an incremental update). */
export function createScientMarkdownProjectionFromLedger(
  ledger: MarkdownSourceLedger,
  parseEnvironment: MarkdownParseEnvironment = scientMarkdownParseEnvironment(
    ledger.source,
    ledger,
  ),
): ScientMarkdownProjection {
  const document = scientMarkdownDocument(
    ledger.blocks.map((block) => parseBlock(block, parseEnvironment)),
  );
  return { ledger, baselineDocument: document, document, parseEnvironment };
}

export function createScientMarkdownProjection(source: string): ScientMarkdownProjection {
  return createScientMarkdownProjectionFromLedger(createMarkdownSourceLedger(source));
}

/**
 * One writeback per projection: the source of its documents is built incrementally from the
 * last one written. Keyed weakly by the baseline document, so it lives as long as the
 * projection's documents.
 */
const writebacks = new WeakMap<ProseMirrorNode, ScientMarkdownWriteback>();

function writebackOf(projection: ScientMarkdownProjection): ScientMarkdownWriteback {
  const existing = writebacks.get(projection.baselineDocument);
  if (
    existing?.projection.ledger === projection.ledger &&
    existing.projection.parseEnvironment === projection.parseEnvironment
  )
    return existing;
  const writeback = new ScientMarkdownWriteback(projection, parseBlock);
  writebacks.set(projection.baselineDocument, writeback);
  return writeback;
}

/**
 * Project a changed ProseMirror document back to Markdown. Nodes that still
 * equal their parsed baseline reuse exact source and trivia. Only nodes
 * changed by a user transaction enter a serializer, and only top-level nodes
 * that differ from the last document written back are looked at.
 */
export function projectScientMarkdownSource(
  projection: ScientMarkdownProjection,
  document: ProseMirrorNode,
): ScientMarkdownProjectedSource {
  return writebackOf(projection).project(document).projected;
}

/** Kept for callers; reference checks no longer hold state a refused edit must discard. */
export function discardScientMarkdownReferenceRefresh(
  _projection: ScientMarkdownProjection,
): void {}

export type ScientMarkdownWritebackResult =
  | { readonly status: "accepted"; readonly projected: ScientMarkdownProjectedSource }
  | { readonly status: "refused"; readonly reason: string; readonly proposedSource: string };

/** Prepare source without publishing a rich edit that changes meaning on reopening. */
export function prepareScientMarkdownSource(
  projection: ScientMarkdownProjection,
  document: ProseMirrorNode,
  projected?: ScientMarkdownProjectedSource,
): ScientMarkdownWritebackResult {
  const writeback = writebackOf(projection);
  const snapshot = projected ? writebackSnapshotOf(projected) : writeback.project(document);
  if (snapshot?.writeback === writeback && snapshot.document === document) {
    return writeback.prepare(snapshot);
  }
  // A reference refresh rebinds marks under a new projection after the text was written.
  const adopted =
    snapshot && snapshot.writeback !== writeback && writeback.adopt(snapshot, document);
  if (adopted) return writeback.prepare(adopted);
  return writeback.prepareUnrelated(document, projected!);
}

export function withProjectedDocument(
  projection: ScientMarkdownProjection,
  document: ProseMirrorNode,
): ScientMarkdownProjection {
  return { ...projection, document };
}

/** Refresh derived reference marks without replacing the editor or its source identities. */
export function refreshScientMarkdownReferences(
  projection: ScientMarkdownProjection,
  projected: ScientMarkdownProjectedSource,
) {
  const writeback = writebackOf(projection);
  let snapshot = writebackSnapshotOf(projected);
  if (snapshot?.writeback !== writeback || snapshot.document !== projection.document) {
    snapshot = writeback.project(projection.document);
  }
  const environment = writeback.changedReferences(snapshot);
  return environment ? writeback.rebindReferences(snapshot, environment) : null;
}
