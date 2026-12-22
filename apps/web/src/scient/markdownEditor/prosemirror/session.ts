import {
  applyUserMarkdownSource,
  beginMarkdownSave,
  confirmMarkdownSave,
  createMarkdownDocumentSession,
  receiveExternalMarkdownSource,
  rebaseLocalMarkdownDraft,
  resolveMarkdownConflictWithDisk,
  resolveMarkdownConflictWithLocal,
  setMarkdownDocumentMode,
  type MarkdownDocumentMode,
  type MarkdownDocumentSession,
  type MarkdownSaveIntent,
  type MarkdownExternalUpdate,
  type MarkdownSourcePatch,
  createMarkdownSourceLedger,
  updateMarkdownSourceLedger,
} from "@scientfactory/scient-markdown";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import type { Transaction } from "prosemirror-state";
import { EditorState, NodeSelection, Selection, TextSelection } from "prosemirror-state";

import {
  createScientMarkdownProjection,
  createScientMarkdownProjectionFromLedger,
  parseScientMarkdownBlock,
  scientMarkdownDocument,
  scientMarkdownParseEnvironment,
  projectScientMarkdownSource,
  prepareScientMarkdownSource,
  discardScientMarkdownReferenceRefresh,
  refreshScientMarkdownReferences,
  sameScientMarkdownReferences,
  withProjectedDocument,
  type MarkdownParseEnvironment,
  type ScientMarkdownProjection,
} from "./projection";
import {
  inlineDocumentSelectionForSourceSelection,
  inlineSourceSelectionForDocumentSelection,
  type ScientInlineAnchorContext,
  type ScientInlineSelection,
} from "./inlineSourceAnchors";
import { selectionOutsideNode } from "./safeSelection";
import {
  buildScientMarkdownPlugins,
  scientMarkdownTransactionOriginKey,
  type ScientMarkdownExternalHistory,
  type ScientMarkdownTransactionOrigin,
} from "./plugins";
import { findScientMarkdownReferenceDefinition } from "./referenceLinks";
import { scientMarkdownParser } from "./schema";
import { scientMarkdownHistoryIntentKey, type ScientMarkdownHistoryIntent } from "./historyIntent";
import {
  applyScientSourceUpdate,
  buildScientSourceUpdateNodesNow,
  planScientSourceUpdate,
  sameBlockMeaning,
  type ScientMarkdownSourceState,
  type ScientSourceUpdatePlan,
  type ScientSourceUpdateResult,
} from "./sourceUpdate";
import {
  MarkdownLedgerCancelledError,
  MarkdownLedgerRefusedError,
  sharedMarkdownLedgerParser,
  type MarkdownLedgerParser,
} from "../parsing/markdownLedgerWorker";

export {
  scientMarkdownTransactionOriginKey,
  type ScientMarkdownTransactionOrigin,
} from "./plugins";

export interface ScientProseMirrorSessionOptions {
  /** Current local document bytes, including a restored optimistic draft. */
  readonly source: string;
  /** Disk revision paired with `authoritativeSource` (or `source` by default). */
  readonly revision: string;
  readonly authoritativeSource?: string;
  readonly mode?: MarkdownDocumentMode;
  readonly onWritebackRefusal?: (pending: ScientMarkdownPendingWriteback | null) => void;
  /**
   * The rich document changed the source. `change` gives the exact patches from the previous
   * draft and how the edit should enter a shared history.
   */
  readonly onUserSourceChange?: (
    source: string,
    intent: MarkdownSaveIntent | null,
    change: ScientUserSourceChange,
  ) => void;
  /** Routes undo/redo to a history outside ProseMirror (the paired Source view's). */
  readonly history?: ScientMarkdownExternalHistory | undefined;
  /** A projection of `source` prepared earlier (`prepareScientMarkdownProjection`). */
  readonly projection?: ScientMarkdownProjection | undefined;
  /** Parses whole documents for pending updates; the page's shared worker by default. */
  readonly ledgerParser?: MarkdownLedgerParser | undefined;
}

export interface ScientUserSourceChange {
  /** The draft the patches apply to. */
  readonly basedOnSource: string;
  readonly patches: ReadonlyArray<MarkdownSourcePatch>;
  /** From the transaction's `scientMarkdownHistoryIntentKey` meta; absent means typing. */
  readonly historyIntent: ScientMarkdownHistoryIntent | null;
  /** The transaction asked to stay out of history (`addToHistory: false`). */
  readonly addToHistory: boolean;
}

/** Ready to show: `apply` returns false when the editor changed since (nothing applied). */
export interface ScientReadySourceUpdate {
  readonly kind: "ready";
  readonly targetVersion: number;
  apply(): boolean;
}

/** The rich view cannot show this text (the parser refuses it); it stays editable as source. */
export interface ScientFailedSourceUpdate {
  readonly kind: "failed";
  readonly reason: string;
}

export type ScientSourceUpdateOutcome =
  | ScientReadySourceUpdate
  | ScientFailedSourceUpdate
  | { readonly kind: "cancelled" }
  | { readonly kind: "stale" };

export type ScientSourceUpdate =
  | ScientReadySourceUpdate
  | ScientFailedSourceUpdate
  /** `previousSource` is not what the rich view shows, or a refused rich edit is held. */
  | { readonly kind: "stale" }
  | {
      readonly kind: "pending";
      readonly targetVersion: number;
      /** Never rejects. */
      readonly ready: Promise<ScientSourceUpdateOutcome>;
      cancel(): void;
    };

