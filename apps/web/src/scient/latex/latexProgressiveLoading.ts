import type { Editor, JSONContent } from "@tiptap/core";
import { Fragment, type Node as DocumentNode, type Schema } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { Mapping } from "@tiptap/pm/transform";
import { liveEnabled, openingBudget } from "./scientTeXSchedule";

/**
 * Meta on the transactions that add parsed blocks while a document opens.
 * They are not edits: no history, no source publication, no reclassification.
 * The value is "done" on the transaction that completes the document.
 */
export const LATEX_VISUAL_LOADING = "scientLatexVisualLoading";

export function isLatexVisualLoading(transaction: Transaction): boolean {
  return transaction.getMeta(LATEX_VISUAL_LOADING) !== undefined;
}

/** Roughly two screens of a dense manuscript, in parsed JSON characters. */
const OPENING_BUDGET = 8_000;
/** Work per loading slice; layout of the slice follows in the same frame. */
const SLICE_BUDGET_MS = 8;
/**
 * Every transaction also costs time in proportion to the blocks already
 * loaded (the view, node views, rendering). A slice adds at least this share
 * of them, so a long document loads in a few hundred slices at most, not one
 * block per frame.
 */
const SLICE_GROWTH = 1 / 16;
// Avoid redispatching the accumulated document for tiny additions. Let a
// responsive view grow faster, without doubling large or already slow slices.
const EXTRA_SLICE_LIMIT = 48_000;

/** Keep a slow hidden mount from growing again just because more text is loaded.
 * A single large block is indivisible and always admitted by the loader. */
export function stagedSliceLimit(previousMs: number, loaded: number) {
  if (previousMs > 80) return 32_000;
  return Math.min(64_000, Math.max(48_000, loaded / 4));
}

// Expose the complete workload only during PM's synchronous insertion. The
// visible opening slice itself stays eager. Never infer it from a stale DOM flag.
const mounting = new WeakSet<Editor>();
export function mountingLongDocument(editor: Editor) {
  return mounting.has(editor);
}

// Projection JSON may outlive its editor in the reopen cache. A document
// node points back to its schema and editor extensions, so both keys must
// stay live independently to retain the parsed editor tree.
const wholeDocuments = new WeakMap<Schema, WeakMap<JSONContent, DocumentNode>>();

// Immutable projection blocks are sized for the opening plan, subsequent
// slices and reopens. The size only controls scheduling, never content.
const blockSizes = new WeakMap<JSONContent, number>();
function sizeOf(block: JSONContent): number {
  let size = blockSizes.get(block);
  if (size === undefined) blockSizes.set(block, (size = JSON.stringify(block).length));
  return size;
}

/**
 * The whole parsed document as editor nodes, built once: opening counts its
 * references from it, and loading inserts its blocks.
 */
export function latexWholeDocument(schema: Schema, document: JSONContent): DocumentNode {
  let documents = wholeDocuments.get(schema);
  if (!documents) wholeDocuments.set(schema, (documents = new WeakMap()));
  let whole = documents.get(document);
  if (!whole) documents.set(document, (whole = schema.nodeFromJSON(document)));
  return whole;
}

export interface LatexOpeningPlan {
  /** The whole parsed document. */
  readonly document: JSONContent;
  /** The document the editor is created with: `blocks[start, end)`. */
  readonly content: JSONContent;
  readonly blocks: readonly JSONContent[];
  readonly start: number;
  readonly end: number;
}

/** The blocks shown at once, from `start` (a remembered reading block) forward. */
export function latexOpeningPlan(document: JSONContent, start = 0): LatexOpeningPlan {
  const blocks = document.content ?? [];
  const first = Math.min(Math.max(0, start), Math.max(0, blocks.length - 1));
  let end = first;
  let size = 0;
  while (end < blocks.length && (end === first || size < OPENING_BUDGET)) {
    size += sizeOf(blocks[end]!);
    end++;
  }
  return {
    document,
    content: { ...document, content: blocks.slice(first, end) },
    blocks,
    start: first,
    end,
  };
}

/**
 * Stop progressive loading when another change replaces the document. Return incomplete then and
 * let that change own completion; reading anchors must hold visible content while idle slices
 * arrive.
 */
