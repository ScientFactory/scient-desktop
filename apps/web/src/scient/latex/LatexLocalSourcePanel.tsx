import {
  createContext,
  useContext,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { T, useGT } from "gt-react";
import { projectLatexVisualDocument } from "./latexVisualDocument";
import { LatexProsePreview } from "./LatexProsePreview";
import { LatexPanelSketch } from "./LatexPanelSketch";
import { withOccurrenceKeys } from "./latexOccurrenceKeys";
import { drawingPreview } from "./LatexDrawingPreview";
import { readProtectedBlock } from "./latexReadingBlock";
import { plotNumber, relocateParameters, restoreLines, type LocalSlot } from "./latexLocalSource";
import "./latexLocalSource.css";

export const LocalArtworkContext = createContext<{ target: Element; outlet: HTMLElement } | null>(
  null,
);

// Only the selected artwork may mount its existing explicit consent controls.
export function ArtworkTools({
  root,
  children,
}: {
  root: { current: HTMLElement | null };
  children: ReactNode;
}) {
  const panel = useContext(LocalArtworkContext);
  return panel && root.current?.contains(panel.target)
    ? createPortal(children, panel.outlet)
    : null;
}

function Preview({ text, setup }: { text: string; setup: string }) {
  if (text.length > 16384) return <pre>{text}</pre>;
  if (text.startsWith("\\begin{tikzpicture}")) return <LatexPanelSketch source={text} />;
  const picture = text.includes("\\pattern") && drawingPreview(text, setup, false);
  if (picture) return picture;
  if (/\\(?:input|include|write|href|url|def|html|filecontents)/u.test(text))
    return <pre>{text}</pre>;
  if (text.startsWith("\\[") && text.endsWith("\\]"))
    return <LatexProsePreview source={"$" + text.slice(2, -2).trim() + "$"} rootSource={setup} />;
  // A numbered equation previews as its formula; its label is not part of the picture.
  const equation = /^\\begin\{(equation\*?|displaymath)\}([\s\S]*)\\end\{\1\}$/u.exec(text);
  if (equation)
    return (
      <LatexProsePreview
        source={"$" + equation[2]!.replace(/\\label\{[^{}]*\}/gu, "").trim() + "$"}
        rootSource={setup}
      />
    );
  if (/^\\[A-Za-z]+\{[^{}%\\]+\}$/u.test(text)) {
    const call = projectLatexVisualDocument(text, 0, setup).blocks[0]?.node.content?.[0];
    if (call?.attrs?.name === "proseMacro" && call.attrs.raw === text)
      return <LatexProsePreview source={call.attrs.linkText} rootSource={setup} />;
  }
  const reading = readProtectedBlock(text);
  if (reading?.layout === "code") return <pre>{reading.runs.map((run) => run.text).join("")}</pre>;
  if (reading)
    return (
      <>
        {withOccurrenceKeys(reading.runs, (run) => run.style + ":" + run.text).map(
          ({ value: run, key }) => (
            <span key={key}>{run.text}</span>
          ),
        )}
      </>
    );
  return <LatexProsePreview source={text} rootSource={setup} />;
}

// The image can finish loading or fail while the panel stays open.
function usePreviewUnavailable(anchor: HTMLElement | null) {
  return useSyncExternalStore(
    (notify) => {
      if (!anchor) return () => {};
      const observer = new MutationObserver(notify);
      observer.observe(anchor, { attributeFilter: ["data-latex-preview-state"] });
      return () => observer.disconnect();
    },
    () => anchor?.dataset.latexPreviewState === "unavailable",
    () => false,
  );
}

export function LatexLocalSourcePanel({
  onOutlet,
  ...p
}: {
  path: string;
  from: number;
  original: string;
  draft: string;
  readOnly: boolean;
  pending: boolean;
  setup: string;
  slots: LocalSlot[];
  schematic: boolean;
  error: string | null;
  anchor: HTMLElement | null;
  onOutlet: (node: HTMLDivElement | null) => void;
  onChange: (text: string) => void;
  onApply: () => void;
  onClose: () => void;
  onReveal?: (() => void) | undefined;
  onRemove?: (() => void) | undefined;
}) {
  const gt = useGT();
  const field = useRef<HTMLTextAreaElement>(null);
  const [confirm, setConfirm] = useState(false);
  const previewUnavailable = usePreviewUnavailable(p.anchor);
  const focusSource = useEffectEvent((_anchor: HTMLElement | null) => {
    const input = field.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.setSelectionRange(0, 0);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the DOM input and reset selection for each source anchor.
  useLayoutEffect(() => focusSource(p.anchor), [p.anchor]);
  // Resolve offsets against this draft only if every non-argument byte is unchanged.
  const slots = relocateParameters(p.slots, p.original, p.draft);
  const invalidCoordinate = (slot: LocalSlot) =>
    !!slot.coordinate && !plotNumber.test(p.draft.slice(slot.from, slot.to));
  const invalid = slots.some(invalidCoordinate);
  const title = p.readOnly ? gt`View LaTeX` : gt`Edit LaTeX`;
  return (
    <section
      className="scient-local-panel scient-latex-dock-tool"
      role="dialog"
      aria-label={title}
      data-keybinding-capture=""
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          p.onClose();
        }
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !p.readOnly) {
          event.preventDefault();
          if (!invalid) p.onApply();
        }
      }}
    >
      <header>
        <strong>{title}</strong>
        <span dir="auto">
          {p.path} · {p.from}
        </span>
        {p.schematic && (
          <span>
            <T>Schematic</T>
          </span>
        )}
        {p.onReveal && (
          <button type="button" onClick={p.onReveal}>
            <T>Open Source</T>
          </button>
        )}
      </header>
      <div className="scient-local-content">
        <textarea
          ref={field}
          dir="ltr"
          aria-label={gt`Selection LaTeX`}
          readOnly={p.readOnly || p.pending}
          spellCheck={false}
          autoCorrect="off"
          autoCapitalize="off"
          value={p.draft}
          onChange={(e) => p.onChange(restoreLines(p.original, e.currentTarget.value))}
        />
        <div className="scient-local-preview" aria-label={gt`Local preview`}>
          <small>
            <T>Local preview</T>
          </small>
          <div>
            <Preview text={p.draft} setup={p.setup} />
          </div>
        </div>
      </div>
      {!p.readOnly && slots.length > 0 && (
        <div className="scient-local-parameters">
          {slots.map((slot, i) => (
            <label key={p.slots[i]!.from}>
              {slot.label}
              <input
                dir="ltr"
                maxLength={slot.coordinate ? 32 : 512}
                aria-invalid={invalidCoordinate(slot)}
                style={{
                  width: Math.min(42, Math.max(6, slot.to - slot.from + 3)) + "ch",
                  maxWidth: "100%",
                }}
                disabled={p.pending}
                value={p.draft.slice(slot.from, slot.to)}
                onChange={(e) => {
                  if (slot.coordinate && /[^+.\deE-]/u.test(e.target.value)) return;
                  p.onChange(p.draft.slice(0, slot.from) + e.target.value + p.draft.slice(slot.to));
                }}
              />
            </label>
          ))}
        </div>
      )}
      <div ref={onOutlet} />
      {previewUnavailable && (
        <button
          type="button"
          onClick={() => p.anchor?.dispatchEvent(new CustomEvent("scient-latex-preview-retry"))}
        >
          <T>Retry image preview</T>
        </button>
      )}
      {p.error && <div role="alert">{p.error}</div>}
      <footer>
        {p.onRemove && !p.readOnly && !p.pending && p.draft === p.original && (
          <button type="button" onClick={() => (confirm ? p.onRemove?.() : setConfirm(true))}>
            {confirm ? gt`Confirm deletion` : gt`Delete`}
          </button>
        )}
        <button type="button" onClick={p.onClose}>
          {p.readOnly ? gt`Close` : gt`Cancel`}
        </button>
        {!p.readOnly && (
          <button
            type="button"
            className="scient-local-apply"
            disabled={invalid}
            onClick={p.onApply}
          >
            {p.pending ? gt`Retry checkpoint` : gt`Apply`}
          </button>
        )}
      </footer>
    </section>
  );
}