/** Larger whole-document parses go to the worker, so input never waits on them. */
export const SYNC_FULL_PARSE_LENGTH = 16 * 1024;
const BUILD_SLICE_MS = 8;

const REFUSED_SOURCE_REASON =
  "Rendered view cannot show this text. It stays editable in Source; correct it there.";

/** How much block text an update builds anew: its cost on the main thread. */
function freshSourceLength(plan: ScientSourceUpdatePlan): number {
  let length = 0;
  for (const index of plan.fresh) length += plan.next.ledger.blocks[index]!.source.length;
  return length;
}

function sliceYielder(): () => Promise<void> | null {
  let sliceStart = performance.now();
  return () => {
    if (performance.now() - sliceStart < BUILD_SLICE_MS) return null;
    return new Promise<void>((resolve) =>
      setTimeout(() => {
        sliceStart = performance.now();
        resolve();
      }, 0),
    );
  };
}

/**
 * A projection of `source` for opening it in the rich view without a long main-thread task:
 * short texts at once; long ones parsed in the worker and built in short slices. Pass it as
 * `ScientProseMirrorSessionOptions.projection`. Rejects with `MarkdownLedgerRefusedError` when
 * the parser refuses the text (show it as source) and `MarkdownLedgerCancelledError` on abort.
 */
export async function prepareScientMarkdownProjection(
  source: string,
  options: { readonly signal?: AbortSignal; readonly ledgerParser?: MarkdownLedgerParser } = {},
): Promise<ScientMarkdownProjection> {
  const { signal } = options;
  if (source.length <= SYNC_FULL_PARSE_LENGTH) {
    if (signal?.aborted) throw new MarkdownLedgerCancelledError();
    try {
      return createScientMarkdownProjection(source);
    } catch (error) {
      throw new MarkdownLedgerRefusedError(error instanceof Error ? error.message : String(error));
    }
  }
  const parser = options.ledgerParser ?? sharedMarkdownLedgerParser();
  const ledger = await parser.parse(source, signal);
  const environment = scientMarkdownParseEnvironment(ledger.source, ledger);
  const pause = sliceYielder();
  const nodes: ProseMirrorNode[] = [];
  for (const block of ledger.blocks) {
    nodes.push(parseScientMarkdownBlock(block, environment));
    const waiting = pause();
    if (waiting) await waiting;
    if (signal?.aborted) throw new MarkdownLedgerCancelledError();
  }
  const document = scientMarkdownDocument(nodes);
  return { ledger, baselineDocument: document, document, parseEnvironment: environment };
}

function isSurrogatePairAt(text: string, index: number): boolean {
  const high = text.charCodeAt(index - 1);
  const low = text.charCodeAt(index);
  return high >= 0xd800 && high <= 0xdbff && low >= 0xdc00 && low <= 0xdfff;
}

/** One patch turning `before` into `after`, never splitting a surrogate pair or a CRLF. */
export function minimalSourcePatch(
  before: string,
  after: string,
  hint?: { readonly from: number; readonly beforeEnd: number; readonly afterEnd: number },
): MarkdownSourcePatch {
  let start = hint?.from ?? 0;
  const limit = Math.min(before.length, after.length);
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start += 1;
  let beforeEnd = before.length;
  let afterEnd = after.length;
  if (hint) {
    beforeEnd = Math.min(beforeEnd, hint.beforeEnd);
    afterEnd = Math.min(afterEnd, hint.afterEnd);
  }
  while (
    beforeEnd > start &&
    afterEnd > start &&
    before.charCodeAt(beforeEnd - 1) === after.charCodeAt(afterEnd - 1)
  ) {
    beforeEnd -= 1;
    afterEnd -= 1;
  }
  const unsafe = (text: string, index: number) =>
    index > 0 &&
    index < text.length &&
    (isSurrogatePairAt(text, index) || (text[index - 1] === "\r" && text[index] === "\n"));
  while (start > 0 && (unsafe(before, start) || unsafe(after, start))) start -= 1;
  while (
    (beforeEnd < before.length || afterEnd < after.length) &&
    (unsafe(before, beforeEnd) || unsafe(after, afterEnd))
  ) {
    beforeEnd += 1;
    afterEnd += 1;
  }
  return { start, end: beforeEnd, replacement: after.slice(start, afterEnd) };
}

export interface ScientMarkdownPendingWriteback {
  readonly message: string;
  readonly document: ProseMirrorNode;
  readonly proposedSource: string;
  readonly state: EditorState;
  readonly projection: ScientMarkdownProjection;
  readonly blockRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>;
  /** What the rich view showed before the first refused edit; `revertRefusedEdit` returns to it. */
  readonly accepted?: {
    readonly state: EditorState;
    readonly projection: ScientMarkdownProjection;
    readonly blockRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>;
  };
}

export type ScientExternalSourceResult = "adopted" | "conflict" | "unchanged" | "deferred";
export type ScientExternalConflictResolution = "disk" | "local";

function blockRanges(projection: ScientMarkdownProjection) {
  return projection.ledger.blocks.map((block) => ({
    from: block.start,
    to: block.end,
  }));
}

/**
 * ProseMirror selects a leading atom by default. In write mode, the first
 * printable key would then replace YAML/front matter, display math, or another
 * source island. Prefer the first ordinary text block while leaving documents
 * with no writable text block untouched.
 */
