import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentPropsWithoutRef,
} from "react";
import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { msg } from "gt-react";
import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/scient/bidi/englishInterfaceMessages";
import { shortcutLetter } from "../keyboard/keys";
import { useLatexActionNotice } from "./latexObjectAuthoring";
import { afterEditorPaint } from "./afterEditorPaint";
import { latexGainsBlankLine } from "./latexSourceSyntax";
import { latexProseBeforeInput, latexProseCompositionEnd } from "./latexProseInput";
import { createEditorBackgroundTask } from "./editorBackgroundTask";
import { installLatexTextSelectionSession } from "./latexTextSelectionSession";
import { createLatexFieldJournal } from "./latexFieldJournal";
import {
  latexKeptAll,
  latexKeptEnds,
  latexKeptThrough,
  type LatexKeptRuns,
} from "./latexEditRanges";

export const LatexDraftContext = createContext<{
  reportDraft: (id: string, pending: boolean, cell?: HTMLElement) => void;
  undo: (redo: boolean) => void;
  commit?: (change: () => void | boolean) => boolean;
  saveError?: string | null;
}>({
  reportDraft: (_id: string, _pending: boolean) => {},
  undo: (_redo: boolean) => {},
});

/** Apply an accepted grouped edit without publishing each field separately. */
export function replaceLatexFieldDraft(field: HTMLElement, value: string): void {
  field.dispatchEvent(new CustomEvent("scient-latex-replace-field-draft", { detail: value }));
}

/**
 * What one input kept: from where the selection started or the caret ended, whichever is
 * first, to where the caret ended, it changed. Null when unknown, or the text around it does
 * not bear that out.
 */
function inputKept(
  before: { readonly text: string; readonly start: number; readonly history: boolean } | null,
  text: string,
  caret: number | null,
): LatexKeptRuns | null {
  if (!before || before.history || caret === null) return null;
  const prefix = Math.min(before.start, caret);
  const suffix = text.length - caret;
  return prefix + suffix <= Math.min(before.text.length, text.length) &&
    before.text.slice(0, prefix) === text.slice(0, prefix) &&
    before.text.slice(before.text.length - suffix) === text.slice(caret)
    ? latexKeptEnds(prefix, suffix, before.text.length, text.length)
    : null;
}

/** Whether the input would leave a blank line in `field`, where TeX ends a command's argument. */
function endsLatexArgument(field: HTMLTextAreaElement, event: InputEvent) {
  const entered =
    event.inputType === "insertLineBreak"
      ? "\n"
      : (event.data ?? event.dataTransfer?.getData("text/plain") ?? "").replace(/\r\n?/gu, "\n");
  if (!entered.includes("\n")) return false;
  const before = /\n?[\t ]*$/u.exec(field.value.slice(0, field.selectionStart))![0];
  const after = /^[\t ]*\n?/u.exec(field.value.slice(field.selectionEnd))![0];
  return /\n[\t ]*\n/u.test(before + entered + after);
}

/** The nearest state in the history's direction from `at` whose text is `text`, else -1. */
function historyState(
  states: readonly { readonly text: string }[],
  at: number,
  text: string,
  direction: "undo" | "redo",
) {
  const step = direction === "undo" ? -1 : 1;
  for (let index = at + step; index >= 0 && index < states.length; index += step)
    if (states[index]!.text === text) return index;
  return -1;
}

/** Records the `text` an input left in the field; returns the runs it kept. */
function recordText(
  run: { states: { text: string; kept: LatexKeptRuns | null }[]; at: number },
  text: string,
  kept: LatexKeptRuns | null,
  history: "undo" | "redo" | null,
): LatexKeptRuns | null {
  const found = history ? historyState(run.states, run.at, text, history) : -1;
  if (found >= 0) {
    // Undo and Redo bring back an earlier text with the runs it kept.
    run.at = found;
    return run.states[found]!.kept;
  }
  // An Undo to a text this run never had has lost its runs: none is known kept.
  const known = history ? [] : kept;
  run.states.splice(run.at + 1, Infinity, { text, kept: known });
  run.at = run.states.length - 1;
  return known;
}

/**
 * Runs an editing command in `element`, so that the browser's own undo history holds it;
 * `running` is true meanwhile.
 */
