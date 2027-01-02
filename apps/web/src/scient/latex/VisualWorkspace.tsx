import { useImperativeHandle, useLayoutEffect, useRef } from "react";
import type { ScientTeXWorkspace } from "./scientTeX/view";
import { useGT } from "gt-react";
import { LatexDocumentPreparation } from "./latexOpeningPresentation";
import { DocumentOutline, VisualPaper } from "./VisualPaper";

export function VisualWorkspace({ service: props }: { service: ScientTeXWorkspace }) {
  const gt = useGT();
  const { surfaces, covered, loading, closeSearch, editing, reveal } = props;
  const root = useRef<HTMLDivElement>(null);
  useImperativeHandle(props.workspace, () => root.current!, []);
  // Native fields can be hosted outside the React ownership tree. Follow
  // the DOM so focus, double click and Escape also work in those fields.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handle native events from session portals for the lifetime of this workspace
  useLayoutEffect(() => {
    const workspace = root.current!;
    const events = new AbortController();
    const { signal } = events;
    if (reveal) workspace.addEventListener("dblclick", reveal, { capture: true, signal });
    workspace.addEventListener("focusin", () => editing(true), { capture: true, signal });
    workspace.addEventListener(
      "focusout",
      (event) => {
        if (!(event.relatedTarget instanceof Node && workspace.contains(event.relatedTarget)))
          editing(false);
      },
      { capture: true, signal },
    );
    workspace.addEventListener(
      "keydown",
      (event) => {
        if (
          closeSearch &&
          event.key === "Escape" &&
          !event.defaultPrevented &&
          !event.isComposing
        ) {
          event.preventDefault();
          closeSearch();
        }
      },
      { signal },
    );
    return () => events.abort();
  }, [closeSearch, editing, reveal]);
  return (
    <div
      className={props.stable ? "scient-latex-opening-stack" : undefined}
      style={props.stable ? undefined : { display: "contents" }}
    >
      {covered && (
        <LatexDocumentPreparation
          key={loading ? "blocks" : "layout"}
          detail={loading ? gt`Loading document blocks…` : gt`Preparing equations and pages…`}
          onSource={props.onOpen}
          onRetry={props.retry}
        />
      )}
      <div
        ref={root}
        inert={covered}
        data-latex-staging={covered || undefined}
        id={props.ownerId}
        data-latex-selection-actions-owner=""
        className="scient-latex-visual-workspace"
      >
        <div style={{ display: "contents" }} ref={surfaces.tools} />
        <div
          className="scient-latex-visual-body"
          data-navigation={!!props.outline || undefined}
          data-references={props.references || undefined}
        >
          {props.outline && <DocumentOutline {...props.outline} />}
          <VisualPaper {...props.paper} connect={surfaces.document} />
          <div style={{ display: "contents" }} ref={surfaces.references} />
        </div>
        <div style={{ display: "contents" }} ref={surfaces.status} />
      </div>
    </div>
  );
}