function safeInitialSelection(document: ProseMirrorNode): Selection {
  const selection = Selection.atStart(document);
  if (!(selection instanceof NodeSelection)) return selection;

  let textPosition: number | null = null;
  document.descendants((node, position) => {
    if (textPosition !== null) return false;
    if (node.isTextblock && node.type.name !== "code_block") {
      textPosition = position + 1;
      return false;
    }
    return true;
  });
  if (textPosition !== null) return TextSelection.create(document, textPosition);
  return selectionOutsideNode(document, selection.from, selection.node.nodeSize) ?? selection;
}

function createEditorState(
  document: ProseMirrorNode,
  plugins: EditorState["plugins"],
): EditorState {
  return EditorState.create({
    doc: document,
    plugins,
    selection: safeInitialSelection(document),
  });
}

function footnoteDefinitionLabels(document: ProseMirrorNode): ReadonlyMap<string, string> {
  const labels = new Map<string, string>();
  document.forEach((node) => {
    const sourceId = node.attrs.sourceId;
    if (
      node.type.name === "footnote_definition" &&
      typeof sourceId === "string" &&
      sourceId.length > 0
    ) {
      labels.set(sourceId, String(node.attrs.label));
    }
  });
  return labels;
}

/** Keep references and their definition rename in the same undoable transaction. */
function rebindRenamedFootnotes(
  transaction: Transaction,
  previousDocument: ProseMirrorNode,
): Transaction {
  if (!transaction.docChanged) return transaction;
  const previousLabels = footnoteDefinitionLabels(previousDocument);
  if (previousLabels.size === 0) return transaction;
  const renamedLabels = new Map<string, string>();
  transaction.doc.forEach((node) => {
    const sourceId = node.attrs.sourceId;
    if (
      node.type.name !== "footnote_definition" ||
      typeof sourceId !== "string" ||
      sourceId.length === 0
    ) {
      return;
    }
    const previous = previousLabels.get(sourceId);
    const next = String(node.attrs.label);
    if (previous !== undefined && previous !== next && next.length > 0) {
      renamedLabels.set(previous, next);
    }
  });
  if (renamedLabels.size === 0) return transaction;

  const references: Array<{ readonly position: number; readonly label: string }> = [];
  transaction.doc.descendants((node, position) => {
    if (node.type.name !== "footnote_reference") return true;
    const label = renamedLabels.get(String(node.attrs.label));
    if (label !== undefined) references.push({ position, label });
    return false;
  });
  for (const reference of references) {
    const node = transaction.doc.nodeAt(reference.position);
    if (!node) continue;
    transaction.setNodeMarkup(reference.position, undefined, {
      ...node.attrs,
      label: reference.label,
    });
  }
  return transaction;
}

function sameTextTree(before: ProseMirrorNode, after: ProseMirrorNode): boolean {
  if (
    before.type !== after.type ||
    before.text !== after.text ||
    before.childCount !== after.childCount
  )
    return false;
  for (let i = 0; i < before.childCount; i += 1) {
    if (!sameTextTree(before.child(i), after.child(i))) return false;
  }
  return true;
}

/** Attribute/mark rebinding must not delete text, its selection, or its undo mappings. */
function rebindNodeMarkup(
  transaction: Transaction,
  before: ProseMirrorNode,
  after: ProseMirrorNode,
  position: number,
): void {
  if (!before.sameMarkup(after)) {
    if (before.isText) {
      transaction.removeMark(position, position + before.nodeSize);
      for (const mark of after.marks)
        transaction.addMark(position, position + before.nodeSize, mark);
    } else {
      for (const [name, value] of Object.entries(after.attrs)) {
        if (before.attrs[name] !== value) transaction.setNodeAttribute(position, name, value);
      }
      for (const mark of before.marks) {
        if (!mark.isInSet(after.marks)) transaction.removeNodeMark(position, mark);
      }
      for (const mark of after.marks) {
        if (!mark.isInSet(before.marks)) transaction.addNodeMark(position, mark);
      }
    }
  }
  before.forEach((child, offset, index) =>
    rebindNodeMarkup(transaction, child, after.child(index), position + 1 + offset),
  );
}

/**
 * Framework-neutral ProseMirror session. A later React adapter owns one
 * persistent EditorView and delegates every transaction here.
 */
export class ScientProseMirrorSession {
  private projection: ScientMarkdownProjection;
  private pending: ScientMarkdownPendingWriteback | null = null;
  private documentSession: MarkdownDocumentSession;
  private editorState: EditorState;
  private projectedBlockRanges: ReadonlyArray<{ readonly from: number; readonly to: number }>;

  private sourceState: ScientMarkdownSourceState;
  private pendingUpdate: { readonly cancel: () => void } | null = null;
  /** The last whole parse in the worker. Still that text's ledger after the editor moves on. */
  private parsedTarget: ScientMarkdownSourceState["ledger"] | null = null;
  /** At most one partially built target, even when new edits keep interrupting a long build. */
  private parsedNodes: {
    readonly ledger: ScientMarkdownSourceState["ledger"];
    readonly environment: MarkdownParseEnvironment;
    readonly nodes: Map<number, ProseMirrorNode>;
  } | null = null;

  constructor(private readonly options: ScientProseMirrorSessionOptions) {
    this.projection =
      options.projection?.ledger.source === options.source
        ? options.projection
        : createScientMarkdownProjection(options.source);
    this.projectedBlockRanges = blockRanges(this.projection);
    this.sourceState = {
      ledger: this.projection.ledger,
      environment: this.projection.parseEnvironment,
    };
    this.documentSession = createMarkdownDocumentSession({
      source: options.authoritativeSource ?? options.source,
      revision: options.revision,
      draftSource: options.source,
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    });
    this.editorState = createEditorState(this.projection.document, [
      ...buildScientMarkdownPlugins(options.history ? { history: options.history } : {}),
    ]);
  }

