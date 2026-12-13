import type { CSSProperties } from "react";
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { useGT } from "gt-react";
import { latexEnvironmentContainer } from "./latexEnvironmentContainers";
import "./latexEnvironmentContainer.css";

/**
 * A quiet frame around an environment Visual has no rule for. The body is ordinary editable
 * content; the environment name and its opening arguments appear once, as written, in a small
 * muted label. The wrapper lines themselves are only changed in Source.
 */
export function LatexEnvironmentContainerView({ node }: Pick<NodeViewProps, "node">) {
  const gt = useGT();
  const environment = String(node.attrs.environment ?? "");
  const raw = String(node.attrs.raw ?? "");
  const range = latexEnvironmentContainer(raw);
  const size = typeof node.attrs.layout?.size === "string" ? node.attrs.layout.size : null;
  return (
    <NodeViewWrapper
      className="scient-latex-environment-container"
      data-environment={environment}
      style={
        size
          ? ({
              fontSize: `var(--scient-latex-size-${size})`,
              lineHeight: `var(--scient-latex-baseline-${size})`,
            } as CSSProperties)
          : undefined
      }
    >
      <div className="scient-latex-environment-label" contentEditable={false}>
        {environment}
        {range?.arguments ? <span>{range.arguments}</span> : null}
      </div>
      <NodeViewContent
        className="scient-latex-environment-body"
        aria-label={gt`${{ environment }} content`}
      />
    </NodeViewWrapper>
  );
}
