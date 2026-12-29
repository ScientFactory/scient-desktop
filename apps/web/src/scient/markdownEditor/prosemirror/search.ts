import { isHistoryTransaction } from "prosemirror-history";
import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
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
): ReadonlyArray<ScientMarkdownSearchMatch> {
  if (query.length === 0) return [];
  const matches: ScientMarkdownSearchMatch[] = [];
  doc.descendants((node, position) => {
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

function decorationsFor(
  doc: ProseMirrorNode,
  matches: ReadonlyArray<ScientMarkdownSearchMatch>,
  activeIndex: number,
  target = matches[activeIndex],
): DecorationSet {
  return DecorationSet.create(
    doc,
    matches.map((match, index) => {
      const { from, to } = index === activeIndex ? target! : match;
      return Decoration.inline(from, to, {
        class:
          index === activeIndex
            ? "scient-markdown-search-match is-active"
            : "scient-markdown-search-match",
        "data-scient-markdown-search-match": index === activeIndex ? "active" : "match",
      });
    }),
  );
}

/** The search goes on at position `from`, or without one at the match listed at `activeIndex`. */
function configuredState(
  doc: ProseMirrorNode,
  input: {
    readonly activeIndex: number;
    readonly caseSensitive: boolean;
    readonly query: string;
    readonly wholeWord: boolean;
  },
  accepts?: ScientSearchMatchFilter,
  from?: number,
): ScientMarkdownSearchState {
  const { query, caseSensitive, wholeWord } = input;
  const matches = documentMatches(doc, query, caseSensitive, wholeWord, accepts);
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
  return {
    ...input,
    activeIndex,
    matches,
    target: target ?? null,
    decorations: decorationsFor(doc, matches, activeIndex, target),
  };
}

export function scientMarkdownSearchPlugin(
  accepts?: ScientSearchMatchFilter,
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
          return {
            ...previous,
            activeIndex,
            target: previous.matches[activeIndex] ?? null,
            decorations: decorationsFor(transaction.doc, previous.matches, activeIndex),
          };
        }
        if (!transaction.docChanged) return previous;
        // Its number in the list tells where to go on when the match itself was replaced, as in a
        // block built anew, and after undo, which can bring back the match before it.
        const kept = previous.target && transaction.mapping.mapResult(previous.target.from);
        const lost = kept?.deleted || isHistoryTransaction(transaction);
        const from = meta?.end ?? (lost ? undefined : kept?.pos);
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