  get pendingWriteback(): ScientMarkdownPendingWriteback | null {
    return this.pending;
  }

  restorePendingWriteback(pending: ScientMarkdownPendingWriteback): EditorState {
    this.pending = pending;
    this.editorState = pending.state;
    this.projection = withProjectedDocument(pending.projection, pending.document);
    this.projectedBlockRanges = pending.blockRanges;
    return this.editorState;
  }

  /**
   * Take back the held refused edits: the rich view shows the accepted text again, as it was
   * before the first of them (an undo while Rendered holds an edit it cannot write). The caller
   * shows `state`. False when nothing is held or the held edit has no accepted state.
   */
  revertRefusedEdit(): boolean {
    const accepted = this.pending?.accepted;
    if (!accepted) return false;
    this.cancelPendingUpdate();
    this.editorState = accepted.state;
    this.projection = accepted.projection;
    this.projectedBlockRanges = accepted.blockRanges;
    this.setPendingWriteback(null);
    return true;
  }

  private setPendingWriteback(pending: ScientMarkdownPendingWriteback | null): void {
    if (this.pending === null && pending === null) return;
    this.pending = pending;
    this.options.onWritebackRefusal?.(pending);
  }

  get state(): EditorState {
    return this.editorState;
  }

  get session(): MarkdownDocumentSession {
    return this.documentSession;
  }

  referenceDefinitionForLabel(label: string) {
    return findScientMarkdownReferenceDefinition(
      scientMarkdownParser.tokenizer,
      this.documentSession.draftSource,
      label,
    );
  }

  sourceOffsetForDocumentPosition(position: number): number | null {
    if (this.pending) return null;
    let matchedIndex = -1;
    this.editorState.doc.forEach((node, offset, index) => {
      if (matchedIndex < 0 && position >= offset && position <= offset + node.nodeSize) {
        matchedIndex = index;
      }
    });
    return matchedIndex < 0 ? null : (this.projectedBlockRanges[matchedIndex]?.from ?? null);
  }

  /** The source state of the current draft; kept for later updates when nothing is unsure. */
  private currentSourceState(): ScientMarkdownSourceState | null {
    const caught = this.sourceStateFor(this.documentSession.draftSource);
    if (!caught) return null;
    if (!caught.touched) this.sourceState = caught.state;
    return caught.state;
  }

  private anchorContext(): ScientInlineAnchorContext {
    return {
      document: this.editorState.doc,
      source: this.documentSession.draftSource,
      blockRanges: this.projectedBlockRanges,
      ledger: this.currentSourceState()?.ledger ?? null,
      definitionsLedger: this.projection.ledger,
    };
  }

  /**
   * The source selection showing a rich selection: exact inside text, hidden syntax at the
   * ends left outside (`inlineSourceAnchors.ts`). The block-granular offset methods stay for
   * navigation. Null while a refused rich edit is held.
   */
  sourceSelectionForDocumentSelection(anchor: number, head: number): ScientInlineSelection | null {
    if (this.pending) return null;
    return inlineSourceSelectionForDocumentSelection(this.anchorContext(), anchor, head);
  }

  /** The rich selection showing a source selection; exact inside text. */
  documentSelectionForSourceSelection(anchor: number, head: number): ScientInlineSelection | null {
    if (this.pending) return null;
    return inlineDocumentSelectionForSourceSelection(this.anchorContext(), anchor, head);
  }

  /** Current projected source, including unsaved structural edits. Read-only. */
  sourceRangeForDocumentRange(from: number, to: number): { from: number; to: number } | null {
    if (this.pending) return null;
    if (
      !Number.isSafeInteger(from) ||
      !Number.isSafeInteger(to) ||
      from < 0 ||
      to > this.editorState.doc.content.size ||
      from >= to
    )
      return null;
    let first: number | undefined;
    let last: number | undefined;
    this.editorState.doc.forEach((node, offset, index) => {
      if (from >= offset + node.nodeSize || to <= offset) return;
      const range = this.projectedBlockRanges[index];
      if (!range) return;
      first ??= range.from;
      last = range.to;
    });
    return first === undefined || last === undefined ? null : { from: first, to: last };
  }

  documentPositionForSourceOffset(sourceOffset: number): number | null {
    if (this.pending) return null;
    if (this.projectedBlockRanges.length === 0) return null;
    const clamped = Math.min(Math.max(0, sourceOffset), this.documentSession.draftSource.length);
    let matchedIndex = this.projectedBlockRanges.findIndex(
      // Ledger ranges include trailing trivia up to the next block's start.
      // That shared boundary belongs to the next block; EOF falls back below.
      (range) => clamped >= range.from && clamped < range.to,
    );
    if (matchedIndex < 0) {
      matchedIndex = this.projectedBlockRanges.findIndex((range) => clamped < range.from);
      if (matchedIndex < 0) matchedIndex = this.projectedBlockRanges.length - 1;
    }
    let documentPosition = 0;
    for (let index = 0; index < matchedIndex; index += 1) {
      const child = this.editorState.doc.child(index);
      documentPosition += child.nodeSize;
    }
    return documentPosition;
  }

