import { compactMathEnabled, compactMathMarkup } from "./compactMathReading";
import "./mathReadingAdmission.css";
import type { EquationReceiver } from "./equationCheckpoint";
import { deferViewportInk, watchViewportInk } from "./latexViewportInk";
import { mountingLongDocument } from "./latexProgressiveLoading";
import { liveEnabled } from "./scientTeXSchedule";
import { recordEquationHandoff } from "./visualTiming";
import type { Editor, NodeViewRenderer, NodeViewRendererProps } from "@tiptap/core";
import type { EditorView, NodeView } from "@tiptap/pm/view";
import { LatexWholeObjectSelection } from "./latexObjectSelection";
import { firstMathCell, mathCaretAtHit } from "./mathLiveSelection";
import { NodeSelection, Selection, TextSelection } from "@tiptap/pm/state";
import { flushSync } from "react-dom";
import type { MathfieldElement } from "mathlive";
import type { LatexCompletionContext } from "./latexCommandCompletion";
import {
  installMathReadingPreview,
  mathReadingPreview,
  mathReadingPreviewContextId,
  mathReadingPreviewReady,
  retainMathReadingPreview,
} from "./mathReadingPreview";
import { scheduleMathFieldMount } from "./mathFieldMountQueue";
import { observeMathReadingPriority } from "./mathReadingPriority";
import { latexEquationReferencesKey, latexReferencePresentation } from "./latexEquationReferences";
import { positionEquationNumbers } from "./mathEquationNumbers";
import { focusAdmittedMathField } from "./mathFieldAdmissionFocus";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

/** Sent to a formula's view by a command that made it: its field opens in that task. */
export const LATEX_OPEN_MATH = "scient-latex-open-math";

// MathLive stacks a transparent vlist above the actual glyph. Only inspect
// the hit stack at this point, never search a formula for matching text.
function hitGlyph(root: ShadowRoot | null, x: number, y: number) {
  if (!root) return;
  const leaf = (el: Element | null): el is Element =>
    !!el && el.getRootNode() === root && !el.childElementCount && !!el.textContent?.trim();
  const hit = root.elementsFromPoint(x, y).find(leaf);
  if (!hit || containsPoint(hit, x, y)) return hit;
  // At fractional zoom Chromium can hit the comma even when the pointer
  // is inside the preceding letter. Require a single sibling containing the
  // exact point. The live glyph, its bounds and caret must still agree.
  const matches = [hit.previousElementSibling, hit.nextElementSibling]
    .filter(leaf)
    .filter((el) => containsPoint(el, x, y));
  return matches.length === 1 ? matches[0] : undefined;
}

// Static MathLive can join "0," into one span and use narrower matrix
// gutters. Track a digit by grid, column and text offset, never nearest ink.
// Ignore caret struts, which are present only in the editable layout.
function gridDigits(root: ShadowRoot) {
  const grids = root.querySelectorAll(".ML__mtable");
  if (!grids.length) return;
  // An aligned cell can itself contain a matrix or stacked limit. Match
  // all columns in document order, including their owning table and parent
  // column, so a repeated digit in a nested table cannot take the click.
  const tables = new Map(Array.from(grids, (table, index) => [table, index] as const));
  const columns = Array.from(root.querySelectorAll('[class*="col-align-"]'));
  const indices = new Map(columns.map((column, index) => [column, index] as const));
  return columns.map((column) => {
    const grid = column.closest(".ML__mtable");
    const ancestor = column.parentElement?.closest('[class*="col-align-"]');
    const table = grid ? tables.get(grid) : undefined;
    const parent = ancestor ? indices.get(ancestor) : undefined;
    const walker = document.createTreeWalker(column, NodeFilter.SHOW_TEXT);
    const chars: { node: Node; index: number; text: string }[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (grids.length > 1 && node.parentElement?.closest('[class*="col-align-"]') !== column)
        continue;
      const data = node.nodeValue ?? "";
      for (let i = 0; i < data.length; i++) {
        if (data[i] !== "\u200b") chars.push({ node, index: i, text: data[i]! });
      }
    }
    return { table, parent, chars, value: chars.map((c) => c.text).join("") };
  });
}

// A static preview may combine a run of digits into one text node while
// the live field has one atom per digit. Keep the exact character box for
// the same geometry and caret checks used by a single-glyph preview.
function digitInRun(glyph: Element, event: PointerEvent) {
  const node = glyph.firstChild;
  const text = node?.nodeValue;
  if (
    !node ||
    node !== glyph.lastChild ||
    !text ||
    text.length < 2 ||
    text.length > 64 ||
    !/\d/u.test(text)
  )
    return;
  const range = glyph.ownerDocument.createRange();
  for (let i = 0; i < text.length; i++) {
    if (!/\d/u.test(text[i]!)) continue;
    range.setStart(node, i);
    range.setEnd(node, i + 1);
    const rect = range.getBoundingClientRect();
    if (
      event.clientX >= rect.left &&
      event.clientX < rect.right &&
      event.clientY >= rect.top &&
      event.clientY < rect.bottom
    )
      return { rect, digit: text[i]! };
  }
}

function gridHit(root: ShadowRoot, glyph: Element, event: PointerEvent) {
  if (!glyph.closest(".ML__mtable") || !/\d/.test(glyph.textContent ?? "")) return;
  const columns = gridDigits(root);
  if (!columns) return;
  const col = columns.findIndex((c) => c.chars.some((ch) => ch.node.parentElement === glyph));
  const cell = columns[col];
  if (!cell) return;
  const range = document.createRange();
  const offset = cell.chars.findIndex(({ node, index, text }) => {
    if (node.parentElement !== glyph || !/\d/.test(text)) return false;
    range.setStart(node, index);
    range.setEnd(node, index + 1);
    const rect = range.getBoundingClientRect();
    return (
      event.clientX >= rect.left &&
      event.clientX < rect.right &&
      event.clientY >= rect.top &&
      event.clientY < rect.bottom
    );
  });
  if (offset < 0) return;
  const rect = range.getBoundingClientRect();
  const digit = cell.chars[offset]!.text;
  return {
    rect,
    digit,
    resolve(live: ShadowRoot) {
      const next = gridDigits(live);
      if (
        next?.length !== columns.length ||
        next.some(
          (c, i) =>
            c.table !== columns[i]!.table ||
            c.parent !== columns[i]!.parent ||
            c.value !== columns[i]!.value,
        )
      )
        return;
      const leaf = next[col]?.chars[offset]?.node.parentElement;
      if (leaf?.textContent === digit && leaf.hasAttribute("data-atom-id")) return leaf;
    },
  };
}

