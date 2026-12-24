import {
  baseKeymap,
  chainCommands,
  createParagraphNear,
  liftEmptyBlock,
  newlineInCode,
  splitBlock,
} from "prosemirror-commands";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import type { Mark, Node as ProseMirrorNode } from "prosemirror-model";
import { history } from "prosemirror-history";
import type { EditorState } from "prosemirror-state";
import {
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
  type InputRule,
} from "prosemirror-inputrules";
import { keymap, keydownHandler } from "prosemirror-keymap";
import { getKeyboardPreferences } from "../../keyboard/preferences";
import { liftListItem, sinkListItem, splitListItem } from "prosemirror-schema-list";
import { Plugin, PluginKey, type Command, type Transaction } from "prosemirror-state";
import { popupTargetPlugin } from "./popupTarget";
import { topLevelWindow } from "./changedBlocks";
import { goToNextCell, tableEditing } from "prosemirror-tables";

import { scientMarkdownDirectionPresentationPlugin } from "./directionPresentation";
import { scientMarkdownDocumentFontPlugin } from "./documentFontPresentation";
import { scientMarkdownListGutterPlugin } from "./listGutters";
import { runScientMarkdownCommand } from "./commands";
import { scientMarkdownSchema, unstyleBoundaryWhitespace } from "./schema";
import { imageUploadPlugin } from "./imageUploads";
import { imageFigurePlugin } from "./imageFigures";
import { scientMarkdownOutlinePlugin } from "./outline";
import { scientMarkdownViewportPinsPlugin } from "./viewportPins";
import { scientMarkdownSearchPlugin } from "./search";
import { inlineTableArrow, inlineTableEnter } from "./tableNavigation";
import { markdownTablePlugin } from "./tables";
import {
  SCIENT_MARKDOWN_COMMAND_SHORTCUTS,
  scientMarkdownKeymapNames,
  type ScientMarkdownShortcutId,
} from "../shortcuts";
import { scientMarkdownResultsPlugin } from "./results";
import {
  BULLET_LIST_TYPING_PREFIX,
  HEADING_TYPING_PREFIX,
  NUMBERED_LIST_TYPING_PREFIX,
  QUOTE_TYPING_PREFIX,
} from "../../writing/typingPrefixes";

export type ScientMarkdownTransactionOrigin = "user" | "external" | "system";

export const scientMarkdownTransactionOriginKey = new PluginKey<ScientMarkdownTransactionOrigin>(
  "scientMarkdownTransactionOrigin",
);

const sourceIdentityPluginKey = new PluginKey("scientMarkdownSourceIdentity");

/**
 * The document's one undo history when it lives outside ProseMirror (the persistence session).
 * Undo and redo then change the source there, and the rich view receives the result as an
 * external update; ProseMirror keeps no history of its own.
 */
export interface ScientMarkdownExternalHistory {
  undo(): boolean;
  redo(): boolean;
  canUndo(): boolean;
  canRedo(): boolean;
  /** Notifies when `canUndo`/`canRedo` may have changed. */
  subscribe(listener: () => void): () => void;
}

export { scientMarkdownHistoryIntentKey, type ScientMarkdownHistoryIntent } from "./historyIntent";

const externalHistoryKey = new PluginKey("scientMarkdownExternalHistory");

/**
 * The external history this editor state routes undo to, or null for ProseMirror's own. It lives
 * on the plugin, not in plugin state: `state.reconfigure` with a new editor's plugins (a held
 * edit moved to a remounted view) then routes to the new editor's history while ProseMirror's own
 * plugin states carry over.
 */
export function scientMarkdownExternalHistory(
  state: EditorState,
): ScientMarkdownExternalHistory | null {
  const external: ScientMarkdownExternalHistory | undefined =
    externalHistoryKey.get(state)?.spec.external;
  return external ?? null;
}

/** Undo or redo through whichever history owns this editor state. */
export function runScientMarkdownHistory(
  direction: "undo" | "redo",
  state: EditorState,
  dispatch?: (transaction: Transaction) => void,
): boolean {
  const external = scientMarkdownExternalHistory(state);
  if (external) {
    if (!dispatch) return direction === "undo" ? external.canUndo() : external.canRedo();
    return direction === "undo" ? external.undo() : external.redo();
  }
  return runScientMarkdownCommand(direction, state, dispatch);
}