  /**
   * The ledger of `source`, brought up to date from the last known one by a window parse.
   * Null when that needs a whole parse. `touched`: the catch-up may have changed a definition.
   */
  private sourceStateFor(
    source: string,
  ): { readonly state: ScientMarkdownSourceState; readonly touched: boolean } | null {
    const known = this.sourceState;
    if (known.ledger.source === source) return { state: known, touched: false };
    const update = updateMarkdownSourceLedger(
      known.ledger,
      [minimalSourcePatch(known.ledger.source, source)],
      source,
    );
    if (update.status !== "incremental") return null;
    const { from, removed, inserted } = update.change;
    const touched =
      known.ledger.blocks
        .slice(from, from + removed)
        .some((block) => block.source.includes("]:")) ||
      update.ledger.blocks
        .slice(from, from + inserted)
        .some((block) => block.source.includes("]:"));
    return { state: { ledger: update.ledger, environment: known.environment }, touched };
  }

  /** The rich document shows `source` again, as a fresh projection would; nothing kept. */
  private freshResult(source: string): ScientSourceUpdateResult {
    const projection = createScientMarkdownProjection(source);
    return {
      state: createEditorState(projection.document, this.editorState.plugins),
      projection,
      blockRanges: blockRanges(projection),
      sourceState: { ledger: projection.ledger, environment: projection.parseEnvironment },
    };
  }

  /**
   * Bring the rich document from `previousSource` (what it shows) to `source` now, keeping
   * unchanged blocks. Throws when the parser refuses `source`.
   */
  private updateNow(
    previousSource: string,
    source: string,
    patches?: ReadonlyArray<MarkdownSourcePatch>,
  ): ScientSourceUpdateResult {
    const before = this.editorState;
    const changes = patches ?? [minimalSourcePatch(previousSource, source)];
    const caught = this.sourceStateFor(previousSource);
    if (caught) {
      const update = updateMarkdownSourceLedger(caught.state.ledger, changes, source);
      if (update.status === "incremental") {
        const plan = planScientSourceUpdate({
          document: before.doc,
          ranges: this.projectedBlockRanges,
          previous: caught.state,
          nextLedger: update.ledger,
          patches: changes,
          change: update.change,
          definitionsTouched: caught.touched,
        });
        const result = applyScientSourceUpdate(before, plan, buildScientSourceUpdateNodesNow(plan));
        if (result) return result;
      }
    }
    const nextLedger = createMarkdownSourceLedger(source);
    let previous = caught?.state ?? null;
    if (previous === null && this.projection.ledger.source === previousSource) {
      previous = { ledger: this.projection.ledger, environment: this.projection.parseEnvironment };
    }
    if (previous === null) {
      try {
        previous = {
          ledger: createMarkdownSourceLedger(previousSource),
          environment: this.projection.parseEnvironment,
        };
      } catch {
        previous = null;
      }
    }
    if (previous) {
      const plan = planScientSourceUpdate({
        document: before.doc,
        ranges: this.projectedBlockRanges,
        previous,
        nextLedger,
        patches: changes,
        definitionsTouched: true,
      });
      const result = applyScientSourceUpdate(before, plan, buildScientSourceUpdateNodesNow(plan));
      if (result) return result;
    }
    return this.freshResult(source);
  }

  private adopt(result: ScientSourceUpdateResult, resetHistory = false): EditorState {
    // A pending update is not cancelled: it comes back stale, and its whole parse is kept.
    this.projection = result.projection;
    this.projectedBlockRanges = result.blockRanges;
    this.sourceState = result.sourceState;
    // A fresh state drops undo history; the unchanged nodes are still the same objects, so the
    // view keeps their DOM and node views.
    this.editorState = resetHistory
      ? createEditorState(result.state.doc, this.editorState.plugins)
      : result.state;
    return this.editorState;
  }

  /** Show `source` (after `previousSource`), keeping unchanged blocks; throws when refused. */
  private reproject(previousSource: string, source: string, resetHistory = false): EditorState {
    return this.adopt(this.updateNow(previousSource, source), resetHistory);
  }

  /** `source`'s ledger from the last whole parse, caught up by a window parse if it is behind. */
  private parsedLedgerFor(source: string): ScientMarkdownSourceState["ledger"] | null {
    const parsed = this.parsedTarget;
    if (parsed === null) return null;
    if (parsed.source === source) return parsed;
    try {
      const update = updateMarkdownSourceLedger(
        parsed,
        [minimalSourcePatch(parsed.source, source)],
        source,
      );
      return update.status === "incremental" ? update.ledger : null;
    } catch {
      return null;
    }
  }

  private cancelPendingUpdate(): void {
    const pending = this.pendingUpdate;
    this.pendingUpdate = null;
    pending?.cancel();
  }