export interface MathReadingNodeOptions {
  beginGesture?: () => EquationReceiver;
  readingContext: (() => LatexCompletionContext) | null;
}

function containsPoint(element: Element, x: number, y: number) {
  const rect = element.getBoundingClientRect();
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

interface Reader {
  readonly dom: HTMLElement;
  readonly numbers: (() => void) | undefined;
  refresh(): void;
  enter(event?: PointerEvent, edge?: Edge, overhang?: Element): void;
  reveal(): void;
}

const owners = new WeakMap<Editor, ReturnType<typeof createOwner>>();
const noMacros = {};

// The static worker adds a style command. For short literal expressions the
// only other control word allowed here is the built-in fraction. In every
// other case keep the complete dictionary, including indirect definitions.
function readingMacros(configuration: LatexCompletionContext, value: string, local: boolean) {
  const macros = configuration.macros;
  if (!macros) return noMacros;
  if (
    local &&
    value.length <= 2048 &&
    !macros.textstyle &&
    !macros.displaystyle &&
    !macros.frac &&
    !/[^A-Za-z0-9_ +*/=^().,{}-]/u.test(value.replace(/\\frac(?![A-Za-z])/gu, ""))
  )
    return noMacros;
  return macros;
}
// PM owns arrow navigation. Keep its direction for the adjacent atom only
// during this keydown. History, programmatic jumps and pointer opens have
// separate placement rules, even for the very same node.
type Edge = "start" | "end";
const entry = new WeakMap<
  EditorView,
  { doc: EditorView["state"]["doc"]; pos: number; edge: Edge }
>();

export function noteMathArrow(view: EditorView, event: KeyboardEvent) {
  const { selection, doc } = view.state;
  if (
    event.shiftKey ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.target !== view.dom ||
    !selection.empty ||
    (event.key !== "ArrowRight" && event.key !== "ArrowLeft")
  )
    return;
  const forward = event.key === "ArrowRight";
  const adjacent = forward ? selection.$from.nodeAfter : selection.$from.nodeBefore;
  if (adjacent?.type.name !== "latexInlineMath") return;
  const intent = {
    doc,
    pos: forward ? selection.from : selection.from - adjacent.nodeSize,
    edge: forward ? ("start" as const) : ("end" as const),
  };
  entry.set(view, intent);
  queueMicrotask(() => {
    if (entry.get(view) === intent) entry.delete(view);
  });
}

function placeAtEdge(math: MathfieldElement, edge: Edge) {
  math.position = edge === "start" ? (firstMathCell(math)?.cell[0] ?? 0) : math.lastOffset;
}

const terminalFallbacks = new WeakMap<NodeViewRendererProps["node"], number>();

/** Preamble changes can leave the document nodes identical. Refresh their reading views explicitly. */
export function refreshMathReadingContext(editor: Editor): void {
  owners.get(editor)?.refresh();
}

// Only the two empty shells are shared. Clone before attaching a shadow root,
// installing listeners or binding any document-specific attributes.
const shells = new Map<string, HTMLElement>();
function readingShell(name: string, display: boolean) {
  let template = shells.get(name);
  if (!template) {
    template = document.createElement(display ? "div" : "span");
    template.className = `react-renderer node-${name}`;
    template.dataset.mathReadingView = "true";
    const wrapper = document.createElement(display ? "div" : "span");
    wrapper.className = display
      ? "scient-latex-visual-display-math"
      : "scient-latex-visual-inline-math";
    wrapper.setAttribute("data-node-view-wrapper", "");
    wrapper.contentEditable = "false";
    const field = document.createElement("span");
    field.className = "scient-latex-mathfield";
    field.contentEditable = "false";
    const preview = document.createElement("span");
    preview.className = "scient-latex-math-preview";
    field.append(preview);
    wrapper.append(field);
    template.append(wrapper);
    shells.set(name, template);
  }
  return template.cloneNode(true) as HTMLElement;
}

/** Passive atoms use DOM and the shared preview worker; interaction creates the existing editor. */
export function mathReadingNodeView(
  initial: NodeViewRendererProps,
  interactive: NodeViewRenderer,
  context: () => LatexCompletionContext,
  sourceFor: (node: NodeViewRendererProps["node"]) => string,
  beginGesture?: () => EquationReceiver,
): NodeView {
  let props = initial;
  let full: NodeView | undefined;
  let disposed = false;
  let epoch = 0;
  let signature = "";
  let retryPreview: ReturnType<typeof setTimeout> | undefined;
  let retryable = false;
  let retries = 0;
  let retainRendered: (() => void) | undefined;
  let numberSignature = "";
  let cancelPreview: (() => void) | undefined;
  let cancelNumbers: (() => void) | undefined;
  let queued: ReturnType<typeof scheduleMathFieldMount> | undefined;
  let pointerFrame = 0;
  let previewFrame = 0;
  let staged = false;
  let keyboardEntry = false;
  // While the staged editor is being built, which can render the document's setup again.
  let creating = false;
  let cancelAdmission: (() => void) | undefined;
  let cancelFocus: (() => void) | undefined;
  let cancelPointer: (() => void) | undefined;
  let openNow: (() => void) | undefined;
  const display = props.node.type.name === "latexDisplayMath";
  const dom = readingShell(props.node.type.name, display);
  const wrapper = dom.firstElementChild as HTMLElement;
  const field = wrapper.firstElementChild as HTMLSpanElement;
  const preview = field.firstElementChild as HTMLSpanElement;
  const owner = owners.get(props.editor) ?? createOwner(props.editor, props.view.dom);
  owners.set(props.editor, owner);
  // Keep the atom and its source in PM. During a large insertion even creating
  // the empty shadow and its stylesheet for every passive formula is expensive.
  // Keep display struts available for layout and equation numbering.
  const bounded = owner.local && !display && typeof IntersectionObserver !== "undefined";
  let loading = bounded && mountingLongDocument(props.editor);
  const mount = () =>
    installMathReadingPreview(preview).querySelector<HTMLElement>("[data-math-preview-content]")!;
  let content = loading ? undefined : mount();
  let parkedAt: Element | undefined = loading ? dom : undefined;
  let readyMarkup: string | undefined;
  const reveal = () => {
    if (!parkedAt || disposed) return;
    parkedAt = undefined;
    if (!content) {
      // The light placeholder is outside the shadow and must not become
      // duplicate text for copy, search or a subsequent PM DOM read.
      preview.replaceChildren();
      preview.shadowRoot?.replaceChildren();
      content = mount();
    }
    if (readyMarkup !== undefined) content.innerHTML = readyMarkup;
    else content.textContent = preview.getAttribute("aria-label");
    if (preview.hasAttribute("data-math-preview-ready")) {
      content.dataset.mathPreviewReady = "true";
      delete preview.dataset.mathPreviewReady;
    }
  };
  const stopObserving = observeMathReadingPriority(field, () => {
    // Retain under the inputs that produced this ink, never a newer context.
    if (!disposed && !full) {
      reveal();
      retainRendered?.();
    }
  });
  const unwatch = owner.local
    ? watchViewportInk(dom, (skipped) => {
        if (disposed || full || staged) return;
        // Number bands depend on the shadow struts. Retain numbered displays.
        if (!skipped || wrapper.hasAttribute("data-equation-numbered")) return reveal();
        if (parkedAt) return;
        parkedAt = dom.parentElement ?? undefined;
        if (parkedAt && content) {
          if (bounded && props.view.state.doc.childCount > 200) {
            // A skipped paragraph retains its browser intrinsic size. Keep only
            // the accessible host, conversion result and readiness until wake.
            if (content.dataset.mathPreviewReady) preview.dataset.mathPreviewReady = "true";
            preview.shadowRoot?.replaceChildren(preview.getAttribute("aria-label") ?? "");
            content = undefined;
          } else if (readyMarkup !== undefined) {
            content.textContent = preview.getAttribute("aria-label");
          }
        }
      })
    : undefined;
  // Confirm actual parentage after PM attaches the insertion. Nested owners
  // without a top-level viewport hook always use ordinary presentation.
  if (loading)
    queueMicrotask(() => {
      loading = false;
      if (disposed || full || !parkedAt) return;
      if (deferViewportInk(dom, props.view.dom)) parkedAt = dom.parentElement ?? undefined;
      else reveal();
    });
  const numbers = () => {
    if (!display) return;
    const position = props.getPos();
    const rows =
      typeof position === "number"
        ? (latexEquationReferencesKey.getState(props.editor.state)?.equations.get(position) ?? [])
        : [];
    if (rows.some((row) => row.display !== null)) reveal();
    const next = JSON.stringify(rows);
    if (next === numberSignature) return;
    numberSignature = next;
    cancelNumbers?.();
    wrapper.querySelector(".scient-latex-equation-numbers")?.remove();
    wrapper.toggleAttribute(
      "data-equation-numbered",
      rows.some((row) => row.display !== null),
    );
    if (!rows.some((row) => row.display !== null)) return;
    const band = document.createElement("span");
    band.className = "scient-latex-equation-numbers";
    band.contentEditable = "false";
    for (const [index, row] of rows.entries()) {
      const label = document.createElement("span");
      label.dataset.latexEquationRow = String(index);
      if (row.number) label.setAttribute("aria-label", m(msg`Equation ${{ number: row.number }}`));
      label.textContent = row.display ?? "";
      band.append(label);
    }
    wrapper.append(band);
    cancelNumbers = positionEquationNumbers(wrapper, rows.length);
  };
  const refresh = () => {
    if (disposed) return;
    // A refresh the staged editor's own construction caused (a package the insert added)
    // leaves the admission alone; the editor reads the new setup itself.
    if (full && (!staged || creating)) return;
    if (!loading && parkedAt && dom.parentElement !== parkedAt) reveal();
    const configuration = context();
    const value = sourceFor(props.node);
    const macros = readingMacros(configuration, value, owner.local);
    const colors = configuration.colors;
    const contextId = mathReadingPreviewContextId(macros, colors);
    const next = JSON.stringify([value, display, contextId]);
    if (staged) {
      // Replacing a display with an inline equation changes the reference
      // presentation. Its own transaction must not cancel keyboard admission
      // when the selected node and its ink inputs are still identical.
      if ((owner.local || keyboardEntry) && next === signature) {
        if (!owner.local && display) numbers();
        return;
      }
      cancelAdmission?.();
    }
    wrapper.toggleAttribute("data-empty", !String(props.node.attrs.tex ?? "").trim());
    wrapper.toggleAttribute(
      "data-document-selected",
      props.decorations.some((decoration) => decoration.spec.latexDocumentSelected === true),
    );
    numbers();
    if (next === signature && !retryable) return;
    if (next !== signature) retries = 0;
    retryable = false;
    clearTimeout(retryPreview);
    signature = next;
    retainRendered = undefined;
    readyMarkup = undefined;
    const version = ++epoch;
    cancelPreview?.();
    queued?.cancel();
    if (content) delete content.dataset.mathPreviewReady;
    delete preview.dataset.mathPreviewReady;
    delete preview.dataset.mathPreviewFallback;
    field.dispatchEvent(
      new CustomEvent("scient-latex-math-preview", { bubbles: true, detail: { pending: true } }),
    );
    preview.setAttribute("aria-label", value);
    if (!content) (preview.shadowRoot ?? preview).textContent = value;
    const apply = (markup: string | null, cached = false, transient = false) => {
      if (disposed || version !== epoch) return;
      const present = () => {
        if (disposed || (full && !(owner.local && staged)) || version !== epoch) return;
        if (owner.local) readyMarkup = markup ?? undefined;
        // reveal() itself installs this result when a parked host has moved.
        if (!loading && parkedAt && dom.parentElement !== parkedAt) reveal();
        else if (content) {
          if (markup === null || parkedAt) content.textContent = value;
          else if (
            owner.compact &&
            !display &&
            !configuration.macros?.frac &&
            !configuration.macros?.textstyle
          ) {
            content.innerHTML = compactMathMarkup(value, markup);
          } else content.innerHTML = markup;
        }
        preview.toggleAttribute("data-math-preview-fallback", markup === null);
        if (markup === null && !transient) {
          terminalFallbacks.set(props.node, contextId);
          retainMathReadingPreview(value, display, macros, colors, null);
        }
        if (markup === null && transient && retries < 1) {
          retries++;
          retryPreview = setTimeout(() => {
            if (disposed || full || version !== epoch) return;
            retryable = true;
            refresh();
          }, 500);
        }
        if (markup !== null)
          retainRendered = () => retainMathReadingPreview(value, display, macros, colors, markup);
        (content ?? preview).dataset.mathPreviewReady = "true";
        field.dispatchEvent(
          new CustomEvent("scient-latex-math-preview", { bubbles: true, detail: { cached } }),
        );
      };
      // Admission already bounds node-view construction. Ready markup can be
      // published synchronously; a cache hit must not paint an empty formula.
      if (cached) present();
      else queued = scheduleMathFieldMount(present, field);
    };
    if (terminalFallbacks.get(props.node) === contextId) {
      apply(null, true);
      return;
    }
    try {
      cancelPreview = mathReadingPreview(value, display, macros, colors, apply, field);
    } catch {
      apply(null, false, true);
    }
    // A delayed conversion cannot leave the previous formula on screen.
    if (owner.local && content && !content.dataset.mathPreviewReady) content.textContent = value;
  };
  const releaseReading = () => {
    epoch++;
    clearTimeout(retryPreview);
    cancelPreview?.();
    queued?.cancel();
    cancelNumbers?.();
    unwatch?.();
    readyMarkup = undefined;
    retainRendered = undefined;
    stopObserving();
    owner.remove(reader);
    delete dom.dataset.mathReadingView;
  };
  const enter = (event?: PointerEvent, edge?: Edge, overhang?: Element) => {
    if (disposed || full || !props.editor.isEditable) return;
    reveal();
    const position = props.getPos();
    if (typeof position !== "number" || !props.editor.state.doc.nodeAt(position)) return;
    // The whitespace beside a display belongs to the surrounding text flow.
    // Keep its existing before/after click behavior without creating an editor.
    const bounds =
      event && mathReadingPreviewReady(preview) ? preview.getBoundingClientRect() : null;
    if (event && display && bounds) {
      // A native scrollbar drag is not an insertion beside the equation.
      if (owner.local && event.target === field && field.offsetHeight > field.clientHeight) {
        const box = field.getBoundingClientRect();
        if (event.clientY >= box.top + (box.height * field.clientHeight) / field.offsetHeight) {
          event.stopPropagation();
          return;
        }
      }
      const direction =
        event.clientX < bounds.left - 4 ? -1 : event.clientX > bounds.right + 4 ? 1 : 0;
      if (direction) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const transaction = props.view.state.tr;
        const boundary = direction > 0 ? position + props.node.nodeSize : position;
        const resolved = transaction.doc.resolve(boundary);
        const adjacent = direction > 0 ? resolved.nodeAfter : resolved.nodeBefore;
        if (!adjacent?.isTextblock) {
          transaction.insert(boundary, props.editor.schema.nodes.paragraph!.create());
          transaction.setSelection(TextSelection.create(transaction.doc, boundary + 1));
        } else transaction.setSelection(Selection.near(resolved, direction));
        props.view.dispatch(transaction.scrollIntoView());
        props.view.focus();
        return;
      }
    }
    // A locked formula is passive: selecting or copying it never prepares an editor.
    if (props.node.attrs.lockedSource || props.node.attrs.locked) return;
    // Keep the real reading wrapper in normal flow until the input's ink is
    // painted. The staged React node owns no layout or pointer surface; focus
    // stays on the noneditable reading wrapper until explicit publication.
    staged = true;
    keyboardEntry = !event;
    wrapper.querySelector(".scient-latex-math-admission-hint")?.remove();
    const glyph =
      event && bounds ? hitGlyph(preview.shadowRoot, event.clientX, event.clientY) : null;
    const grid =
      display && event && glyph && preview.shadowRoot
        ? gridHit(preview.shadowRoot, glyph, event)
        : undefined;
    const character =
      grid ??
      (event && glyph && !glyph.closest(".ML__mtable") ? digitInRun(glyph, event) : undefined);
    const originalInk = character?.rect ?? glyph?.getBoundingClientRect();
    const originalText = character?.digit ?? glyph?.textContent;
    const admissionSignature = signature;
    const admittedNode = props.node;
    const admissionStarted = performance.now();
    const hint = dom.ownerDocument.createElement("span");
    hint.className = "scient-latex-math-admission-hint";
    hint.setAttribute("role", "status");
    hint.textContent = m(msg("Preparing equation editor…"));
    wrapper.append(hint);
    dom.dataset.mathEditorAdmission = "pending";
    const admissionDocument = dom.ownerDocument;
    const superseded = (event: Event) => {
      if (!(event.target instanceof Node) || dom.contains(event.target)) return;
      if (event.type === "focusin" && event.target === props.view.dom) return;
      cancelAdmission?.();
    };
    // Pointer admission owns the keys until the relayed gesture sets the caret.
    // Publishing the field alone still leaves its default selection in place.
    const receiver = admissionDocument.createElement("input");
    receiver.className = "scient-latex-math-receiver";
    receiver.autocomplete = "off";
    receiver.setAttribute("aria-label", hint.textContent);
    wrapper.append(receiver);
    let composing = false;
    type Motion =
      | "moveToMathfieldEnd"
      | "moveToPreviousChar"
      | "moveToNextChar"
      | "extendSelectionBackward"
      | "extendSelectionForward";
    let typedWhileWaiting: (string | { motion: Motion })[] = [];
    const transferOwner = beginGesture?.();
    const checkpoint = () =>
      transferOwner?.record(typedWhileWaiting.filter((item) => typeof item === "string").join(""));
    const retain = () => {
      const text = typedWhileWaiting.filter((key) => typeof key === "string").join("");
      typedWhileWaiting = [];
      if (text) transferOwner?.hold();
    };
    const typeKept = (math: MathfieldElement) => {
      if (!typedWhileWaiting.length) return;
      const before = math.getValue("latex");
      const kept = typedWhileWaiting;
      typedWhileWaiting = [];
      for (const key of kept) {
        if (typeof key === "string")
          math.executeCommand(["typedText", key, { simulateKeystroke: true }]);
        else math.executeCommand(key.motion);
      }
      if (transferOwner && kept.some((item) => typeof item === "string")) {
        const transfer = new CustomEvent("scient-equation-transfer", {
          cancelable: true,
          detail: transferOwner.delivered,
        });
        if (before === math.getValue("latex") || math.dispatchEvent(transfer)) transferOwner.hold();
      }
    };
    const pointerEntry = !!event;
    const waitingKey = (event: KeyboardEvent) => {
      // Selection can refocus the outer editor before MathLive is ready.
      // Only a keyboard entry into this same selected atom owns those keys.
      const { selection } = props.view.state;
      const selectedHost =
        !pointerEntry &&
        staged &&
        event.target === props.view.dom &&
        admissionDocument.activeElement === props.view.dom &&
        props.view.editable &&
        selection instanceof NodeSelection &&
        selection.node === admittedNode &&
        selection.from === props.getPos() &&
        dom.isConnected &&
        props.view.nodeDOM(selection.from) === dom;
      if (!selectedHost && (!(event.target instanceof Node) || !dom.contains(event.target))) {
        cancelAdmission?.();
        return;
      }
      if (composing || event.isComposing || event.keyCode === 229) return;
      if (
        event.key === "End" &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.metaKey
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        typedWhileWaiting.push({ motion: "moveToMathfieldEnd" });
        return;
      }
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        const left = event.key === "ArrowLeft";
        typedWhileWaiting.push({
          motion: event.shiftKey
            ? left
              ? "extendSelectionBackward"
              : "extendSelectionForward"
            : left
              ? "moveToPreviousChar"
              : "moveToNextChar",
        });
        return;
      }
      if (event.key === "Tab" || event.key === "Escape") {
        cancelAdmission?.();
        return;
      }
      if (
        !event.ctrlKey &&
        !event.metaKey &&
        (event.key.length === 1 || ["Backspace", "Delete", "Enter"].includes(event.key))
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        // Backspace only removes the last kept character: nothing in the
        // formula itself is deleted before its editor applies its own rules.
        if (event.key.length === 1) typedWhileWaiting.push(event.key);
        else if (
          event.key === "Backspace" &&
          !event.shiftKey &&
          !event.altKey &&
          typeof typedWhileWaiting.at(-1) === "string"
        ) {
          // A paste or IME commit is one admission event but may hold many
          // characters. Erase one grapheme without crossing a queued motion.
          const pending = typedWhileWaiting.pop() as string;
          if (pending.length > 1) {
            const last = new Intl.Segmenter(undefined, { granularity: "grapheme" })
              .segment(pending)
              .containing(pending.length - 1);
            if (last?.index) typedWhileWaiting.push(pending.slice(0, last.index));
          }
        }
        checkpoint();
      }
    };
    const waitingInput = (event: Event) => {
      if (!(event.target instanceof Node) || !props.view.dom.contains(event.target)) return;
      // A prose caret can replace the initial equation selection before the
      // next animation frame cancels its temporary input receiver.
      if (event.target === props.view.dom) {
        const { selection } = props.view.state;
        if (
          !(selection instanceof NodeSelection) ||
          selection.node !== admittedNode ||
          selection.from !== props.getPos()
        )
          return;
      }
      event.stopImmediatePropagation();
      if (event.target === receiver) {
        if (event.type === "compositionstart") composing = true;
        if (event.type === "compositionend") {
          composing = false;
          const text = (event as CompositionEvent).data;
          if (text) {
            typedWhileWaiting.push(text);
            checkpoint();
          }
          receiver.value = "";
        }
        // Interim IME text belongs only to this temporary native input.
        if (composing || event.type.startsWith("composition")) return;
        if (event instanceof ClipboardEvent && event.type === "paste") {
          const text = event.clipboardData?.getData("text/plain");
          if (text) typedWhileWaiting.push(text);
        }
        if (
          event instanceof InputEvent &&
          event.type === "beforeinput" &&
          event.inputType === "insertText" &&
          event.data &&
          !event.isComposing
        )
          typedWhileWaiting.push(event.data);
        if (event.type === "paste" || event.type === "beforeinput") checkpoint();
      }
      event.preventDefault();
    };
    const inputEvents = [
      "beforeinput",
      "input",
      "paste",
      "drop",
      "compositionstart",
      "compositionupdate",
      "compositionend",
    ];
    const intent = new AbortController();
    const intentCapture = { capture: true, signal: intent.signal };
    for (const type of inputEvents)
      admissionDocument.addEventListener(type, waitingInput, intentCapture);
    // Undo may have focused a different formula whose delayed keyboard sink
    // runs during this pointer handoff. Intercept only that direct transfer,
    // before MathLive's focus handler can select the old occurrence. A newer
    // pointer, Tab or Escape already cancels this listener with the gesture.
    const previousField = admissionDocument.activeElement;
    if (
      pointerEntry &&
      previousField?.tagName === "MATH-FIELD" &&
      props.view.dom.contains(previousField) &&
      !dom.contains(previousField)
    ) {
      admissionDocument.defaultView?.addEventListener(
        "focus",
        (next) => {
          if (
            next.target !== previousField ||
            next.relatedTarget !== receiver ||
            !staged ||
            composing ||
            disposed ||
            !receiver.isConnected
          )
            return;
          const selection = props.view.state.selection;
          if (
            !(selection instanceof NodeSelection) ||
            selection.node !== admittedNode ||
            selection.from !== props.getPos() ||
            props.view.nodeDOM(selection.from) !== dom
          )
            return;
          next.stopImmediatePropagation();
          receiver.focus({ preventScroll: true });
        },
        intentCapture,
      );
    }
    admissionDocument.addEventListener("pointerdown", superseded, intentCapture);
    admissionDocument.addEventListener("focusin", superseded, intentCapture);
    admissionDocument.addEventListener("keydown", waitingKey, intentCapture);
    const stopIntent = () => intent.abort();
    const rollback = (failed = false) => {
      stopIntent();
      retain();
      cancelAnimationFrame(previewFrame);
      cancelPointer?.();
      full?.destroy?.();
      full?.dom.remove();
      full = undefined;
      staged = false;
      cancelAdmission = undefined;
      delete dom.dataset.mathEditorAdmission;
      receiver.remove();
      hint.remove();
      if (failed && !disposed) {
        hint.textContent = m(msg("Equation editor unavailable.")) + " ";
        const retry = dom.ownerDocument.createElement("button");
        retry.type = "button";
        retry.textContent = m(msg("Retry"));
        retry.addEventListener("pointerdown", (event) => event.stopPropagation());
        retry.addEventListener("click", (event) => {
          event.stopPropagation();
          hint.remove();
          enter();
        });
        hint.append(retry);
        wrapper.append(hint);
      }
    };
    cancelAdmission = () => rollback();
    // A reload need not blur or destroy the provisional receiver. The field
    // journal cannot see committed keystrokes until MathLive takes ownership.
    // Use the normal cancellation path so a restored page cannot replay them.
    if (owner.local) {
      admissionDocument.defaultView?.addEventListener("pagehide", () => cancelAdmission?.(), {
        once: true,
        signal: intent.signal,
      });
    }
    try {
      creating = true;
      full = interactive(props);
      full.dom.dataset.mathEditorStaging =
        content && mathReadingPreviewReady(preview) ? "reading" : "true";
      full.dom.setAttribute("aria-hidden", "true");
      dom.dataset.mathEditorDisplay = String(display);
      dom.append(full.dom);
    } catch {
      rollback(true);
      return;
    } finally {
      creating = false;
    }
    let readyPointer: (() => void) | undefined;
    let admissionFrames = 0;
    const publish = (now = false) => {
      if (disposed || !staged || !full || props.editor.isDestroyed) return;
      const configuration = context();
      const value = sourceFor(props.node);
      const selection = props.editor.state.selection;
      if (
        !dom.isConnected ||
        !props.editor.isEditable ||
        props.node !== admittedNode ||
        !(selection instanceof NodeSelection) ||
        selection.from !== props.getPos() ||
        // A command's formula opens whatever setup the insert brought (a package):
        // its editor reads that setup; only reading ink depends on it.
        (!now &&
          admissionSignature !==
            JSON.stringify([
              value,
              display,
              mathReadingPreviewContextId(
                readingMacros(configuration, value, owner.local),
                configuration.colors,
              ),
            ]))
      ) {
        rollback();
        refresh();
        return;
      }
      const math = full.dom.querySelector<MathfieldElement>("math-field");
      if (composing && !now) {
        previewFrame = requestAnimationFrame(() => publish());
        return;
      }
      if (math && (now || math.dataset.scientMathReady === "true")) {
        if (!event) stopIntent();
        releaseReading();
        staged = false;
        cancelAdmission = event ? cancelPointer : undefined;
        hint.remove();
        delete dom.dataset.mathEditorAdmission;
        delete full.dom.dataset.mathEditorStaging;
        full.dom.removeAttribute("aria-hidden");
        const target = full.dom.querySelector<HTMLElement>(".scient-latex-math-preview");
        if (target && content && preview.shadowRoot && mathReadingPreviewReady(preview)) {
          // Only after admission succeeds. The old wrapper is about to leave
          // the document and no longer needs its stylesheet or formula tree.
          const root = target.shadowRoot ?? target.attachShadow({ mode: "open" });
          delete content.dataset.mathPreviewReady;
          root.replaceChildren(...preview.shadowRoot.childNodes);
          content = undefined;
          target.dataset.mathPreviewReady = "true";
        }
        // The staged custom element is already connected. Moving it through
        // replaceChildren would disconnect MathLive and destroy its input model.
        if (owner.local && display && event && field.scrollLeft) {
          // The reading and editing hosts are distinct. Keep the clicked portion
          // exposed for MathLive's shadow hit test on this occurrence only.
          const viewport = math.closest<HTMLElement>(".scient-latex-mathfield");
          if (viewport) viewport.scrollLeft = field.scrollLeft;
        }
        wrapper.remove();
        full.selectNode?.();
        cancelFocus = focusAdmittedMathField(math, props.view.dom);
        if (edge) placeAtEdge(math, edge);
        if (!now && !event) typeKept(math);
        dom.dispatchEvent(new CustomEvent("scient-latex-math-ready", { bubbles: true }));
        // Both the ready event and the composition/timeout poll use this
        // handoff. Avoid a second field query loop while staging.
        if (!intent.signal.aborted) readyPointer?.();
        return;
      }
      if (
        now ||
        math?.dataset.scientMathReady === "failed" ||
        // A busy renderer can consume the deadline before the mounted
        // field's first ink check. Give it the three geometry samples
        // required by readiness, even if this poll runs first each frame.
        (++admissionFrames > 3 && performance.now() - admissionStarted >= 3500)
      ) {
        rollback(true);
        return;
      }
      previewFrame = requestAnimationFrame(() => publish());
    };
    previewFrame = requestAnimationFrame(() => publish());
    // The staged field publishes its own ink readiness. Avoid spending another
    // frame in the receiver when the polling callback already ran this frame.
    // Keep polling for composition, missed signals and the timeout path.
    full.dom.addEventListener(
      "scient-latex-math-ready",
      () => {
        if (
          !staged ||
          composing ||
          !full ||
          full.dom.querySelector<HTMLElement>("math-field")?.dataset.scientMathReady !== "true"
        )
          return;
        cancelAnimationFrame(previewFrame);
        publish();
      },
      { signal: intent.signal },
    );
    // A command's new formula has no reading ink to hand over: its editor renders,
    // opens and takes focus in the command's task, before the next key arrives.
    openNow = () => {
      if (disposed || !staged || !full) return;
      flushSync(() => {});
      full.dom
        .querySelector(".scient-latex-visual-inline-math, .scient-latex-visual-display-math")
        ?.dispatchEvent(new Event(LATEX_OPEN_MATH));
      cancelAnimationFrame(previewFrame);
      publish(true);
    };
    // Move focus first so ProseMirror keeps the logical atom selection
    // without also painting a browser range over the equation during admission.
    if (event) {
      event.preventDefault();
      event.stopImmediatePropagation();
      receiver.focus({ preventScroll: true });
      // Blurring a different field can publish a transaction synchronously.
      if (
        disposed ||
        !staged ||
        !receiver.isConnected ||
        props.getPos() !== position ||
        props.view.state.doc.nodeAt(position) !== admittedNode
      ) {
        cancelAdmission?.();
        return;
      }
    }
    if (
      !(props.editor.state.selection instanceof NodeSelection) ||
      props.editor.state.selection.from !== position
    )
      props.view.dispatch(
        props.view.state.tr.setSelection(NodeSelection.create(props.view.state.doc, position)),
      );
    full.selectNode?.();
    if (admissionDocument.activeElement !== receiver) receiver.focus({ preventScroll: true });
    if (!event) return;
    let released: PointerEvent | undefined;
    let movement: PointerEvent | undefined;
    const moved = (next: PointerEvent) => {
      if (next.pointerId === event.pointerId) movement = next;
    };
    const ended = (next: PointerEvent) => {
      if (next.pointerId === event.pointerId) {
        released = next;
        if (next.type === "pointercancel") cancelAdmission?.();
      }
    };
    const document = dom.ownerDocument;
    const gesture = new AbortController();
    const gestureCapture = { capture: true, signal: gesture.signal };
    document.addEventListener("pointermove", moved, gestureCapture);
    document.addEventListener("pointerup", ended, gestureCapture);
    document.addEventListener("pointercancel", ended, gestureCapture);
    const finishGesture = () => {
      stopIntent();
      cancelAnimationFrame(pointerFrame);
      gesture.abort();
    };
    cancelPointer = () => {
      finishGesture();
      retain();
    };
    let focusStarted: number | undefined;
    const relay = () => {
      if (disposed || props.editor.isDestroyed) {
        cancelPointer?.();
        return;
      }
      const selection = props.editor.state.selection;
      if (
        !dom.isConnected ||
        released?.type === "pointercancel" ||
        !(selection instanceof NodeSelection) ||
        selection.from !== props.getPos()
      ) {
        cancelPointer?.();
        return;
      }
      const math = dom.querySelector<MathfieldElement>("math-field");
      if (staged || !math?.hasFocus()) {
        // Focus can begin only after publish. Mounting the field must not
        // consume its focus budget. The intent listeners still cancel on
        // another click, focus change or selection change.
        focusStarted ??= performance.now();
        if (composing || performance.now() - focusStarted < 3500)
          pointerFrame = requestAnimationFrame(relay);
        else cancelPointer?.();
        return;
      }
      finishGesture();
      cancelAdmission = undefined;
      // Pagination and focus scrolling can translate a formula during admission.
      // Carry the gesture with this occurrence only when its box is congruent.
      // Never scale a point through a different layout or another formula.
      const box = math.getBoundingClientRect();
      const translated =
        bounds &&
        bounds.width > 0 &&
        bounds.height > 0 &&
        Math.abs(bounds.width - box.width) < 0.5 &&
        Math.abs(bounds.height - box.height) < 0.5;
      const digit =
        grid && math.shadowRoot && !movement && bounds && Math.abs(bounds.height - box.height) < 0.5
          ? grid.resolve(math.shadowRoot)
          : undefined;
      const dx =
        digit && grid
          ? digit.getBoundingClientRect().left - grid.rect.left
          : translated
            ? box.left - bounds.left
            : 0;
      const dy = (digit || translated) && bounds ? box.top - bounds.top : 0;
      const x = event.clientX + dx;
      const y = event.clientY + dy;
      const top = math.shadowRoot?.elementFromPoint(x, y);
      const queued = typedWhileWaiting.length > 0;
      const ink =
        (queued || overhang) && (digit || translated) ? hitGlyph(math.shadowRoot, x, y) : undefined;
      // Only look through the exact overflow observed at pointerdown.
      // Reject a new overlay, a moved box or a changed formula as usual.
      const hit =
        overhang &&
        top === overhang &&
        !containsPoint(overhang, x, y) &&
        containsPoint(math, x, y) &&
        ink &&
        ink.textContent === originalText
          ? ink
          : top;
      const actual = ink?.getBoundingClientRect();
      const atom = ink?.getAttribute("data-atom-id");
      // Never feed buffered text to the default caret or a generic content
      // fallback. Require the same occurrence, ink, geometry and final slot.
      if (
        queued &&
        ((grid && digit !== ink) ||
          !originalInk ||
          !actual ||
          !atom ||
          originalText !== ink?.textContent ||
          !math.shadowRoot?.contains(hit ?? null) ||
          props.node !== admittedNode ||
          !props.editor.isEditable ||
          math.readOnly ||
          Math.abs(originalInk.x + dx - actual.x) >= 0.5 ||
          Math.abs(originalInk.y + dy - actual.y) >= 0.5 ||
          Math.abs(originalInk.width - actual.width) >= 0.5 ||
          Math.abs(originalInk.height - actual.height) >= 0.5)
      ) {
        retain();
        math.blur();
        return;
      }
      const offset = queued ? math.getOffsetFromPoint(x, y) : -1;
      // The user can scroll while React admits the editor. ShadowRoot hit
      // testing can then return another host at the original coordinates.
      // Complete the handoff inside its original math field only.
      const target =
        hit && (math.shadowRoot?.contains(hit) || math.contains(hit))
          ? hit
          : (math.shadowRoot?.querySelector(".ML__content") ?? math);
      target.dispatchEvent(
        new PointerEvent("pointerdown", {
          ...pointerInput(event, dx, dy),
          bubbles: true,
          composed: true,
        }),
      );
      if (movement)
        math.dispatchEvent(
          new PointerEvent("pointermove", {
            ...pointerInput(movement, dx, dy),
            bubbles: true,
            composed: true,
          }),
        );
      if (released)
        math.dispatchEvent(
          new PointerEvent(released.type, {
            ...pointerInput(released, dx, dy),
            bubbles: true,
            composed: true,
          }),
        );
      if (
        queued &&
        (!math.hasFocus() ||
          !math.isConnected ||
          disposed ||
          props.node !== admittedNode ||
          !atom ||
          !mathCaretAtHit(math, offset, atom))
      ) {
        retain();
        if (math.hasFocus()) math.blur();
        return;
      }
      typeKept(math);
      if (import.meta.env.DEV) recordEquationHandoff(event, queued, math);
    };
    readyPointer = relay;
  };
  const reader: Reader = { dom, refresh, enter, reveal, numbers: display ? numbers : undefined };
  owner.add(reader);
  refresh();
  const open = (event: Event) => {
    if (event.target !== dom) return;
    enter();
    openNow?.();
  };
  dom.addEventListener(LATEX_OPEN_MATH, open);
  return {
    dom,
    contentDOM: null,
    update(node, decorations, innerDecorations) {
      if (node.type !== props.node.type) return false;
      if (staged && node !== props.node) cancelAdmission?.();
      props = { ...props, node, decorations, innerDecorations };
      if (full) return full.update?.(node, decorations, innerDecorations) ?? false;
      refresh();
      return true;
    },
    selectNode() {
      if (props.view.state.selection instanceof LatexWholeObjectSelection) {
        wrapper.setAttribute("data-document-selected", "");
        full?.selectNode?.();
        return;
      }
      const intent = entry.get(props.view);
      const edge =
        intent && intent.doc === props.view.state.doc && intent.pos === props.getPos()
          ? intent.edge
          : undefined;
      if (edge) entry.delete(props.view);
      const mounted = edge && !staged && full?.dom.querySelector<MathfieldElement>("math-field");
      enter(undefined, edge);
      full?.selectNode?.();
      if (edge && mounted && mounted.isConnected && !mounted.readOnly) {
        placeAtEdge(mounted, edge);
        cancelFocus?.();
        cancelFocus = focusAdmittedMathField(mounted, props.view.dom);
      }
    },
    deselectNode() {
      wrapper.toggleAttribute(
        "data-document-selected",
        props.decorations.some((decoration) => decoration.spec.latexDocumentSelected === true),
      );
      full?.deselectNode?.();
    },
    stopEvent(event) {
      return full?.stopEvent?.(event) ?? false;
    },
    ignoreMutation(mutation) {
      // The outer atom owns admission/removal of its passive wrapper. The
      // delegated React view owns only its nested DOM, so it cannot classify
      // these mutations or native selection would be reread during handoff.
      if (
        mutation.type !== "selection" &&
        (mutation.target === dom || wrapper.contains(mutation.target))
      )
        return true;
      return full?.ignoreMutation?.(mutation) ?? mutation.type !== "selection";
    },
    destroy() {
      disposed = true;
      dom.removeEventListener(LATEX_OPEN_MATH, open);
      cancelFocus?.();
      cancelAdmission?.();
      cancelAnimationFrame(previewFrame);
      cancelPointer?.();
      if (full) full.destroy?.();
      else releaseReading();
    },
  };
}