function externalHistoryPlugin(external: ScientMarkdownExternalHistory): Plugin {
  return new Plugin({
    key: externalHistoryKey,
    external,
    props: {
      handleDOMEvents: {
        // The browser's own Edit menu and touch-bar undo arrive as input events.
        beforeinput(_view, event) {
          if (event.inputType !== "historyUndo" && event.inputType !== "historyRedo") return false;
          event.preventDefault();
          if (event.inputType === "historyUndo") external.undo();
          else external.redo();
          return true;
        },
      },
    },
  });
}

function requiredNodeType(name: string) {
  const type = scientMarkdownSchema.nodes[name];
  if (!type) throw new Error(`Scient Markdown schema is missing '${name}'.`);
  return type;
}

function buildInputRules(): ReadonlyArray<InputRule> {
  const heading = requiredNodeType("heading");
  const blockquote = requiredNodeType("blockquote");
  const bulletList = requiredNodeType("bullet_list");
  const orderedList = requiredNodeType("ordered_list");
  return [
    textblockTypeInputRule(HEADING_TYPING_PREFIX, heading, (match) => ({
      level: match[1]?.length ?? 1,
    })),
    wrappingInputRule(QUOTE_TYPING_PREFIX, blockquote),
    wrappingInputRule(BULLET_LIST_TYPING_PREFIX, bulletList),
    wrappingInputRule(NUMBERED_LIST_TYPING_PREFIX, orderedList, (match) => ({
      order: Number(match[1] ?? "1"),
    })),
  ];
}

function buildKeyBindings(): Readonly<Record<string, Command>> {
  const listItem = requiredNodeType("list_item");
  const bindings: Record<string, Command> = {
    ArrowLeft: inlineTableArrow("left"),
    ArrowRight: inlineTableArrow("right"),
    ArrowUp: inlineTableArrow("up"),
    ArrowDown: inlineTableArrow("down"),
    "Shift-ArrowLeft": inlineTableArrow("left", true),
    "Shift-ArrowRight": inlineTableArrow("right", true),
    "Shift-ArrowUp": inlineTableArrow("up", true),
    "Shift-ArrowDown": inlineTableArrow("down", true),
    Enter: chainCommands(
      inlineTableEnter,
      splitListItem(listItem),
      newlineInCode,
      createParagraphNear,
      liftEmptyBlock,
      splitBlock,
    ),
    Tab: chainCommands(goToNextCell(1), sinkListItem(listItem)),
    "Shift-Tab": chainCommands(goToNextCell(-1), liftListItem(listItem)),
  };

  const bind = (id: ScientMarkdownShortcutId, command: Command) => {
    for (const key of scientMarkdownKeymapNames(id)) bindings[key] = command;
  };
  for (const [id, command] of SCIENT_MARKDOWN_COMMAND_SHORTCUTS) {
    bind(id, (state, dispatch) => {
      if (command !== "undo" && command !== "redo")
        return runScientMarkdownCommand(command, state, dispatch);
      // Consume a history shortcut even when no step is available. Otherwise
      // prosemirror-keymap can retry Shift+z without Shift and undo on Redo.
      const handled = runScientMarkdownHistory(command, state, dispatch);
      return handled || dispatch !== undefined;
    });
  }
  return bindings;
}

/**
 * Counts of the top-level identities in use, blocks without one under "". One mutable count is shared along a line of states
 * and advanced in place; `owner` names the document it describes. A state that branches off an
 * older one (an edit refused and rolled back, then another applied) finds a different owner and
 * recounts once.
 */
interface SourceIdentityCounts {
  owner: ProseMirrorNode;
  readonly counts: Map<string, number>;
}

interface SourceIdentityState {
  readonly doc: ProseMirrorNode;
  readonly shared: SourceIdentityCounts;
}

