import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

import { changedTopLevelBlocksOf } from "./changedBlocks";
import {
  orderedListGutter,
  PROPORTIONAL_MARKER_FONT,
  type MarkerFont,
  type OrderedListMarkerStyle,
} from "../../markdown/orderedListGutter";

/** The marker style scient-markdown-editor.css gives an ordered list inside `depth` others. */
const MARKER_STYLES: ReadonlyArray<OrderedListMarkerStyle> = [
  "decimal",
  "lower-alpha",
  "lower-roman",
];

const MARKER_CHARACTERS = "0123456789abcdefghijklmnopqrstuvwxyz";

function addListGutters(
  node: ProseMirrorNode,
  position: number,
  orderedDepth: number,
  markerFont: MarkerFont,
  decorations: Decoration[],
): void {
  if (node.isTextblock || node.isLeaf) return;
  let childDepth = orderedDepth;
  if (node.type.name === "ordered_list") {
    const gutter = orderedListGutter(
      Number(node.attrs.order),
      Array.from({ length: node.childCount }, () => null),
      MARKER_STYLES[Math.min(orderedDepth, MARKER_STYLES.length - 1)],
      markerFont,
    );
    if (gutter !== null) {
      decorations.push(
        Decoration.node(position, position + node.nodeSize, { style: `--list-gutter: ${gutter}` }),
      );
    }
    childDepth += 1;
  }
  node.forEach((child, offset) =>
    addListGutters(child, position + 1 + offset, childDepth, markerFont, decorations),
  );
}

function buildListGutters(document: ProseMirrorNode, markerFont: MarkerFont): DecorationSet {
  const decorations: Decoration[] = [];
  document.forEach((child, offset) => addListGutters(child, offset, 0, markerFont, decorations));
  return DecorationSet.create(document, decorations);
}

interface ListGutterState {
  readonly markerFont: MarkerFont;
  readonly set: DecorationSet;
}

const listGutterKey = new PluginKey<ListGutterState>("scientMarkdownListGutters");

/** A list's gutter depends only on the list, so only the touched top-level blocks are redone. */
function updateListGutters(
  transaction: Transaction,
  previous: ListGutterState,
  markerFont: MarkerFont,
): ListGutterState {
  if (!transaction.docChanged && previous.markerFont === markerFont) return previous;
  const changed = previous.markerFont === markerFont ? changedTopLevelBlocksOf(transaction) : null;
  if (changed === null) return { markerFont, set: buildListGutters(transaction.doc, markerFont) };
  let set = previous.set.map(transaction.mapping, transaction.doc);
  const removed: Decoration[] = [];
  const added: Decoration[] = [];
  for (const block of changed) {
    const end = block.position + block.node.nodeSize;
    for (const found of set.find(block.position, end)) {
      if (found.from >= block.position && found.to <= end) removed.push(found);
    }
    addListGutters(block.node, block.position, 0, markerFont, added);
  }
  if (removed.length > 0) set = set.remove(removed);
  if (added.length > 0) set = set.add(transaction.doc, added);
  return { markerFont, set };
}

/** The font properties a marker inherits from the list item, as they reach the editor root. */
const MARKER_FONT_PROPERTIES = [
  "font-family",
  "font-style",
  "font-weight",
  "font-stretch",
  "font-size",
  "font-variant-numeric",
  "font-feature-settings",
  "font-kerning",
] as const;

function fontKeyOf(element: HTMLElement): string {
  const style = getComputedStyle(element);
  return MARKER_FONT_PROPERTIES.map((property) => style.getPropertyValue(property)).join("|");
}

/**
 * Marker character widths in `ch`, measured in the page in the editor's font, so the font is
 * matched exactly as the markers' is (a canvas resolves system fonts differently).
 */
function measureMarkerFont(element: HTMLElement): MarkerFont | null {
  const style = getComputedStyle(element);
  const probe = document.createElement("div");
  probe.setAttribute("aria-hidden", "true");
  probe.style.cssText = "position:fixed;top:0;left:0;visibility:hidden;white-space:pre;";
  for (const property of MARKER_FONT_PROPERTIES) {
    probe.style.setProperty(property, style.getPropertyValue(property));
  }
  const spans = new Map(
    [...MARKER_CHARACTERS, ". "].map((text) => {
      const span = document.createElement("span");
      span.textContent = text;
      probe.append(span);
      return [text, span] as const;
    }),
  );
  document.body.append(probe);
  try {
    const widths = new Map(
      [...spans].map(([text, span]) => [text, span.getBoundingClientRect().width]),
    );
    const zero = widths.get("0") ?? 0;
    if (!(zero > 0)) return null;
    return {
      width: (character) => {
        const width = widths.get(character);
        return width === undefined ? PROPORTIONAL_MARKER_FONT.width(character) : width / zero;
      },
      suffix: (widths.get(". ") ?? 2 * zero) / zero,
    };
  } finally {
    probe.remove();
  }
}

