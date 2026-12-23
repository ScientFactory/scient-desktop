import type { RefObject } from "react";
import type { Editor } from "@tiptap/core";
import { dockButtonClass } from "../writing/dockChrome";
import { LatexFooterLabel } from "./LatexFooterLabel";
import { LatexObjectToolbar } from "./LatexObjectToolbar";
import { LatexStatementTypeControl } from "./LatexStatementTypeControl";
import { T, useGT } from "gt-react";

/** Statement content stays on paper; its type and reference keys belong in the footer. */
export function LatexStatementToolbar(props: {
  editor: Editor;
  root: RefObject<HTMLElement | null>;
  selected: boolean;
  editable: boolean;
  environment: string;
  proof: boolean;
  hasTitle: boolean;
  titleLocked?: boolean;
  labels: readonly { id: string; value: string; draftKey: string | undefined }[];
  onType: (environment: string) => void;
  onTitle: () => void;
  onLabel: (id: string, value: string) => void;
}) {
  const gt = useGT();
  return (
    <LatexObjectToolbar
      editor={props.editor}
      root={props.root}
      selected={props.selected}
      label={props.proof ? gt`Proof tools` : gt`Statement tools`}
      name={props.proof ? gt`Proof` : gt`Statement`}
      position={props.environment}
      inline
    >
      {!props.proof && (
        <LatexStatementTypeControl
          editor={props.editor}
          environment={props.environment}
          disabled={!props.editable}
          onChange={props.onType}
        />
      )}
      <button
        className={dockButtonClass()}
        type="button"
        disabled={!props.editable || props.titleLocked}
        aria-label={props.hasTitle ? gt`Edit statement title` : gt`Add statement title`}
        onClick={props.onTitle}
      >
        <T context="statement title button">Title</T>
      </button>
      {!props.proof &&
        props.labels.map((label) => (
          <LatexFooterLabel
            key={label.id}
            label={gt`Statement reference label`}
            value={label.value}
            draftKey={label.draftKey}
            disabled={!props.editable}
            onCommit={(value) => props.onLabel(label.id, value)}
          />
        ))}
    </LatexObjectToolbar>
  );
}
