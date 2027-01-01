import { useLayoutEffect, useRef, useCallback, type CSSProperties } from "react";
import type { OutlineItem, PaperView, WorkspaceSurfaces } from "./scientTeX/view";
import { T, useGT } from "gt-react";

export function DocumentOutline({
  file,
  items,
  navigate,
}: {
  file: string | undefined;
  items: readonly OutlineItem[];
  navigate: (id: number) => void;
}) {
  const gt = useGT();
  return (
    <aside className="scient-latex-document-navigation" aria-label={gt`Document navigation`}>
      <div className="scient-latex-navigation-section">
        <strong>
          <T context="document navigation section">Document</T>
        </strong>
        <span>{file ?? gt`LaTeX document`}</span>
      </div>
      <nav data-document-outline="" aria-label={gt`Document outline`}>
        <div className="scient-latex-navigation-heading">
          <T>Outline</T>
        </div>
        {items.length === 0 ? (
          <p>
            <T>Add headings to build an outline.</T>
          </p>
        ) : (
          items.map(({ id, level, label, draw }) => (
            <button
              key={id}
              onClick={() => navigate(id)}
              style={{ "--outline-level": level } as CSSProperties}
              type="button"
            >
              {draw ? <span ref={(element) => (element ? draw(element) : undefined)} /> : label}
            </button>
          ))
        )}
      </nav>
    </aside>
  );
}

export function VisualPaper({
  visualNotice,
  visualScroll,
  zoomFrame,
  paperStage,
  zoom,
  fit,
  inset,
  shownWidth,
  paperStyle,
  direction,
  language,
  indentAfterHeading,
  documentClass,
  titlePage,
  onDrop,
  connect,
}: PaperView & { connect: WorkspaceSurfaces["document"] }) {
  const paper = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-manual-memo -- reconnecting the native document on rerender would lose its live selection
  const attach = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return;
      paper.current = element;
      return connect(element);
    },
    [connect],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- receive native drag events from the document portal
  useLayoutEffect(() => {
    const element = paper.current!;
    const drag = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
    };
    element.addEventListener("dragover", drag);
    element.addEventListener("drop", onDrop);
    return () => {
      element.removeEventListener("dragover", drag);
      element.removeEventListener("drop", onDrop);
    };
  }, [onDrop]);
  return (
    <div
      className="scient-latex-visual-scroll"
      data-latex-notice={visualNotice ? "" : undefined}
      ref={visualScroll}
      tabIndex={-1}
      style={
        {
          "--scient-zoomed-page": fit ? "100%" : `${shownWidth * zoom}px`,
          "--scient-reader-page-inset": `${inset}px`,
        } as CSSProperties
      }
    >
      <div
        ref={zoomFrame}
        className="scient-latex-page-zoom-frame"
        style={{
          width: fit ? "100%" : shownWidth * zoom,
        }}
      >
        <div
          ref={paperStage}
          className="scient-latex-page-stage"
          style={
            {
              ...paperStyle,
              width: shownWidth,
              transform: `scale(${zoom})`,
            } as CSSProperties
          }
        >
          <div
            className="scient-latex-visual-paper"
            dir={direction}
            lang={language}
            data-indent-after-heading={indentAfterHeading}
            data-document-class={documentClass}
            data-title-page={titlePage || undefined}
            ref={attach}
          />
        </div>
      </div>
    </div>
  );
}