  /**
   * Prepare without changing the editor. Small edits resolve now, large parses in the worker.
   * A newer prepare cancels it; a document edit (not a selection change) makes it stale, but the
   * whole parse is kept for the next prepare. Check `apply()` before handing input to Rendered,
   * and keep Source editable when the parser refuses the text.
   */
  prepareSourceUpdate(update: MarkdownExternalUpdate): ScientSourceUpdate {
    if (this.pending || this.documentSession.draftSource !== update.previousSource) {
      return { kind: "stale" };
    }
    const before = this.editorState;
    const targetVersion = update.editVersion;
    /** `rebuild`: the same change on a state whose selection, not document, moved since. */
    const ready = (
      result: ScientSourceUpdateResult,
      rebuild?: (state: EditorState) => ScientSourceUpdateResult | null,
    ): ScientReadySourceUpdate => ({
      kind: "ready",
      targetVersion,
      apply: () => {
        const current = this.editorState;
        if (
          current.doc !== before.doc ||
          this.pending ||
          this.documentSession.draftSource !== update.previousSource
        )
          return false;
        const applied = current === before ? result : rebuild?.(current);
        if (!applied) return false;
        this.adopt(applied);
        this.parsedTarget = null;
        this.parsedNodes = null;
        this.documentSession = {
          ...this.documentSession,
          draftSource: update.source,
          editVersion: update.editVersion,
        };
        return true;
      },
    });
    const failed = (error: unknown): ScientFailedSourceUpdate => {
      console.warn("Scient Markdown cannot show this source in Rendered view:", error);
      return { kind: "failed", reason: REFUSED_SOURCE_REASON };
    };

    // Bounded edits: a window parse, synchronously.
    const caught = this.sourceStateFor(update.previousSource);
    if (caught) {
      const incremental = updateMarkdownSourceLedger(
        caught.state.ledger,
        update.patches,
        update.source,
      );
      if (incremental.status === "incremental") {
        try {
          const plan = planScientSourceUpdate({
            document: before.doc,
            ranges: this.projectedBlockRanges,
            previous: caught.state,
            nextLedger: incremental.ledger,
            patches: update.patches,
            change: incremental.change,
            definitionsTouched: caught.touched,
          });
          // A small edit to a definition can still change links throughout the document.
          if (freshSourceLength(plan) > SYNC_FULL_PARSE_LENGTH) {
            return this.prepareLater(targetVersion, failed, (signal) =>
              this.builtInSlices(before, plan, signal, ready),
            );
          }
          const result = applyScientSourceUpdate(
            before,
            plan,
            buildScientSourceUpdateNodesNow(plan),
          );
          if (result) return ready(result);
        } catch (error) {
          return failed(error);
        }
      }
    }
    // Whole-parsed already (a parse the editor outdated): only the blocks are built, now.
    const parsed = this.parsedLedgerFor(update.source);
    const shown =
      caught?.state ??
      (this.projection.ledger.source === update.previousSource
        ? { ledger: this.projection.ledger, environment: this.projection.parseEnvironment }
        : null);
    if (parsed && shown) {
      let plan: ScientSourceUpdatePlan;
      try {
        plan = planScientSourceUpdate({
          document: before.doc,
          ranges: this.projectedBlockRanges,
          previous: shown,
          nextLedger: parsed,
          patches: update.patches,
          definitionsTouched: true,
        });
      } catch (error) {
        return failed(error);
      }
      // A long build goes in slices. Each round keeps the nodes it built, so a writer who keeps
      // typing only makes the next round build what is still missing.
      if (freshSourceLength(plan) > SYNC_FULL_PARSE_LENGTH) {
        return this.prepareLater(targetVersion, failed, (signal) =>
          this.builtInSlices(before, plan, signal, ready),
        );
      }
      try {
        const result = applyScientSourceUpdate(before, plan, buildScientSourceUpdateNodesNow(plan));
        return ready(result ?? this.freshResultFromLedger(parsed));
      } catch (error) {
        return failed(error);
      }
    }
    if (
      update.source.length <= SYNC_FULL_PARSE_LENGTH &&
      (caught !== null || update.previousSource.length <= SYNC_FULL_PARSE_LENGTH)
    ) {
      try {
        return ready(this.updateNow(update.previousSource, update.source, update.patches));
      } catch (error) {
        return failed(error);
      }
    }

    // A whole parse of a long text: off the main thread, then build the new blocks in slices.
    const parser = this.options.ledgerParser ?? sharedMarkdownLedgerParser();
    return this.prepareLater(targetVersion, failed, async (signal) => {
      const previousLedger =
        shown?.ledger ?? (await parser.parse(update.previousSource, signal).catch(() => null));
      const nextLedger = parsed ?? (await parser.parse(update.source, signal));
      if (signal.aborted) return { kind: "cancelled" };
      this.parsedTarget = nextLedger;
      this.parsedNodes = null;
      if (this.editorState.doc !== before.doc) return { kind: "stale" };
      if (!previousLedger) {
        return ready(this.freshResultFromLedger(nextLedger));
      }
      const plan = planScientSourceUpdate({
        document: before.doc,
        ranges: this.projectedBlockRanges,
        previous: {
          ledger: previousLedger,
          environment: caught?.state.environment ?? this.projection.parseEnvironment,
        },
        nextLedger,
        patches: update.patches,
        definitionsTouched: true,
      });
      return this.builtInSlices(before, plan, signal, ready);
    });
  }

  /**
   * A prepare that finishes later. It replaces an earlier one; a prepare ready now leaves that
   * alone (its apply outdates it).
   */
  private prepareLater(
    targetVersion: number,
    failed: (error: unknown) => ScientFailedSourceUpdate,
    run: (signal: AbortSignal) => Promise<ScientSourceUpdateOutcome>,
  ): ScientSourceUpdate {
    this.cancelPendingUpdate();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const outcome = (async (): Promise<ScientSourceUpdateOutcome> => {
      try {
        return await run(controller.signal);
      } catch (error) {
        if (error instanceof MarkdownLedgerCancelledError || controller.signal.aborted) {
          return { kind: "cancelled" };
        }
        return failed(error);
      } finally {
        if (this.pendingUpdate?.cancel === cancel) this.pendingUpdate = null;
      }
    })();
    this.pendingUpdate = { cancel };
    return { kind: "pending", targetVersion, ready: outcome, cancel };
  }