function runFieldCommand(
  element: HTMLTextAreaElement,
  running: { current: boolean },
  command: string,
  text?: string,
) {
  // A command edits whatever has focus.
  if (element.ownerDocument.activeElement !== element) return false;
  running.current = true;
  try {
    return element.ownerDocument.execCommand(command, false, text);
  } finally {
    running.current = false;
  }
}

type Props = Omit<ComponentPropsWithoutRef<"textarea">, "value" | "onChange"> & {
  value: string;
  /** `kept` are the runs of `value` the new text keeps; null when that is unknown. */
  onValueChange: (value: string, fieldId?: string, kept?: LatexKeptRuns | null) => void;
  commitOn?: "idle" | "blur";
  /** An extra delete press in an empty field returns to its owning object. */
  onRemoveEmpty?: (direction: -1 | 1) => void;
  /** Scoped to a document and field; only unacknowledged input is journaled here. */
  draftKey?: string | undefined;
  /**
   * Prose, where a typed `'` is the apostrophe TeX prints for it. It is one TeX argument, which a
   * blank line would end, unless it holds `paragraphs`.
   */
  prose?: boolean | "paragraphs";
};

export function restoredLatexFieldDraft(key: string | undefined, value: string): string {
  if (!key) return value;
  try {
    const entry: unknown = JSON.parse(localStorage.getItem(`scient.latex.field:${key}`) ?? "null");
    if (
      entry &&
      typeof entry === "object" &&
      "base" in entry &&
      "text" in entry &&
      entry.base === value &&
      typeof entry.text === "string"
    )
      return entry.text;
  } catch {
    /* Storage is optional; live editing still works. */
  }
  return value;
}