function pointerInput(event: PointerEvent, dx: number, dy: number): PointerEventInit {
  return {
    pointerId: event.pointerId,
    pointerType: event.pointerType,
    isPrimary: event.isPrimary,
    clientX: event.clientX + dx,
    clientY: event.clientY + dy,
    button: event.button,
    buttons: event.buttons,
    shiftKey: event.shiftKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
  };
}

function createOwner(editor: Editor, root: HTMLElement) {
  const local = liveEnabled();
  const members = new Set<Reader>();
  const displays = new Set<Reader>();
  const nodes = new WeakMap<Element, Reader>();
  let presentation = latexReferencePresentation(editor.state);
  const refresh = () => {
    for (const member of members) member.refresh();
  };
  const transaction = () => {
    const next = latexReferencePresentation(editor.state);
    if (next === presentation) return;
    presentation = next;
    // The static converter has no counter inputs. Only the separate display
    // number bands depend on reference presentation. Never restart admission
    // because a heading changed while an equation had the composing receiver.
    for (const display of displays) display.numbers?.();
  };
  const pointer = (event: PointerEvent) => {
    if (
      event
        .composedPath()
        .some(
          (target) =>
            target instanceof Element && target.closest(".scient-latex-math-admission-hint"),
        )
    )
      return;
    if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey)
      return;
    for (const target of event.composedPath()) {
      if (!(target instanceof Element)) continue;
      const member = nodes.get(target);
      if (!member) continue;
      // A fraction's font box can extend into the next line. Chromium
      // may hit the lower numerator above its own inline box. Prefer the
      // single inline preview containing both the point and a real glyph.
      if (target.classList.contains("node-latexInlineMath")) {
        const { clientX: x, clientY: y } = event;
        const preview = target.querySelector(".scient-latex-math-preview");
        if (preview && !target.querySelector("math-field") && !containsPoint(preview, x, y)) {
          const candidates = root.ownerDocument
            .elementsFromPoint(x, y)
            .filter(
              (el) =>
                el.classList.contains("scient-latex-math-preview") &&
                root.contains(el) &&
                containsPoint(el, x, y) &&
                hitGlyph(el.shadowRoot, x, y),
            );
          const other =
            candidates.length === 1 ? candidates[0]!.closest(".node-latexInlineMath") : null;
          const owner =
            other instanceof HTMLElement && !other.querySelector("math-field")
              ? nodes.get(other)
              : undefined;
          if (owner) {
            owner.enter(event, undefined, preview);
            return;
          }
        }
      }
      member.enter(event);
      return;
    }
  };
  const revealAll = () => {
    for (const member of members) member.reveal();
  };
  if (local) root.ownerDocument.defaultView?.addEventListener("beforeprint", revealAll);
  root.addEventListener("pointerdown", pointer, true);
  editor.on("transaction", transaction);
  return {
    refresh,
    local,
    compact: !local && compactMathEnabled(),
    add(member: Reader) {
      members.add(member);
      if (member.numbers) displays.add(member);
      nodes.set(member.dom, member);
    },
    remove(member: Reader) {
      members.delete(member);
      displays.delete(member);
      nodes.delete(member.dom);
      if (members.size) return;
      if (local) root.ownerDocument.defaultView?.removeEventListener("beforeprint", revealAll);
      root.removeEventListener("pointerdown", pointer, true);
      editor.off("transaction", transaction);
      owners.delete(editor);
    },
  };
}
