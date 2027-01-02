import { createContext, useContext } from "react";

export const LabelActions = createContext<{
  available: (label: string) => boolean;
  rename?: ((before: string, after: string, fieldId?: string) => boolean) | undefined;
}>({ available: () => true });

export const LatexActionNoticeContext = createContext<((message: string | null) => void) | null>(
  null,
);

/** Object menus report action failures through the document's notice area. */
export function useLatexActionNotice() {
  const reportError = useContext(LatexActionNoticeContext);
  return (message: string | null) => reportError?.(message || null);
}
