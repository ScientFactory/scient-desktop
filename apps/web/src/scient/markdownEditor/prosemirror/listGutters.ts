import type { Node as ProseMirrorNode } from "prosemirror-model";
import { Plugin } from "prosemirror-state";
import { Decoration, DecorationSet } from "prosemirror-view";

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
  let built: { document: ProseMirrorNode; markerFont: MarkerFont; set: DecorationSet } | null =
    null;
  return new Plugin({
    view: (view) => {
      let destroyed = false;
      let scheduled = false;
      let fontsLoaded = false;
      const measure = () => {
        if (scheduled || destroyed) return;
        scheduled = true;
        queueMicrotask(() => {
          scheduled = false;
          if (destroyed) return;
          const fontKey = fontKeyOf(view.dom);
          if (fontKey === measuredFontKey && !fontsLoaded) return;
          fontsLoaded = false;
          const measured = measureMarkerFont(view.dom);
          if (measured === null) return;
          measuredFontKey = fontKey;
          markerFont = measured;
          view.updateState(view.state);
        });
      };
      const onFontsLoaded = () => {
        fontsLoaded = true;
        measure();
      };
      document.fonts.addEventListener("loadingdone", onFontsLoaded);
      measure();
      return {
        update: measure,
        destroy: () => {
          destroyed = true;
          document.fonts.removeEventListener("loadingdone", onFontsLoaded);
        },
      };
    },
    props: {
      decorations: (state) => {
        if (built?.document !== state.doc || built.markerFont !== markerFont) {
          built = { document: state.doc, markerFont, set: buildListGutters(state.doc, markerFont) };
        }
        return built.set;
      },
    },
  });
}