export function loadLatexVisualDocument(
  editor: Editor,
  plan: LatexOpeningPlan,
  events: { readonly onDone: (complete: boolean) => void },
): { readonly cancel: () => void; readonly complete: () => Mapping | null } {
  const { blocks } = plan;
  let before = plan.start;
  let after = plan.end;
  let expected = editor.state.doc;
  // Milliseconds per parsed JSON character, learned from each slice. A slice
  // takes as many blocks as fit the budget, and at least one.
  let costPerCharacter = 0.0005;
  let forward = true;
  let cancelled = false;
  let frame = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let inputActive = false;
  const staged = editor.view.dom.hasAttribute("data-stable-opening");
  const live = liveEnabled();
  const budget = live || staged ? openingBudget() : null;
  const listeners = new AbortController();
  const insert = (transaction: Transaction) => {
    if (!live || blocks.length <= 200) return editor.view.dispatch(transaction);
    mounting.add(editor);
    try {
      editor.view.dispatch(transaction);
    } finally {
      mounting.delete(editor);
    }
  };
  const finish = (complete: boolean) => {
    listeners.abort();
    cancelled = true;
    events.onDone(complete);
  };
  let loaded = 0;
  for (let index = plan.start; index < plan.end; index++) loaded += sizeOf(blocks[index]!);
  let previousMs = 0;
  const fits = (characters: number) => {
    // A concealed document has no partial page to paint between small
    // insertions. Amortize the view update while retaining input yields.
    if (staged) return characters < stagedSliceLimit(previousMs, loaded);
    const floor = loaded * SLICE_GROWTH;
    const extra = previousMs < 32 ? Math.min(floor, Math.max(0, EXTRA_SLICE_LIMIT - floor)) : 0;
    return characters * costPerCharacter < SLICE_BUDGET_MS || characters < floor + extra;
  };
  const step = () => {
    if (cancelled || editor.isDestroyed) {
      listeners.abort();
      return;
    }
    if (editor.state.doc !== expected) {
      finish(false);
      return;
    }
    const slice = budget?.next(performance.now());
    inputActive = slice === "yield" || slice === "single";
    if (slice === "yield") {
      schedule();
      return;
    }
    if (after >= blocks.length) forward = false;
    else if (before <= 0) forward = true;
    const started = performance.now();
    let characters = 0;
    const canGrow = (block: JSONContent) =>
      slice !== "single" && (!staged || last - first < 32) && fits(characters + sizeOf(block));
    let first = forward ? after : before;
    let last = first;
    // A block joins the slice only if the slice still fits with it.
    if (forward)
      while (last < blocks.length && (last === first || canGrow(blocks[last]!)))
        characters += sizeOf(blocks[last++]!);
    else
      while (first > 0 && (first === last || canGrow(blocks[first - 1]!)))
        characters += sizeOf(blocks[--first]!);
    const whole = latexWholeDocument(editor.schema, plan.document);
    const nodes = Array.from({ length: last - first }, (_, index) => whole.child(first + index));
    if (forward) after = last;
    else before = first;
    const complete = before <= 0 && after >= blocks.length;
    const transaction = editor.state.tr
      .insert(forward ? editor.state.doc.content.size : 0, Fragment.from(nodes))
      .setMeta(LATEX_VISUAL_LOADING, complete ? "done" : "loading")
      .setMeta("addToHistory", false)
      .setMeta("preventUpdate", true);
    insert(transaction);
    expected = editor.state.doc;
    forward = !forward;
    // Includes the layout ProseMirror forces while it syncs the selection.
    const elapsed = performance.now() - started;
    previousMs = elapsed;
    loaded += characters;
    if (characters > 0) costPerCharacter = (costPerCharacter + elapsed / characters) / 2;
    if (complete) finish(true);
    else schedule();
  };
  const schedule = () => {
    // While covered, yield directly to queued input
    // without waiting for a paint that cannot show the document. Keep the
    // frame boundary while another editor is typing.
    const scheduler = (globalThis as { scheduler?: { yield(): Promise<void> } }).scheduler;
    if (staged && scheduler?.yield && !inputActive) {
      void scheduler.yield().then(step);
      return;
    }
    frame = requestAnimationFrame(() => {
      timer = setTimeout(step, 0);
    });
  };
  if (plan.start <= 0 && plan.end >= blocks.length) {
    queueMicrotask(() => {
      if (!cancelled) finish(true);
    });
  } else {
    if (budget) {
      const dom = editor.view.dom;
      const notify = (event: Event) => {
        if (!dom.contains(event.target as Node)) budget.notify(performance.now());
      };
      for (const type of ["pointerdown", "keydown", "beforeinput", "compositionupdate"]) {
        dom.ownerDocument.addEventListener(type, notify, {
          capture: true,
          signal: listeners.signal,
        });
      }
    }
    schedule();
  }
  const cancel = () => {
    listeners.abort();
    cancelled = true;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
  // Input must not wait for slices: the blocks still missing arrive in one
  // transaction, whose mapping carries positions read in the partial document.
  const complete = (): Mapping | null => {
    if (cancelled || editor.isDestroyed) return null;
    cancel();
    if (editor.state.doc !== expected) {
      events.onDone(false);
      return null;
    }
    const whole = latexWholeDocument(editor.schema, plan.document);
    const nodes = (from: number, to: number) =>
      Fragment.from(Array.from({ length: to - from }, (_, index) => whole.child(from + index)));
    const transaction = editor.state.tr
      .insert(editor.state.doc.content.size, nodes(after, blocks.length))
      .insert(0, nodes(0, before))
      .setMeta(LATEX_VISUAL_LOADING, "done")
      .setMeta("addToHistory", false)
      .setMeta("preventUpdate", true);
    insert(transaction);
    events.onDone(true);
    return transaction.mapping;
  };
  return { cancel, complete };
}