  /**
   * Builds a planned update's new blocks in short slices, keeping each node for the parsed
   * target. A cancel or a document edit stops it at the next slice.
   */
  private async builtInSlices(
    before: EditorState,
    plan: ScientSourceUpdatePlan,
    signal: AbortSignal,
    ready: (
      result: ScientSourceUpdateResult,
      rebuild?: (state: EditorState) => ScientSourceUpdateResult | null,
    ) => ScientReadySourceUpdate,
  ): Promise<ScientSourceUpdateOutcome> {
    const { environment, ledger } = plan.next;
    const kept = this.parsedNodes;
    const nodes = new Map<number, ProseMirrorNode>();
    if (kept && sameScientMarkdownReferences(kept.environment, environment)) {
      for (const index of plan.fresh) {
        const node = kept.nodes.get(index);
        if (node && sameBlockMeaning(kept.ledger.blocks[index]!, ledger.blocks[index]!)) {
          nodes.set(index, node);
        }
      }
    }
    this.parsedNodes = { ledger, environment, nodes };
    const pause = sliceYielder();
    for (const index of plan.fresh) {
      // Rechecking the cached prefix must never consume every slice before any new work.
      if (nodes.has(index)) continue;
      nodes.set(index, parseScientMarkdownBlock(ledger.blocks[index]!, environment));
      const waiting = pause();
      if (waiting) {
        await waiting;
        if (signal.aborted) return { kind: "cancelled" };
        if (this.editorState.doc !== before.doc) return { kind: "stale" };
      }
    }
    if (signal.aborted) return { kind: "cancelled" };
    if (this.editorState.doc !== before.doc) return { kind: "stale" };
    const result = applyScientSourceUpdate(before, plan, nodes);
    if (result === null) return ready(this.freshResultFromLedger(plan.next.ledger));
    return ready(result, (state) => applyScientSourceUpdate(state, plan, nodes));
  }

  private freshResultFromLedger(
    ledger: ScientMarkdownSourceState["ledger"],
  ): ScientSourceUpdateResult {
    const projection = createScientMarkdownProjectionFromLedger(ledger);
    return {
      state: createEditorState(projection.document, this.editorState.plugins),
      projection,
      blockRanges: blockRanges(projection),
      sourceState: { ledger, environment: projection.parseEnvironment },
    };
  }

  setMode(mode: MarkdownDocumentMode): void {
    this.documentSession = setMarkdownDocumentMode(this.documentSession, mode);
  }

  replaceUserSource(source: string): EditorState {
    if (this.pending) return this.editorState;
    const previousSource = this.documentSession.draftSource;
    const nextSession = applyUserMarkdownSource(this.documentSession, source);
    if (nextSession === this.documentSession) return this.editorState;
    this.reproject(previousSource, source);
    this.documentSession = nextSession;
    const intent = beginMarkdownSave(nextSession);
    this.options.onUserSourceChange?.(source, intent, {
      basedOnSource: previousSource,
      patches: [minimalSourcePatch(previousSource, source)],
      historyIntent: null,
      addToHistory: true,
    });
    return this.editorState;
  }

  confirmSave(intent: MarkdownSaveIntent, revision: string): void {
    const nextSession = confirmMarkdownSave(this.documentSession, intent, revision);
    if (nextSession === this.documentSession) return;
    this.documentSession = nextSession;
    // Persistence changes the CAS baseline, not the projection's source
    // identities. Keep the ledger paired with the document it actually parsed;
    // this also preserves undo history and newer in-flight edits.
  }

  synchronizePersistence(snapshot: MarkdownDocumentSession): boolean {
    const previousSource = this.documentSession.draftSource;
    const sourceChanged = snapshot.draftSource !== previousSource;
    if (this.pending && sourceChanged) return false;
    if (sourceChanged) this.reproject(previousSource, snapshot.draftSource);
    this.documentSession = { ...snapshot, mode: this.documentSession.mode };
    return sourceChanged;
  }

  /** A save intent for the current draft against the current baseline revision. */
  createSaveIntent(): MarkdownSaveIntent | null {
    if (this.pending) return null;
    return beginMarkdownSave(this.documentSession);
  }

  receiveExternalSource(input: {
    readonly source: string;
    readonly revision: string;
  }): ScientExternalSourceResult {
    if (
      input.source === this.documentSession.baselineSource &&
      input.revision === this.documentSession.baselineRevision
    ) {
      return "unchanged";
    }
    if (this.pending) return "deferred";
    const previousDraft = this.documentSession.draftSource;
    const nextSession = receiveExternalMarkdownSource(this.documentSession, input);
    this.documentSession = nextSession;
    if (nextSession.conflict !== null) return "conflict";
    if (nextSession.draftSource === previousDraft) return "unchanged";

    this.reproject(previousDraft, nextSession.draftSource);
    return "adopted";
  }

  resolveExternalConflict(resolution: ScientExternalConflictResolution): EditorState {
    if (this.pending) return this.editorState;
    if (this.documentSession.conflict === null) return this.editorState;
    const previousSource = this.documentSession.draftSource;
    this.documentSession =
      resolution === "disk"
        ? resolveMarkdownConflictWithDisk(this.documentSession)
        : resolveMarkdownConflictWithLocal(this.documentSession);
    if (resolution === "local") return this.editorState;
    // Local edits were given up: undo must not bring them back.
    return this.reproject(previousSource, this.documentSession.draftSource, true);
  }

  /** Keep the current document while adopting a host-provided disk snapshot as its CAS baseline. */
  rebaseLocalChanges(input: { readonly source: string; readonly revision: string }): EditorState {
    if (this.pending) return this.editorState;
    this.documentSession = rebaseLocalMarkdownDraft(this.documentSession, input);
    return this.editorState;
  }

