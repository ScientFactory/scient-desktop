import { T, useGT } from "gt-react";
import { useLayoutEffect, useRef, useState } from "react";
import type {
  LatexEditorSourceSnapshot,
  LatexVisualEditOutcome,
  LatexVisualEditRequest,
} from "../latexSourceEditPlan";
import { startInkSession } from "./session";

type Props = {
  snapshot: LatexEditorSourceSnapshot;
  fallback: () => void;
} & (
  | {
      linkedFiles?: never;
      disabled: boolean;
      submit: (request: LatexVisualEditRequest) => LatexVisualEditOutcome;
    }
  | { linkedFiles: number; disabled?: never; submit?: never }
);
type Active = NonNullable<Awaited<ReturnType<typeof startInkSession>>>;

// Development only. Edits are offered synchronously to the existing source
// session. It remains the sole owner of recovery, conflict resolution and disk IO.
export default function InkSurface({ snapshot, submit, disabled, fallback, linkedFiles }: Props) {
  const gt = useGT();
  const viewport = useRef<HTMLDivElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  const latest = useRef({ snapshot, submit, disabled, fallback });
  const active = useRef<Active | null>(null);
  const pending = useRef<AbortController | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [status, setStatus] = useState("Preparing document…");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- abort startup and destroy the imperative Ink editor when its host unmounts
  useLayoutEffect(
    () => () => {
      pending.current?.abort();
      active.current?.editor.destroy();
      active.current = null;
    },
    [],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- bind the Ink DOM editor to the current snapshot and refresh its edit guards before paint
  useLayoutEffect(() => {
    latest.current = { snapshot, submit, disabled, fallback };
    const host = paper.current,
      frame = viewport.current;
    if (!host || !frame || active.current?.current().id === snapshot.id) return;
    const controller = new AbortController();
    pending.current?.abort();
    pending.current = controller;
    active.current?.editor.destroy();
    active.current = null;
    delete host.dataset.inkReady;
    const current = () => active.current?.current() ?? latest.current.snapshot;
    void startInkSession(
      host,
      frame,
      snapshot,
      controller.signal,
      current,
      (request) => {
        const live = latest.current;
        if (!live.submit || live.disabled)
          return { accepted: false, reason: "This file is currently read-only." };
        return live.submit(request);
      },
      setNotice,
      linkedFiles !== undefined,
    )
      .then((session) => {
        if (!session || controller.signal.aborted) {
          session?.editor.destroy();
          return;
        }
        active.current = session;
        host.dataset.inkReady = "true";
        setNotice(null);
        setStatus(
          (linkedFiles === undefined
            ? "Physical file · "
            : linkedFiles + " linked files · Read only · ") +
            session.editor.pageCount() +
            " pages · Unsupported TeX shown literally",
        );
      })
      .catch(() => {
        if (!controller.signal.aborted) latest.current.fallback();
      });
  }, [snapshot, disabled, submit, fallback, linkedFiles]);
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-ink-surface="">
      <div className="flex items-center gap-3 px-3 py-2 text-xs">
        <span role="status" className="flex-1">
          {notice ?? status}
        </span>
        <button type="button" className="underline" onClick={fallback}>
          {linkedFiles === undefined ? <T>Standard Visual</T> : <T>Edit in Standard Visual</T>}
        </button>
      </div>
      <div
        ref={viewport}
        data-ink-scroll=""
        className="scrollbar-gutter-both min-h-0 flex-1 overflow-auto bg-white p-4 text-slate-950"
      >
        <div
          ref={paper}
          role="textbox"
          aria-multiline="true"
          aria-label={gt`Experimental ScientTeX`}
          data-ink-files={linkedFiles}
          aria-readonly={linkedFiles !== undefined || disabled}
          className="mx-auto cursor-text outline-none"
        />
      </div>
    </div>
  );
}