function countIdentities(
  doc: ProseMirrorNode,
  from = 0,
  to = doc.childCount,
  counts = new Map<string, number>(),
  delta = 1,
): Map<string, number> {
  for (let index = from; index < to; index += 1) {
    // A block with no identity counts under the empty name.
    const attr = doc.child(index).attrs.sourceId;
    const id = typeof attr === "string" ? attr : "";
    const next = (counts.get(id) ?? 0) + delta;
    if (next > 0) counts.set(id, next);
    else counts.delete(id);
  }
  return counts;
}

/**
 * Every top-level block carries a unique source identity. An ordinary edit checks only the
 * blocks it replaced against the shared counts. A missing identity, or one now used twice, is
 * fixed by the same full pass as before, so which duplicate keeps its name is unchanged (the
 * first in reading order).
 */
function sourceIdentityPlugin(): Plugin<SourceIdentityState> {
  let nextIdentity = 1;
  const assign = (newState: EditorState) => {
    const seen = new Set<string>();
    let transaction = newState.tr;
    let changed = false;
    newState.doc.forEach((node, offset) => {
      const current = node.attrs.sourceId;
      if (typeof current === "string" && current.length > 0 && !seen.has(current)) {
        seen.add(current);
        return;
      }
      let sourceId = `local-${nextIdentity}`;
      nextIdentity += 1;
      while (seen.has(sourceId)) {
        sourceId = `local-${nextIdentity}`;
        nextIdentity += 1;
      }
      seen.add(sourceId);
      transaction = transaction.setNodeMarkup(offset, undefined, { ...node.attrs, sourceId });
      changed = true;
    });
    if (!changed) return null;
    return transaction.setMeta("addToHistory", false);
  };
  return new Plugin<SourceIdentityState>({
    key: sourceIdentityPluginKey,
    state: {
      init: (_config, state) => ({
        doc: state.doc,
        shared: { owner: state.doc, counts: countIdentities(state.doc) },
      }),
      apply: (transaction, previous) => {
        if (!transaction.docChanged) return previous;
        const { before, doc } = transaction;
        if (previous.doc !== before || previous.shared.owner !== before)
          return { doc, shared: { owner: doc, counts: countIdentities(doc) } };
        const window = topLevelWindow(before, doc);
        const { counts } = previous.shared;
        countIdentities(before, window.start, window.endBefore, counts, -1);
        countIdentities(doc, window.start, window.endAfter, counts, 1);
        previous.shared.owner = doc;
        return { doc, shared: previous.shared };
      },
    },
    appendTransaction: (transactions, oldState, newState) => {
      if (!transactions.some((transaction) => transaction.docChanged)) return null;
      const state = sourceIdentityPluginKey.getState(newState) as SourceIdentityState | undefined;
      if (state && state.doc === newState.doc && state.shared.owner === newState.doc) {
        const window = topLevelWindow(oldState.doc, newState.doc);
        let valid = !state.shared.counts.has("");
        for (let index = window.start; valid && index < window.endAfter; index += 1) {
          const id = newState.doc.child(index).attrs.sourceId;
          valid = typeof id === "string" && id.length > 0 && state.shared.counts.get(id) === 1;
        }
        if (valid) return null;
      }
      return assign(newState);
    },
  });
}

