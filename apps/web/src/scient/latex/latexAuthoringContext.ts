import { createContext, createElement, type ContextType, type ReactNode } from "react";
import { LatexActionNoticeContext, LabelActions } from "./visualActions";
import { latexLabelInventory } from "./latexLabelAuthoring";
export { useLatexActionNotice } from "./visualActions";

export const LatexAuthoringContext = createContext<{
  source: string;
  /** Only declaration changes invalidate objects that render from the preamble. */
  preamble?: string;
  prepare: () => boolean;
  reportError?: (message: string | null) => void;
  renameLabel?: (before: string, after: string, fieldId?: string) => boolean;
}>({
  source: "",
  prepare: () => true,
});

/** Source readers update independently of the stable notice callback. */
export function LatexDocumentAuthoring({
  value,
  children,
}: {
  value: ContextType<typeof LatexAuthoringContext>;
  children: ReactNode;
}) {
  return createElement(
    LatexActionNoticeContext,
    { value: value.reportError ?? null },
    createElement(
      LabelActions,
      {
        value: {
          available: (label: string) =>
            !latexLabelInventory(value.source).targets.some((target) => target.key === label),
          rename: value.renameLabel,
        },
      },
      createElement(LatexAuthoringContext, { value }, children),
    ),
  );
}