/**
 * Widens ordered lists until their widest marker fits in the editor's font. A decoration: a list's
 * DOM stays when only its items change. A font change redraws without a transaction, which would
 * reset other plugins' typing state.
 */
export function scientMarkdownListGutterPlugin(): Plugin {
  let markerFont = PROPORTIONAL_MARKER_FONT;
  let measuredFontKey: string | null = null;
  // A font measured after the last transaction redraws without one; until the next transaction
  // the gutters for that font are built here once.
  let remeasured: { document: ProseMirrorNode; markerFont: MarkerFont; set: DecorationSet } | null =
    null;
  return new Plugin<ListGutterState>({
    key: listGutterKey,
    state: {
      init: (_config, state) => ({ markerFont, set: buildListGutters(state.doc, markerFont) }),
      apply: (transaction, previous) => updateListGutters(transaction, previous, markerFont),
    },
    view: (view) => {
      let destroyed = false;
      let scheduled = false;
      let fontsLoaded = false;
      // The editor's font changes only through these: until one fires, it is not read again, so
      // an edit never makes the page work out its style.
      let stale = true;
      let ancestors: Element[] = [];
      const invalidate = () => {
        stale = true;
        measure();
      };
      // Its own and its ancestors' classes and styles, and the page's style sheets. ProseMirror
      // writes the editor's attributes on each update, mostly unchanged.
      const observer = new MutationObserver((records) => {
        if (
          records.some(
            (record) =>
              record.type !== "attributes" ||
              record.oldValue !== (record.target as Element).getAttribute(record.attributeName!),
          )
        )
          invalidate();
      });
      const watchAncestors = () => {
        let index = 0;
        let at: Element | null = view.dom;
        while (at && ancestors[index] === at) {
          at = at.parentElement;
          index += 1;
        }
        if (at === null && index === ancestors.length) return;
        observer.disconnect();
        ancestors = [];
        for (let element: Element | null = view.dom; element; element = element.parentElement) {
          ancestors.push(element);
          observer.observe(element, { attributes: true, attributeOldValue: true });
        }
        observer.observe(document.head, { childList: true, subtree: true, characterData: true });
        stale = true;
      };
      const measure = () => {
        if (scheduled || destroyed) return;
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (destroyed) return;
          watchAncestors();
          if (!stale) return;
          // A measured font gives every ordered list a gutter: with none, there is no list to
          // measure for until one is added.
          if (
            measuredFontKey !== null &&
            scientMarkdownListGutterDecorations(view.state) === DecorationSet.empty
          )
            return;
          stale = false;
          const fontKey = fontKeyOf(view.dom);
          if (fontKey === measuredFontKey && !fontsLoaded) return;
          fontsLoaded = false;
          const measured = measureMarkerFont(view.dom);
          if (measured === null) {
            stale = true;
            return;
          }
          measuredFontKey = fontKey;
          markerFont = measured;
          view.updateState(view.state);
        });
      };
      const onFontsLoaded = () => {
        fontsLoaded = true;
        invalidate();
      };
      document.fonts.addEventListener("loadingdone", onFontsLoaded);
      // Media queries in the style sheets.
      window.addEventListener("resize", invalidate);
      measure();
      return {
        update: measure,
        destroy: () => {
          destroyed = true;
          observer.disconnect();
          document.fonts.removeEventListener("loadingdone", onFontsLoaded);
          window.removeEventListener("resize", invalidate);
        },
      };
    },
    props: {
      decorations: (state) => {
        const current = listGutterKey.getState(state);
        if (current && current.markerFont === markerFont) return current.set;
        if (remeasured?.document !== state.doc || remeasured.markerFont !== markerFont) {
          remeasured = {
            document: state.doc,
            markerFont,
            set: buildListGutters(state.doc, markerFont),
          };
        }
        return remeasured.set;
      },
    },
  });
}

/** Gutters a fresh build gives `document` in the default marker font; tests compare against it. */
export function buildScientMarkdownListGutters(document: ProseMirrorNode): DecorationSet {
  return buildListGutters(document, PROPORTIONAL_MARKER_FONT);
}

/** The plugin's current gutter decorations. */
export function scientMarkdownListGutterDecorations(state: EditorState): DecorationSet {
  return listGutterKey.getState(state)?.set ?? DecorationSet.empty;
}
