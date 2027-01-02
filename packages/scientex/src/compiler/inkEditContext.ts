import { type InkContext } from "./inkProse";
import { type InkPoint } from "../display";
import {
  type LatexEditorSourceSnapshot,
  type LatexSourceEdit,
  type LatexVisualEditOutcome,
  type LatexVisualEditRequest,
} from "../latexSourceEditPlan";
import { type LatexVisualDocument } from "../latexVisualDocument";
import { type Entry } from "./inkProjection";
import type { BoundChange } from "./inkStructuralHistory";

export interface SourceOwner {
  documentId: string;
  path: string;
  editVersion: number;
  files?: readonly { documentId: string; path: string; editVersion: number; contents: string }[];
}
export interface SourceSessionHistory {
  readonly ownsHistory: boolean;
  historyState(): { generation: number };
  take(
    previous: SourceOwner,
    next: SourceOwner,
    before: string | null | undefined,
    after: string | null | undefined,
    projectedBefore: string,
    projectedAfter: string,
  ): { readonly inverse: LatexSourceEdit | null } | null;
}
export interface VisualProjectSource {
  /** Physical files in this same immutable projection, for rebinding saved history. */
  readonly files?:
    | ReadonlyMap<
        string,
        {
          contents: string;
          truncated: boolean;
          owner?: { documentId: string; editVersion: number };
        }
      >
    | undefined;
  readonly editorSnapshot: LatexEditorSourceSnapshot;
  map(range: { snapshotId: string; assembled: { from: number; to: number } }): {
    physical: {
      path: string;
      revision: string;
      owner?: { documentId: string; editVersion: number } | null | undefined;
      from: number;
      occurrence?: number | undefined;
      normalizeInsertion?: (text: string) => string;
    };
  } | null;
}

export type Owner = {
  /** The host can commit a selection to several physical owners and return their inverses. */
  projectSelection?: boolean;
  history?: SourceSessionHistory | undefined;
  identity?: SourceOwner | undefined;
  read?: (() => VisualProjectSource | null) | undefined;
  write: (request: LatexVisualEditRequest) => LatexVisualEditOutcome;
  reveal: (offset: number) => void;
};
export type Slice = {
  items: Entry[];
  point: InkPoint;
  /** Newly authored prefix of the final gap. The rest can belong to another file. */
  trailing?: string;
};
export type Step = {
  at: number;
  before: Slice;
  after: Slice;
  // Surviving edges of an explicit selection, before diff minimization.
  selection?: { prefix: number; suffix: number };
  // The host supplies a new inverse on each accepted edit, undo and redo.
  inverse?: BoundChange | undefined;
  fieldRange?: { from: number; beforeEnd: number; afterEnd: number };
};
export function plain(item: Entry) {
  const f = item.view.fields;
  return item.view.paragraph && f.length === 1 && !f[0]!.math && item.source === f[0]!.text;
}

export function canSplitRawProse(item: Entry, p: InkPoint) {
  const field = item.view.fields[p.field];
  return (
    (item.block.node.type === "latexRawBlock" ||
      item.block.node.attrs?.layout?.kind === "contentGroup") &&
    !!item.view.richParagraph &&
    !item.view.generatedInvocation &&
    !!field &&
    !field.math &&
    p.caret > 0 &&
    p.caret < field.text.length
  );
}

export interface EditContext {
  joinRawProse(index: number): boolean;
  splitRawProse(point: InkPoint): boolean;
  readonly blocks: Entry[];
  readonly doc: LatexVisualDocument;
  lineEnd(index: number): string;
  normalizeInsertion(index: number, text: string): string;
  readonly owner: Owner;
  readonly snapshot: LatexEditorSourceSnapshot;
  readonly revision: number;
  readonly stale: boolean;
  readonly context: InkContext;
  start(i: number): number;
  compile(
    current: Entry,
    value: string,
    literal?: boolean,
    gap?: string,
    allowTypeChange?: boolean,
  ): Entry | null;
  compileFresh(value: string, gap: string, idSuffix: string): Entry | null;
  commit(
    step: Step,
    range?: { from: number; to: number; text: string },
    typingGroup?: object,
  ): boolean;
  insertBlocksAt(
    i: number,
    p: InkPoint,
    inserted: Entry[],
    focusBlockOffset: number,
    focusField?: number,
  ): boolean;
}

export interface EditTarget {
  i: number;
  k: number;
  current: Entry;
  field: Entry["view"]["fields"][number];
  p: InkPoint;
  end: number;
  before: Slice;
}

export function editTarget(blocks: readonly Entry[], p: InkPoint, end: number): EditTarget | null {
  const i = p.block,
    k = p.field,
    current = blocks[i],
    field = current?.view.fields[k];
  if (
    !current ||
    current.title ||
    !field ||
    field.address ||
    !Number.isInteger(p.caret) ||
    p.caret < 0 ||
    p.caret > field.text.length ||
    !Number.isInteger(end) ||
    end < p.caret ||
    end > field.text.length
  )
    return null;
  const before = { point: { ...p }, items: [current] };

  return { i, k, current, field, p, end, before };
}