// Apply the same mark changes to the live view and its undo history as to saved Markdown.
function boundaryWhitespacePlugin(): Plugin {
  // Once typing continues, an unstyled trailing space can become internal to the mark.
  let ordinarySpace = false;
  let typing:
    | { from: number; to: number; marks: readonly Mark[]; browserSpace: boolean }
    | undefined;
  return new Plugin({
    props: {
      handleDOMEvents: {
        beforeinput(_view, event) {
          ordinarySpace = event.inputType === "insertText" && event.data === " ";
          return false;
        },
      },
    },
    appendTransaction(transactions, oldState, state) {
      const previous = typing;
      const spaceInput = ordinarySpace;
      ordinarySpace = false;
      typing = undefined;
      if (
        !transactions.some((tr) => {
          const origin = tr.getMeta(scientMarkdownTransactionOriginKey);
          return tr.docChanged && origin !== "external" && origin !== "system";
        })
      )
        return null;
      const from = oldState.doc.content.findDiffStart(state.doc.content);
      const end = oldState.doc.content.findDiffEnd(state.doc.content);
      if (from === null || !end) return null;
      const tr = state.tr;
      const caret = state.selection.empty ? state.selection.from : -1;
      if (
        previous &&
        oldState.selection.empty &&
        oldState.selection.from === previous.to &&
        from === previous.to &&
        caret > from &&
        end.a === from &&
        end.b === caret &&
        state.doc.resolve(caret).parent === state.doc.resolve(from).parent
      ) {
        if (
          previous.browserSpace &&
          tr.doc.textBetween(previous.to - 1, previous.to) === "\u00a0"
        ) {
          tr.insertText(" ", previous.to - 1, previous.to);
        }
        for (const mark of previous.marks) tr.addMark(previous.from, previous.to, mark);
      }
      const changedFrom = previous ? Math.min(previous.from, from) : from;
      const changedTo = Math.max(from, end.b);
      tr.doc.nodesBetween(changedFrom, changedTo, (node, pos) => {
        if (!["paragraph", "heading", "table_cell", "table_header"].includes(node.type.name))
          return true;
        const content = unstyleBoundaryWhitespace(node, {
          from: changedFrom - pos - 1,
          to: changedTo - pos - 1,
        });
        const start = node.content.findDiffStart(content);
        const stop = node.content.findDiffEnd(content);
        if (start !== null && stop) {
          tr.replaceWith(pos + 1 + start, pos + 1 + stop.a, content.cut(start, stop.b));
        }
        return false;
      });
      if (!tr.docChanged) return null;
      tr.setSelection(state.selection.getBookmark().resolve(tr.doc));
      const before = caret >= 0 ? state.doc.resolve(caret).nodeBefore : null;
      const space = before?.isText ? /\s+$/u.exec(before.text!)?.[0] : null;
      const marks = state.storedMarks ?? state.selection.$from.marks();
      if (
        space &&
        before &&
        marks.length &&
        end.b === caret &&
        from <= caret &&
        marks.some((mark) => !mark.isInSet(tr.doc.resolve(caret).marks()))
      ) {
        typing = {
          from: previous?.to === from ? previous.from : caret - space.length,
          to: caret,
          marks,
          browserSpace: spaceInput,
        };
        tr.setStoredMarks(marks);
      } else if (state.storedMarks) tr.setStoredMarks(state.storedMarks);
      return tr;
    },
  });
}

export interface ScientMarkdownPluginOptions {
  /** Routes undo/redo to this history and leaves ProseMirror's own history out. */
  readonly history?: ScientMarkdownExternalHistory | undefined;
}

export function buildScientMarkdownPlugins(
  options: ScientMarkdownPluginOptions = {},
): ReadonlyArray<Plugin> {
  const external = options.history;
  return [
    ...(external ? [externalHistoryPlugin(external)] : []),
    sourceIdentityPlugin(),
    popupTargetPlugin(),
    boundaryWhitespacePlugin(),
    scientMarkdownDirectionPresentationPlugin(),
    scientMarkdownDocumentFontPlugin(),
    scientMarkdownListGutterPlugin(),
    imageUploadPlugin(),
    scientMarkdownSearchPlugin(),
    scientMarkdownOutlinePlugin(),
    scientMarkdownViewportPinsPlugin(),
    imageFigurePlugin(),
    scientMarkdownResultsPlugin(),
    inputRules({ rules: [...buildInputRules()] }),
    (() => {
      let snapshot = getKeyboardPreferences();
      let handler = keydownHandler(buildKeyBindings());
      return new Plugin({
        props: {
          handleKeyDown(view, event) {
            if (snapshot !== getKeyboardPreferences()) {
              snapshot = getKeyboardPreferences();
              handler = keydownHandler(buildKeyBindings());
            }
            return handler(view, event);
          },
        },
      });
    })(),
    keymap(baseKeymap),
    ...(external ? [] : [history()]),
    markdownTablePlugin(),
    tableEditing(),
    gapCursor(),
    dropCursor(),
  ];
}
