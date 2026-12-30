import { isHistoryTransaction } from "prosemirror-history";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "prosemirror-view";

import { markdownTextMatches } from "../searchText";

export interface ScientMarkdownSearchMatch {
  readonly from: number;
  readonly to: number;
}

export interface ScientMarkdownSearchState {
  readonly activeIndex: number;
  readonly caseSensitive: boolean;
  readonly decorations: DecorationSet;
  readonly matches: ReadonlyArray<ScientMarkdownSearchMatch>;
  readonly query: string;
  /** What a single replace takes, shown active: the first match from where the search goes on. */
  readonly target: ScientMarkdownSearchMatch | null;
  readonly wholeWord: boolean;
}

type SearchMeta =
  | {
      readonly action: "configure";
      readonly query: string;
      readonly caseSensitive: boolean;
      readonly wholeWord: boolean;
    }
  | { readonly action: "navigate"; readonly direction: -1 | 1 }
  | { readonly action: "replaced"; readonly end: number }
  | { readonly action: "clear" };

const scientMarkdownSearchPluginKey = new PluginKey<ScientMarkdownSearchState>(
  "scientMarkdownSearch",
);

/** Whether a match may be found and replaced; an editor can make some nodes boundaries. */
export type ScientSearchMatchFilter = (
  doc: ProseMirrorNode,
  match: ScientMarkdownSearchMatch,
) => boolean;

/** The matches a search of the document from position `start` on finds. */
function documentMatches(
  doc: ProseMirrorNode,
  query: string,
  caseSensitive: boolean,
  wholeWord: boolean,
  accepts?: ScientSearchMatchFilter,
  start = 0,
  to = doc.content.size,
): ReadonlyArray<ScientMarkdownSearchMatch> {
  if (query.length === 0) return [];
  const matches: ScientMarkdownSearchMatch[] = [];
  doc.nodesBetween(start, to, (node, position) => {
    // Code is edited by a nested CodeMirror surface. ProseMirror cannot paint
    // or navigate these matches, so counting/replacing them here would lie.
    if (node.type.name === "code_block") return false;
    if (!node.inlineContent) return;
    const text = node.textBetween(0, node.content.size, "\uFFFC", "\uFFFC");
    const from = Math.max(0, start - position - 1);
    for (const match of markdownTextMatches(text, query, caseSensitive, wholeWord, from)) {
      const found = { from: position + 1 + match.from, to: position + 1 + match.to };
      if (!accepts || accepts(doc, found)) matches.push(found);
    }
    return false;
  });
  return matches;
}

function highlight(match: ScientMarkdownSearchMatch, active: boolean): Decoration {
  return Decoration.inline(match.from, match.to, {
    class: active ? "scient-markdown-search-match is-active" : "scient-markdown-search-match",
    "data-scient-markdown-search-match": active ? "active" : "match",
  });
}

function decorationsFor(
  doc: ProseMirrorNode,
  matches: ReadonlyArray<ScientMarkdownSearchMatch>,
  activeIndex: number,
  target: ScientMarkdownSearchMatch | null,
): DecorationSet {
  return DecorationSet.create(
    doc,
    matches.map((match, i) =>
      i === activeIndex ? highlight(target!, true) : highlight(match, false),
    ),
  );
}