/** The focused field owns exact text and composition. Source acknowledgements never replace it. */
export function LatexTextField({
  value,
  onValueChange,
  draftKey,
  commitOn = "idle",
  onBlur,
  onCompositionStart,
  onCompositionEnd,
  onInput,
  onKeyDown,
  onRemoveEmpty,
  prose = false,
  ...props
}: Props) {
  const [journal] = useState(createLatexFieldJournal);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the draft key and value into the external field journal store
  useLayoutEffect(() => journal.observe(draftKey, value), [journal, draftKey, value]);
  const [draft, setDraft] = useState(() => restoredLatexFieldDraft(draftKey, value));
  const previousValue = useRef(value);
  const pending = useRef<{
    key: string | undefined;
    base: string;
    text: string;
    kept: LatexKeptRuns | null;
    /** The editor took this text into its document; its value has not come back yet. */
    published?: true;
  } | null>(draft === value ? null : { key: draftKey, base: value, text: draft, kept: null });
  // The text and selection before the input being read, from `beforeinput`.
  const beforeInput = useRef<{
    text: string;
    start: number;
    end: number;
    history: boolean;
    redo: boolean;
  } | null>(null);
  // Each text since the source was last accepted, with the runs it kept: Undo returns to one.
  const run = useRef<{
    key: string | undefined;
    base: string;
    states: { text: string; kept: LatexKeptRuns | null }[];
    at: number;
  } | null>(null);
  const notice = useLatexActionNotice();
  const [publication] = useState(() => createEditorBackgroundTask(180));
  const refuseBlankLine = useStableCallback(() => {
    // Accepting text clears the notice, so the text typed before this is published first.
    publication.flush();
    notice(m(msg("This edit is unavailable in Visual. Edit this part in Source.")));
  });
  const composing = useRef(false);
  // The text and selection a composition started from.
  const beforeComposition = useRef<{ text: string; start: number; end: number } | null>(null);
  // True while the field edits its own text below: those inputs are not the user's.
  const editingText = useRef(false);
  /** Puts back what the field held `before`, as an edit Undo can step over. */
  const putBack = (
    element: HTMLTextAreaElement,
    before: { text: string; start: number; end: number } | null,
  ) => {
    const text = before?.text ?? draft.replace(/\r\n?/gu, "\n");
    const left = element.value;
    const shorter = Math.min(left.length, text.length);
    let prefix = 0;
    while (prefix < shorter && left[prefix] === text[prefix]) prefix += 1;
    let suffix = 0;
    while (suffix < shorter - prefix && left.at(-1 - suffix) === text.at(-1 - suffix)) suffix += 1;
    element.setSelectionRange(prefix, left.length - suffix);
    const taken = text.slice(prefix, text.length - suffix);
    runFieldCommand(element, editingText, taken ? "insertText" : "delete", taken);
    if (element.value !== text) element.value = text;
    if (before) element.setSelectionRange(before.start, before.end);
  };
  const gainsBlank = (
    element: HTMLTextAreaElement,
    before: { readonly text: string } | null,
  ): boolean => prose === true && latexGainsBlankLine(element.value, before?.text ?? draft);
  /**
   * Takes back an input that left a blank line, such as a word deleted between two line ends;
   * true when nothing is left of it. What was typed before it stays pending.
   */
  const settleInput = useStableCallback((element: HTMLTextAreaElement, inputType?: string) => {
    if (editingText.current) return true;
    const before = beforeInput.current;
    if (composing.current || !gainsBlank(element, before)) return false;
    if (inputType?.startsWith("history")) {
      // A refused edit and what took it back are steps of the browser's history, whatever
      // brought Undo or Redo here: it goes on past both, to the next text the field shows.
      const command = inputType === "historyUndo" ? "undo" : "redo";
      while (gainsBlank(element, before) || element.value === before?.text) {
        const shown = element.value;
        // Some browsers report success at the end of their history.
        if (!runFieldCommand(element, editingText, command) || element.value === shown) break;
      }
      if (!gainsBlank(element, before) && element.value !== before?.text) return false;
    }
    beforeInput.current = null;
    if (gainsBlank(element, before)) {
      putBack(element, before);
      refuseBlankLine();
    } else if (before) element.setSelectionRange(before.start, before.end);
    return true;
  });
  const field = useRef<HTMLTextAreaElement>(null);
  const cancelJournal = useRef<(() => void) | null>(null);
  const publish = useRef(onValueChange);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the publish callback for deferred publication to call
  useLayoutEffect(() => {
    publish.current = onValueChange;
  }, [onValueChange]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the deferred publication task on unmount
  useEffect(() => () => publication.cancel(), [publication]);
  const owner = useRef({ key: draftKey, value });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps a ref mirroring the owning draft key and value for deferred publication to read
  useLayoutEffect(() => {
    owner.current = { key: draftKey, value };
  }, [draftKey, value]);
  /** Publishes the pending draft; whether it was published and accepted. */
  const publishPending = (): boolean => {
    const entry = pending.current;
    if (
      !entry ||
      composing.current ||
      entry.key !== owner.current.key ||
      entry.base !== owner.current.value
    )
      return false;
    if (entry.published) return true;
    // Only a known range is published; without one the change carries no edit.
    const fieldId = commitOn === "blur" ? id : undefined;
    const change = () =>
      entry.kept
        ? publish.current(entry.text, fieldId, entry.kept)
        : fieldId === undefined
          ? publish.current(entry.text)
          : publish.current(entry.text, fieldId);
    if (!commit) {
      change();
      return true;
    }
    // A handler may return without writing (an invalid label, an unwritable literal): only a
    // changed document shows the editor took the text.
    const editor = field.current?.closest<TiptapEditorHTMLElement>(".ProseMirror")?.editor;
    const doc = editor?.state.doc;
    if (commit(change)) {
      // The value echoing this text arrives with the next render. Until then nothing here is
      // unfinished, so Save and Build that finish input in this task may proceed.
      if (pending.current === entry && editor && editor.state.doc !== doc) {
        pending.current = { ...entry, published: true };
        reportDraft(id, false);
      }
      return true;
    }
    // A refused edit is not kept on screen: the field shows what the source holds.
    publication.cancel();
    cancelJournal.current?.();
    cancelJournal.current = null;
    pending.current = null;
    run.current = null;
    reportDraft(id, false);
    journal.clear(entry.key);
    setDraft(owner.current.value);
    return false;
  };
  const schedule = () => {
    if (commitOn === "idle") publication.schedule(publishPending);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- installs the text selection session on the textarea DOM node until unmount
  useEffect(() => {
    const element = field.current;
    if (!element?.closest(".scient-latex-visual-document")) return;
    return installLatexTextSelectionSession(element);
  }, []);
  const id = useId();
  const { reportDraft, undo, commit } = useContext(LatexDraftContext);
  /**
   * Publishes the pending draft as its own step before an undo. The document has it at
   * once, so the draft is settled here: the undo's text is then adopted as any other.
   */
  const publishBeforeUndo = () => {
    const text = pending.current?.text;
    if (text === undefined || !publishPending()) return false;
    pending.current = null;
    reportDraft(id, false);
    journal.clear(draftKey);
    previousValue.current = text;
    return true;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for replace-field-draft events on the textarea DOM node until unmount
  useEffect(() => {
    const element = field.current;
    const replace = (event: Event) => {
      if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
      publication.cancel();
      cancelJournal.current?.();
      cancelJournal.current = null;
      composing.current = false;
      pending.current = null;
      // The replaced text is no longer unfinished input: without this the
      // document stays "editing" and cannot be saved, built or exported.
      reportDraft(id, false);
      setDraft(event.detail);
      if (element) element.value = event.detail;
      journal.clear(draftKey);
    };
    const read = (event: InputEvent) => {
      if (editingText.current) return;
      if (element && prose === true && endsLatexArgument(element, event)) {
        event.preventDefault();
        refuseBlankLine();
        return;
      }
      if (element && prose && latexProseBeforeInput(element, event)) return;
      if (element)
        beforeInput.current = {
          text: element.value,
          start: element.selectionStart,
          end: element.selectionEnd,
          history: event.inputType.startsWith("history"),
          redo: event.inputType === "historyRedo",
        };
    };
    element?.addEventListener("scient-latex-replace-field-draft", replace);
    element?.addEventListener("beforeinput", read);
    // Before React, which would set the field's text and so end the browser's undo history.
    const settle = (event: Event) => {
      if (element && settleInput(element, (event as InputEvent).inputType)) event.stopPropagation();
    };
    element?.addEventListener("input", settle);
    return () => {
      element?.removeEventListener("scient-latex-replace-field-draft", replace);
      element?.removeEventListener("beforeinput", read);
      element?.removeEventListener("input", settle);
    };
  }, [draftKey, id, journal, prose, publication, refuseBlankLine, reportDraft, settleInput]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persists pending input to the journal on pagehide and checkpoint window events until unmount
  useEffect(() => {
    const persist = () => {
      cancelJournal.current?.();
      cancelJournal.current = null;
      const entry = pending.current;
      if (!entry?.key) return;
      journal.write(entry.key, entry.base, entry.text);
    };
    window.addEventListener("pagehide", persist);
    const checkpoint = (event: Event) => {
      const key = pending.current?.key;
      if (event instanceof CustomEvent && key?.startsWith(`${event.detail}:`)) persist();
    };
    window.addEventListener("scient-latex-checkpoint-fields", checkpoint);
    return () => {
      window.removeEventListener("pagehide", persist);
      window.removeEventListener("scient-latex-checkpoint-fields", checkpoint);
      persist();
    };
  }, [journal]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports draft state to the draft context registry
  useLayoutEffect(() => {
    reportDraft(id, pending.current !== null || composing.current);
  }, [id, reportDraft]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears this field draft report from the draft context registry on unmount
  useEffect(() => () => reportDraft(id, false), [id, reportDraft]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reconciles the textarea DOM value and draft with externally changed values, retaining the caret
  useLayoutEffect(() => {
    if (
      pending.current !== null &&
      pending.current.key === draftKey &&
      value === pending.current.text &&
      draft === value &&
      !composing.current
    ) {
      pending.current = null;
      reportDraft(id, false);
      journal.clear(draftKey);
    } else if (
      previousValue.current !== value &&
      (pending.current === null || pending.current.published) &&
      !composing.current
    ) {
      // Published text the source has since replaced is no longer this field's input.
      if (pending.current) {
        pending.current = null;
        journal.clear(draftKey);
      }
      // Nor are the texts typed before it, which the browser's history no longer holds.
      run.current = null;
      const element = field.current;
      const focused = element === document.activeElement;
      const start = element?.selectionStart ?? 0;
      const end = element?.selectionEnd ?? start;
      setDraft(value);
      if (focused && element) {
        // An external change or Undo has new text; retain the nearest caret position.
        element.value = value;
        element.setSelectionRange(Math.min(start, value.length), Math.min(end, value.length));
      }
    }
    previousValue.current = value;
  }, [draft, draftKey, value, id, journal, reportDraft]);
  const retain = (
    text: string,
    step: LatexKeptRuns | null,
    history: "undo" | "redo" | null = null,
  ) => {
    // The field shows line breaks as LF.
    const shown = value.replace(/\r\n?/gu, "\n");
    const entry = pending.current ?? {
      key: draftKey,
      base: value,
      text: value,
      kept: latexKeptAll(shown.length),
    };
    const states =
      run.current && run.current.key === draftKey && run.current.base === value
        ? run.current
        : {
            key: draftKey,
            base: value,
            states: [{ text: shown, kept: latexKeptAll(shown.length) }],
            at: 0,
          };
    run.current = states;
    // Several inputs before one publication: what none of them changed is unchanged.
    const through = entry.kept && step ? latexKeptThrough(entry.kept, step) : null;
    const kept = recordText(states, text, through, history);
    pending.current =
      !composing.current && entry.key === draftKey && entry.base === value && text === value
        ? null
        : { key: entry.key, base: entry.base, text, kept };
    if (pending.current === null) journal.clear(draftKey);
    reportDraft(id, pending.current !== null || composing.current);
    setDraft(text);
    if (draftKey) {
      cancelJournal.current?.();
      cancelJournal.current = afterEditorPaint(() => {
        cancelJournal.current = null;
        const entry = pending.current;
        if (!entry?.key) return;
        journal.write(entry.key, entry.base, entry.text);
      });
    }
  };
  return (
    <textarea
      {...props}
      ref={field}
      value={draft}
      data-empty={draft.trim() === "" || undefined}
      data-local-draft={draft !== value || undefined}
      onKeyDown={(event) => {
        if (
          onRemoveEmpty &&
          !props.disabled &&
          !event.nativeEvent.isComposing &&
          !composing.current &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.shiftKey &&
          (event.key === "Backspace" || event.key === "Delete") &&
          event.currentTarget.value.trim() === ""
        ) {
          event.preventDefault();
          event.stopPropagation();
          replaceLatexFieldDraft(event.currentTarget, "");
          onRemoveEmpty(event.key === "Backspace" ? -1 : 1);
          return;
        }
        if (commitOn === "blur" && event.key === "Enter" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          publishPending();
          return;
        }
        const key = shortcutLetter(event);
        if (
          !event.nativeEvent.isComposing &&
          (event.ctrlKey || event.metaKey) &&
          (key === "z" || key === "y")
        ) {
          event.stopPropagation();
          // Typing not yet published is published first, as its own step, however soon the
          // undo came; input that cannot be published yet stays in the native field's history,
          // where text undone to the source's own can also be redone.
          const redo = key === "y" || event.shiftKey;
          const states = run.current;
          if (
            redo &&
            commitOn === "blur" &&
            states &&
            states.key === draftKey &&
            states.base === value &&
            states.at < states.states.length - 1
          )
            return;
          if (draft === value || (commitOn === "idle" && publishBeforeUndo())) {
            event.preventDefault();
            undo(redo);
          }
          return;
        }
        onKeyDown?.(event);
      }}
      onChange={(event) => {
        const element = event.currentTarget;
        // A field left while its input was still being handled changes before it is settled.
        if (settleInput(element)) return;
        const text = element.value;
        const caret = element.selectionStart === element.selectionEnd ? element.selectionEnd : null;
        const history = beforeInput.current?.history
          ? beforeInput.current.redo
            ? "redo"
            : "undo"
          : null;
        retain(text, inputKept(beforeInput.current, text, caret), history);
        beforeInput.current = null;
        if (!composing.current) schedule();
      }}
      onInput={onInput}
      onCompositionStart={(event) => {
        composing.current = true;
        const { value: text, selectionStart: start, selectionEnd: end } = event.currentTarget;
        beforeComposition.current = { text, start, end };
        reportDraft(id, true);
        publication.cancel();
        onCompositionStart?.(event);
      }}
      onCompositionEnd={(event) => {
        composing.current = false;
        const element = event.currentTarget;
        // Composed text becomes prose once the composition ends.
        if (prose) latexProseCompositionEnd(element, event.data);
        const refused = gainsBlank(element, beforeComposition.current);
        if (refused) putBack(element, beforeComposition.current);
        beforeComposition.current = null;
        const text = element.value;
        // A refused composition is taken back, as Undo would.
        if (refused) retain(text, null, "undo");
        else retain(text, text === pending.current?.text ? latexKeptAll(text.length) : null);
        schedule();
        // Starting the composition held back the text before it, which goes first here too.
        if (refused) refuseBlankLine();
        onCompositionEnd?.(event);
      }}
      onBlur={(event) => {
        publication.cancel();
        publishPending();
        // The browser's history is the document's again once the field is left.
        if (commitOn === "blur" && !pending.current) run.current = null;
        onBlur?.(event);
      }}
    />
  );
}