  /** Discard is valid even when disk has not changed and no conflict object exists. */
  discardLocalChanges(input: { readonly source: string; readonly revision: string }): EditorState {
    const previousSource = this.documentSession.draftSource;
    this.setPendingWriteback(null);
    this.documentSession = {
      ...this.documentSession,
      baselineSource: input.source,
      baselineRevision: input.revision,
      draftSource: input.source,
      editVersion: this.documentSession.editVersion + 1,
      conflict: null,
    };
    // A held refused edit is not what the rich document's ranges describe; start from the source.
    return this.reproject(previousSource, input.source, true);
  }

  /**
   * Applies an editor transaction and writes accepted user edits back to the source. If anything
   * throws, the session is restored to where it was before the call and the error rethrown, so the
   * view, which keeps its own state on a throw, and the session still describe one document.
   */
  applyTransaction(transaction: Transaction, origin: ScientMarkdownTransactionOrigin): EditorState {
    const editorState = this.editorState;
    const projection = this.projection;
    const projectedBlockRanges = this.projectedBlockRanges;
    const documentSession = this.documentSession;
    const pending = this.pending;
    try {
      return this.applyTransactionToSession(transaction, origin);
    } catch (error) {
      this.editorState = editorState;
      this.projection = projection;
      this.projectedBlockRanges = projectedBlockRanges;
      this.documentSession = documentSession;
      if (this.pending !== pending) {
        this.pending = pending;
        try {
          this.options.onWritebackRefusal?.(pending);
        } catch (notifyError) {
          console.error("Scient Markdown onWritebackRefusal error:", notifyError);
        }
      }
      throw error;
    }
  }

  private applyTransactionToSession(
    transaction: Transaction,
    origin: ScientMarkdownTransactionOrigin,
  ): EditorState {
    if (origin === "user") transaction = rebindRenamedFootnotes(transaction, this.editorState.doc);
    transaction.setMeta(scientMarkdownTransactionOriginKey, origin);
    const acceptedState = this.editorState;
    const acceptedRanges = this.projectedBlockRanges;
    const applied = this.editorState.applyTransaction(transaction);
    let nextState = applied.state;
    const inputState = nextState;
    const previousProjection = this.projection;
    let candidateProjection = withProjectedDocument(previousProjection, nextState.doc);
    this.editorState = nextState;
    this.projection = candidateProjection;

    if (
      origin !== "user" ||
      !applied.transactions.some((appliedTransaction) => appliedTransaction.docChanged)
    ) {
      if (this.pending)
        this.setPendingWriteback({ ...this.pending, state: nextState, document: nextState.doc });
      return nextState;
    }
    const projected = projectScientMarkdownSource(this.projection, nextState.doc);
    const references = refreshScientMarkdownReferences(this.projection, projected);
    if (references) {
      const refresh = nextState.tr.setMeta("addToHistory", false);
      for (const replacement of references.replacements) {
        const from = refresh.mapping.map(replacement.from);
        const before = refresh.doc.nodeAt(from)!;
        const after = replacement.node;
        if (sameTextTree(before, after)) rebindNodeMarkup(refresh, before, after, from);
        else if (before.sameMarkup(after)) {
          // Removing/adding a definition can reveal/hide reference delimiters.
          // Replace only the changed inline range, not the containing block.
          const start = before.content.findDiffStart(after.content);
          const end = before.content.findDiffEnd(after.content);
          if (start !== null && end) {
            const overlap = Math.max(0, start - Math.min(end.a, end.b));
            refresh.replaceWith(
              from + 1 + start,
              from + 1 + end.a + overlap,
              after.content.cut(start, end.b + overlap),
            );
          }
        } else refresh.replaceWith(from, refresh.mapping.map(replacement.to), after);
      }
      if (refresh.docChanged) nextState = nextState.applyTransaction(refresh).state;
      this.editorState = nextState;
      candidateProjection = withProjectedDocument(references.projection, nextState.doc);
    }
    const prepared = prepareScientMarkdownSource(candidateProjection, nextState.doc, projected);
    if (prepared.status === "refused") {
      discardScientMarkdownReferenceRefresh(previousProjection);
      this.editorState = inputState;
      this.projection = withProjectedDocument(previousProjection, inputState.doc);
      this.setPendingWriteback({
        message: prepared.reason,
        document: inputState.doc,
        proposedSource: prepared.proposedSource,
        state: inputState,
        projection: this.projection,
        blockRanges: this.projectedBlockRanges,
        accepted: this.pending?.accepted ?? {
          state: acceptedState,
          projection: previousProjection,
          blockRanges: acceptedRanges,
        },
      });
      return inputState;
    }
    this.editorState = nextState;
    this.projection = candidateProjection;
    this.setPendingWriteback(null);
    const source = projected.source;
    this.projectedBlockRanges = projected.blockRanges;
    const basedOnSource = this.documentSession.draftSource;
    const nextSession = applyUserMarkdownSource(this.documentSession, source);
    if (nextSession === this.documentSession) return nextState;
    this.documentSession = nextSession;
    const intent = beginMarkdownSave(nextSession);
    try {
      this.options.onUserSourceChange?.(source, intent, {
        basedOnSource,
        patches: [minimalSourcePatch(basedOnSource, source)],
        historyIntent: transaction.getMeta(scientMarkdownHistoryIntentKey) ?? null,
        addToHistory: transaction.getMeta("addToHistory") !== false,
      });
    } catch (error) {
      console.error("Scient Markdown onUserSourceChange error:", error);
    }
    return nextState;
  }
}
