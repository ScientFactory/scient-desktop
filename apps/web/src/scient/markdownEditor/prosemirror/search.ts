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
  | { readonly action: "clear" };

const scientMarkdownSearchPluginKey = new PluginKey<ScientMarkdownSearchState>(
  "scientMarkdownSearch",
);

/** Whether a match may be found and replaced; an editor can make some nodes boundaries. */
export type ScientSearchMatchFilter = (
  doc: ProseMirrorNode,
  match: ScientMarkdownSearchMatch,
) => boolean;

function documentMatches(
  doc: ProseMirrorNode,
  query: string,
  caseSensitive: boolean,
  wholeWord: boolean,
  accepts?: ScientSearchMatchFilter,
  from = 0,
  to = doc.content.size,
): ReadonlyArray<ScientMarkdownSearchMatch> {
  if (query.length === 0) return [];
  const matches: ScientMarkdownSearchMatch[] = [];
  doc.nodesBetween(from, to, (node, position) => {
    // Code is edited by a nested CodeMirror surface. ProseMirror cannot paint
    // or navigate these matches, so counting/replacing them here would lie.
    if (node.type.name === "code_block") return false;
    if (!node.inlineContent) return;
    const text = node.textBetween(0, node.content.size, "\uFFFC", "\uFFFC");
    for (const match of markdownTextMatches(text, query, caseSensitive, wholeWord)) {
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
): DecorationSet {
  return DecorationSet.create(
    doc,
    matches.map((match, i) => highlight(match, i === activeIndex)),
  );
}

// A closed inline replacement cannot affect any other block's word boundaries or marks.
// Keep matches in document order and the same numeric active index as a full search.
function searchEditedBlock(
  tr: Transaction,
  previous: ScientMarkdownSearchState,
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
  if (first === after && !local.length && (!delta || after === old.length)) return previous;
  const matches = old.slice(0, first).concat(local);
  for (let i = after; i < old.length; i++) {
    const match = old[i]!;
    matches.push(delta ? { from: match.from + delta, to: match.to + delta } : match);
  }
  const activeIndex = Math.max(0, Math.min(previous.activeIndex, matches.length - 1));
  // A change in count can move the active highlight to a different block.
  const decorations =
    matches.length !== old.length
      ? decorationsFor(tr.doc, matches, activeIndex)
      : previous.decorations
          .remove(previous.decorations.find(from, end))
          .map(tr.mapping, tr.doc)
          .add(
            tr.doc,
            local.map((match, i) => highlight(match, first + i === activeIndex)),
          );
  return { ...previous, activeIndex, matches, decorations };
}

function configuredState(
  doc: ProseMirrorNode,
  input: {
    readonly activeIndex: number;
    readonly caseSensitive: boolean;
    readonly query: string;
    readonly wholeWord: boolean;
  },
  accepts?: ScientSearchMatchFilter,
): ScientMarkdownSearchState {
  const matches = documentMatches(doc, input.query, input.caseSensitive, input.wholeWord, accepts);
  const activeIndex =
    matches.length === 0 ? 0 : Math.min(Math.max(0, input.activeIndex), matches.length - 1);
  return {
    ...input,
    activeIndex,
    matches,
    decorations: decorationsFor(doc, matches, activeIndex),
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
          if (activeIndex === previous.activeIndex) return previous;
          const old = previous.matches[previous.activeIndex]!;
          const next = previous.matches[activeIndex]!;
          return {
            ...previous,
            activeIndex,
            decorations: previous.decorations
              .remove([highlight(old, true), highlight(next, false)])
              .add(transaction.doc, [highlight(old, false), highlight(next, true)]),
          };
        }
        if (!transaction.docChanged || !previous.query) return previous;
        if (blockLocal) {
          const result = searchEditedBlock(transaction, previous, accepts);
          if (result) return result;
        }
        return configuredState(transaction.doc, previous, accepts);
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
      wholeWord: false,
    }
  );
}