// A closed inline replacement cannot affect any other block's word boundaries or marks.
// Only the match list is local. The active target follows the same rules as a full search.
function searchEditedBlock(
  tr: Transaction,
  previous: ScientMarkdownSearchState,
  resume: number | undefined,
  accepts?: ScientSearchMatchFilter,
): ScientMarkdownSearchState | undefined {
  const step = tr.steps[0];
  if (
    tr.steps.length !== 1 ||
    !(step instanceof ReplaceStep) ||
    step.slice.openStart ||
    step.slice.openEnd
  )
    return;
  const start = tr.before.resolve(step.from);
  if (!start.parent.isTextblock || !start.sameParent(tr.before.resolve(step.to))) return;
  for (let depth = 1; depth < start.depth; depth++) {
    if (start.node(depth).inlineContent) return;
  }
  const from = start.start();
  const end = start.end();
  const delta = tr.doc.content.size - tr.before.content.size;
  const { matches: old, query, caseSensitive, wholeWord } = previous;
  const local = documentMatches(
    tr.doc,
    query,
    caseSensitive,
    wholeWord,
    accepts,
    from - 1,
    end + delta + 1,
  );
  let first = 0;
  while (first < old.length && old[first]!.from < from) first++;
  let after = first;
  while (after < old.length && old[after]!.from < end) after++;
  const matches = old.slice(0, first).concat(local);
  for (let i = after; i < old.length; i++) {
    const match = old[i]!;
    matches.push(delta ? { from: match.from + delta, to: match.to + delta } : match);
  }
  const { activeIndex, target } = selectMatch(tr.doc, previous, matches, accepts, resume);
  // A replacement can leave the active highlight inside a listed match. Rebuild
  // when that happens or the active match moves between blocks.
  const decorations =
    matches.length !== old.length ||
    previous.activeIndex !== activeIndex ||
    previous.target !== (old[activeIndex] ?? null) ||
    target !== (matches[activeIndex] ?? null)
      ? decorationsFor(tr.doc, matches, activeIndex, target)
      : previous.decorations
          .remove(previous.decorations.find(from, end))
          .map(tr.mapping, tr.doc)
          .add(
            tr.doc,
            local.map((match, i) => highlight(match, first + i === activeIndex)),
          );
  return { ...previous, activeIndex, matches, target, decorations };
}

type SearchInput = Pick<
  ScientMarkdownSearchState,
  "activeIndex" | "caseSensitive" | "query" | "wholeWord"
>;

/** Resume at `from`, or at the listed index if the old match was deleted or undone. */
function selectMatch(
  doc: ProseMirrorNode,
  input: SearchInput,
  matches: ReadonlyArray<ScientMarkdownSearchMatch>,
  accepts?: ScientSearchMatchFilter,
  from?: number,
) {
  const { query, caseSensitive, wholeWord } = input;
  let activeIndex = Math.max(0, Math.min(input.activeIndex, matches.length - 1));
  let target = matches[activeIndex];
  if (from !== undefined) {
    const listedAfter = (position: number) => matches.findIndex((match) => match.to > position);
    let next = matches[listedAfter(from)];
    // One listed from before `from` on, into text a replacement put in, hides the next one.
    if (next && next.from < from)
      [next] = documentMatches(doc, query, caseSensitive, wholeWord, accepts, from);
    target = next ?? matches[0];
    activeIndex = Math.max(0, next ? listedAfter(next.from) : 0);
  }
  return { activeIndex, target: target ?? null };
}

function configuredState(
  doc: ProseMirrorNode,
  input: SearchInput,
  accepts?: ScientSearchMatchFilter,
  from?: number,
): ScientMarkdownSearchState {
  const { query, caseSensitive, wholeWord } = input;
  const matches = documentMatches(doc, query, caseSensitive, wholeWord, accepts);
  const { activeIndex, target } = selectMatch(doc, input, matches, accepts, from);
  return {
    ...input,
    activeIndex,
    matches,
    target,
    decorations: decorationsFor(doc, matches, activeIndex, target),
  };
}

