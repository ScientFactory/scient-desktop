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

/** With `restart`, no match spans that position: the search starts anew there. */
function documentMatches(
  doc: ProseMirrorNode,
  query: string,
  caseSensitive: boolean,
  wholeWord: boolean,
  accepts?: ScientSearchMatchFilter,
  restart = 0,
): ReadonlyArray<ScientMarkdownSearchMatch> {
  if (query.length === 0) return [];
  const matches: ScientMarkdownSearchMatch[] = [];
  doc.descendants((node, position) => {
    // Code is edited by a nested CodeMirror surface. ProseMirror cannot paint
    // or navigate these matches, so counting/replacing them here would lie.
    if (node.type.name === "code_block") return false;
    if (!node.inlineContent) return;
    const text = node.textBetween(0, node.content.size, "\uFFFC", "\uFFFC");
    const search = (start?: number) =>
      markdownTextMatches(text, query, caseSensitive, wholeWord, start);
    const split = restart - position - 1;
    const found =
      split > 0 && split < text.length
        ? [...search().filter(({ to }) => to <= split), ...search(split)]
        : search();
    for (const match of found) {
      const placed = { from: position + 1 + match.from, to: position + 1 + match.to };
      if (!accepts || accepts(doc, placed)) matches.push(placed);
    }
    return false;
  });
  return matches;
}

function decorationsFor(
  doc: ProseMirrorNode,
  matches: ReadonlyArray<ScientMarkdownSearchMatch>,
  activeIndex: number,
): DecorationSet {
  return DecorationSet.create(
    doc,
    matches.map((match, index) =>
      Decoration.inline(match.from, match.to, {
        class:
          index === activeIndex
            ? "scient-markdown-search-match is-active"
            : "scient-markdown-search-match",
        "data-scient-markdown-search-match": index === activeIndex ? "active" : "match",
      }),
    ),
  );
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
  restart?: number,
): ScientMarkdownSearchState {
  const { query, caseSensitive, wholeWord } = input;
  const matches = documentMatches(doc, query, caseSensitive, wholeWord, accepts, restart);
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
            decorations: decorationsFor(transaction.doc, previous.matches, activeIndex),
          };
        }
        if (meta?.action === "replaced") {
          const replaced = configuredState(transaction.doc, previous, accepts, meta.end);
          const activeIndex = Math.max(
            0,
            replaced.matches.findIndex((match) => match.from >= meta.end),
          );
          return {
            ...replaced,
            activeIndex,
            decorations: decorationsFor(transaction.doc, replaced.matches, activeIndex),
          };
        }
        if (!transaction.docChanged) return previous;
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
      wholeWord: false,
    }
  );
}
