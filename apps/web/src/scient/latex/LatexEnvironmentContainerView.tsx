import type { CSSProperties } from "react";
import { NodeViewContent, NodeViewWrapper, type NodeViewProps } from "@tiptap/react";
import { useGT } from "gt-react";
import { latexWithoutComments } from "./latexSourceSyntax";
import { latexBlockSwitchRun } from "./latexBlockSwitches";
import "./latexEnvironmentContainer.css";

/** `\today`, as the letter prints it on the day it is drawn. */
const todayText = () => new Date().toLocaleDateString();

/**
 * A quiet frame around an environment Visual has no rule for. The body is ordinary editable
 * content; the environment name and its opening arguments appear once, as written, in a small
 * muted label. The wrapper lines themselves are only changed in Source.
 */
export function LatexEnvironmentContainerView({ node }: Pick<NodeViewProps, "node">) {
  const gt = useGT();
  const environment = String(node.attrs.environment ?? "");
  const label = typeof node.attrs.layout?.label === "string" ? node.attrs.layout.label : "";
  const size = typeof node.attrs.layout?.size === "string" ? node.attrs.layout.size : null;
  const letter = node.attrs.layout?.letter as
    | { known: boolean; address: string | null; date: string | null; recipient: string }
    | undefined;
  const solution = node.attrs.layout?.solution === true;
  return (
    <NodeViewWrapper
      className="scient-latex-environment-container"
      data-environment={environment}
      data-latex-solution={solution ? "" : undefined}
      data-latex-hidden={solution && node.attrs.layout?.hidden === true ? "" : undefined}
      style={
        size
          ? ({
              fontSize: `var(--scient-latex-size-${size})`,
              lineHeight: `var(--scient-latex-baseline-${size})`,
            } as CSSProperties)
          : undefined
      }
    >
      {letter ? (
        // What the letter class prints above the letter: sender and date, then the recipient.
        <div className="scient-latex-letter-head" contentEditable={false}>
          {/* A sender or date Visual cannot read is not drawn. */}
          {letter.known ? (
            <div className="scient-latex-letter-sender">
              {letter.address ? <div>{letter.address}</div> : null}
              <div>{letter.date ?? todayText()}</div>
            </div>
          ) : null}
          <div className="scient-latex-letter-recipient">{letter.recipient}</div>
        </div>
      ) : (
        <div className="scient-latex-environment-label" contentEditable={false}>
          {environment}
          {label ? <span>{label}</span> : null}
        </div>
      )}
      <NodeViewContent
        className="scient-latex-environment-body"
        aria-label={gt`${{ environment }} content`}
      />
    </NodeViewWrapper>
  );
}

/** A bare declaration at block level, kept in place as a small protected piece of source. */
export function LatexBlockSwitchView({ source }: { source: string }) {
  const gt = useGT();
  const run = latexBlockSwitchRun(source);
  const silent =
    run?.end === source.trimEnd().length &&
    run.commands.every((name) =>
      ["raggedbottom", "flushbottom", "pdfbookmark", "RaggedRight", "raggedright"].includes(name),
    );
  return (
    <NodeViewWrapper
      data-nonprinting={silent || undefined}
      className="scient-latex-block-switch"
      contentEditable={false}
      aria-label={gt`Layout command`}
    >
      {/^\\begin\{comment\}/u.test(source)
        ? // oxlint-disable-next-line t3code/no-untranslated-copy -- LaTeX source, folded because it never prints
          "\\begin{comment}\u2026\\end{comment}"
        : latexWithoutComments(source).replace(/\s+/gu, " ").trim()}
    </NodeViewWrapper>
  );
}