export function scientMarkdownSearchPlugin(
  accepts?: ScientSearchMatchFilter,
  { blockLocal = !accepts }: { readonly blockLocal?: boolean } = {},
): Plugin<ScientMarkdownSearchState> {
  return new Plugin<ScientMarkdownSearchState>({
    key: scientMarkdownSearchPluginKey,
    state: {
      init: (_config, state) =>
        configuredState(
          state.doc,
          { activeIndex: 0, caseSensitive: false, query: "", wholeWord: false },
          accepts,
        ),
      apply: (transaction, previous) => {
        const meta: SearchMeta | undefined = transaction.getMeta(scientMarkdownSearchPluginKey);
        if (meta?.action === "clear") {
          return configuredState(
            transaction.doc,
            {
              activeIndex: 0,
              caseSensitive: previous.caseSensitive,
              query: "",
              wholeWord: previous.wholeWord,
            },
            accepts,
          );
        }
        if (meta?.action === "configure") {
          return configuredState(
            transaction.doc,
            {
              activeIndex: 0,
              caseSensitive: meta.caseSensitive,
              query: meta.query,
              wholeWord: meta.wholeWord,
            },
            accepts,
          );
        }
        if (meta?.action === "navigate") {
          const activeIndex =
            previous.matches.length === 0
              ? 0
              : (previous.activeIndex + meta.direction + previous.matches.length) %
                previous.matches.length;
          if (transaction.docChanged) {
            return configuredState(transaction.doc, { ...previous, activeIndex }, accepts);
          }
          const old = previous.matches[previous.activeIndex];
          const target = previous.matches[activeIndex];
          if (!old || !target) return previous;
          if (activeIndex === previous.activeIndex && previous.target === target) return previous;
          return {
            ...previous,
            activeIndex,
            target,
            decorations:
              previous.target !== old
                ? decorationsFor(transaction.doc, previous.matches, activeIndex, target)
                : previous.decorations
                    .remove([highlight(old, true), highlight(target, false)])
                    .add(transaction.doc, [highlight(old, false), highlight(target, true)]),
          };
        }
        if (!transaction.docChanged || !previous.query) return previous;
        // Its number in the list tells where to go on when the match itself was replaced, as in a
        // block built anew, and after undo, which can bring back the match before it.
        const kept = previous.target && transaction.mapping.mapResult(previous.target.from);
        const lost = kept?.deleted || isHistoryTransaction(transaction);
        const from = meta?.end ?? (lost ? undefined : kept?.pos);
        if (blockLocal) {
          const result = searchEditedBlock(transaction, previous, from, accepts);
          if (result) return result;
        }
        return configuredState(transaction.doc, previous, accepts, from);
      },
    },
    props: {
      decorations: (state) => scientMarkdownSearchPluginKey.getState(state)?.decorations ?? null,
    },
  });
}

export function configureScientMarkdownSearch(
  transaction: Transaction,
  input: { readonly query: string; readonly caseSensitive: boolean; readonly wholeWord: boolean },
): Transaction {
  return transaction.setMeta(scientMarkdownSearchPluginKey, {
    action: "configure",
    ...input,
  } satisfies SearchMeta);
}

export function navigateScientMarkdownSearch(
  transaction: Transaction,
  direction: -1 | 1,
): Transaction {
  return transaction.setMeta(scientMarkdownSearchPluginKey, {
    action: "navigate",
    direction,
  } satisfies SearchMeta);
}

/**
 * Replaces matches given in document order. The first match after the new text becomes active,
 * wrapping to the first one, so replacing again never starts with text just inserted.
 */
export function replaceScientMarkdownSearchMatches(
  transaction: Transaction,
  matches: ReadonlyArray<ScientMarkdownSearchMatch>,
  replacement: string,
): Transaction {
  const last = matches.at(-1);
  if (!last) return transaction;
  const priorSteps = transaction.steps.length;
  for (const match of matches.toReversed())
    transaction.insertText(replacement, match.from, match.to);
  return transaction.setMeta(scientMarkdownSearchPluginKey, {
    action: "replaced",
    end: transaction.mapping.slice(priorSteps).map(last.to),
  } satisfies SearchMeta);
}

export function clearScientMarkdownSearch(transaction: Transaction): Transaction {
  return transaction.setMeta(scientMarkdownSearchPluginKey, {
    action: "clear",
  } satisfies SearchMeta);
}

export function scientMarkdownSearchState(state: EditorState): ScientMarkdownSearchState {
  return (
    scientMarkdownSearchPluginKey.getState(state) ?? {
      activeIndex: 0,
      caseSensitive: false,
      decorations: DecorationSet.empty,
      matches: [],
      query: "",
      target: null,
      wholeWord: false,
    }
  );
}
