import {
  bindCompiledLatexBlocks,
  type LatexVisualDocument,
  type LatexVisualSourceBlock,
} from "./latexVisualDocument";

// Bump this profile whenever the grammar, AST, or projection rules change.
// Geometry, editor instances, owner capabilities and undo records never persist.
export const compilerProfile = "scienttex/blocks/9";
export const maxSnapshotBytes = 8 * 1024 * 1024;
const unset = "\u0000scienttex:undefined";

// JSON omits explicit undefined attributes. Preserve them and reject any
// value outside the lossless subset rather than degrading a document on reopen.
function attribute(_key: string, value: unknown) {
  if (value === undefined) return { [unset]: true };
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const prototype = Object.getPrototypeOf(value);
    if ((prototype !== null && prototype !== Object.prototype) || Object.hasOwn(value, unset))
      throw new Error("Unsupported ScientTeX attribute");
  } else if (
    typeof value === "function" ||
    typeof value === "symbol" ||
    (typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0)))
  )
    throw new Error("Unsupported ScientTeX value");
  return value;
}

function restoreAttributes(value: unknown): void {
  if (!value || typeof value !== "object") return;
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    const child = record[key];
    if (child && typeof child === "object" && Object.hasOwn(child, unset)) record[key] = undefined;
    else restoreAttributes(child);
  }
}

function validRanges(source: string, blocks: readonly LatexVisualSourceBlock[]) {
  return blocks.every(
    (block) =>
      Number.isSafeInteger(block.from) &&
      Number.isSafeInteger(block.to) &&
      block.from >= 0 &&
      block.from <= block.to &&
      block.to <= source.length &&
      block.source === source.slice(block.from, block.to) &&
      typeof block.id === "string" &&
      typeof block.editable === "boolean" &&
      typeof block.node?.type === "string" &&
      block.sourceNode === undefined,
  );
}

/** Called on a fresh worker projection only, never an in-flight edit. */
export function encodeCompiledDocument(doc: LatexVisualDocument, setupSource: string) {
  if (
    doc.generated ||
    !validRanges(doc.source, doc.blocks) ||
    doc.content.content?.length !== doc.blocks.length ||
    doc.blocks.some((b, i) => b.node !== doc.content.content?.[i])
  )
    return null;
  try {
    const bytes = new TextEncoder().encode(
      JSON.stringify(
        {
          profile: compilerProfile,
          source: doc.source,
          setup: doc.source === setupSource ? null : setupSource,
          blocks: doc.blocks,
        },
        attribute,
      ),
    );
    return bytes.length <= maxSnapshotBytes ? bytes : null;
  } catch {
    return null;
  }
}

/** Only for authenticated compiler output. Caller binds the physical project
 * and format before decoding. Current sources must still match verbatim. */
export function restoreCompiledDocument(bytes: Uint8Array, source: string, setupSource: string) {
  if (bytes.length > maxSnapshotBytes) return null;
  try {
    const snapshot = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as {
      profile: string;
      source: string;
      setup: string | null;
      blocks: LatexVisualSourceBlock[];
    };
    if (
      snapshot.profile !== compilerProfile ||
      snapshot.source !== source ||
      (snapshot.setup === null ? source : snapshot.setup) !== setupSource ||
      !Array.isArray(snapshot.blocks) ||
      !validRanges(source, snapshot.blocks)
    )
      return null;
    restoreAttributes(snapshot.blocks);
    return bindCompiledLatexBlocks(source, setupSource, snapshot.blocks);
  } catch {
    return null;
  }
}
