import type { NodeViewRendererProps } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import type { NodeView } from "@tiptap/pm/view";
import type { useGT } from "gt-react";

type Translate = ReturnType<typeof useGT>;

export function isLayoutMarker(node: Node) {
  return (
    node.type.name === "latexRichPreview" &&
    ["pagebreak", "spacing", "columnMode", "rule"].includes(node.attrs.kind)
  );
}

// These leaf nodes have no input, draft, references or toolbar. ProseMirror
// owns selection and replacement. Only the translated labels are live.
export function createLayoutMarkers(initial: Translate) {
  let gt = initial;
  const labels = new Set<() => void>();
  return {
    translate(next: Translate) {
      if (gt === next) return;
      gt = next;
      for (const refresh of labels) refresh();
    },
    view({ node, view }: NodeViewRendererProps): NodeView | null {
      if (!isLayoutMarker(node)) return null;
      const doc = view.dom.ownerDocument;
      const dom = doc.createElement("div");
      dom.className = "react-renderer node-latexRichPreview";
      const marker = doc.createElement("div");
      marker.setAttribute("data-node-view-wrapper", "");
      marker.style.whiteSpace = "normal";
      marker.contentEditable = "false";
      dom.append(marker);
      const meta = node.attrs.sourceMeta;
      let refresh: (() => void) | undefined;
      switch (node.attrs.kind) {
        case "spacing":
          marker.className = "scient-latex-layout-spacing";
          marker.dataset.spacing = String(node.attrs.environment);
          if (meta?.height) marker.style.height = String(meta.height);
          marker.setAttribute("aria-hidden", "true");
          break;
        case "columnMode":
          marker.className = "scient-latex-column-mode";
          refresh = () => {
            marker.ariaLabel = gt`Column transition`;
          };
          break;
        case "rule":
          marker.className = "scient-latex-content-rule";
          marker.style.width = String(meta?.width ?? "100%");
          marker.style.height = String(meta?.height ?? "0px");
          marker.style.background = "currentColor";
          refresh = () => {
            marker.ariaLabel = gt`Printed rule`;
          };
          break;
        case "pagebreak": {
          marker.className = "scient-latex-page-break";
          const command =
            String(node.attrs.raw ?? "").trim() === "\\clearpage" ? "\\clearpage" : "\\newpage";
          refresh = () => {
            marker.ariaLabel = gt`${{ command }} page break`;
          };
          break;
        }
      }
      if (refresh) {
        refresh();
        labels.add(refresh);
      }
      return {
        dom,
        update: (next) => node.eq(next),
        ignoreMutation: (mutation) => mutation.type !== "selection",
        destroy() {
          if (refresh) labels.delete(refresh);
        },
      };
    },
  };
}
