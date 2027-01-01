import { type ComponentProps } from "react";
import { LatexReferenceDialog } from "./ReferencePicker";
import { LatexReferencesPanel } from "./References";

interface ReferenceDocumentOwner {
  readonly source: string;
  readonly sourceSnapshot: { readonly setupSource: string };
}

export function DocumentReferenceDialog({
  owner,
  ...rest
}: { owner: ReferenceDocumentOwner } & Omit<
  ComponentProps<typeof LatexReferenceDialog>,
  "source" | "setupSource"
>) {
  return (
    <LatexReferenceDialog
      {...rest}
      source={owner.source}
      setupSource={owner.sourceSnapshot.setupSource}
    />
  );
}

export function DocumentReferencesPanel({
  owner,
  ...rest
}: { owner: ReferenceDocumentOwner } & Omit<
  ComponentProps<typeof LatexReferencesPanel>,
  "setupSource"
>) {
  return <LatexReferencesPanel {...rest} setupSource={owner.sourceSnapshot.setupSource} />;
}
