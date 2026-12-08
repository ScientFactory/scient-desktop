import { DirectionProvider } from "@base-ui/react/direction-provider";
import { GTProvider } from "gt-react";
import { createContext, useContext, type ReactNode } from "react";

import { DEFAULT_LOCALE } from "~/i18n/locales";

/** What a popup portaled out of an English scope carries onto its portal element. */
export interface PortalInterfaceProps {
  readonly dir: "ltr";
  readonly lang: string;
}

const ENGLISH_PORTAL: PortalInterfaceProps = { dir: "ltr", lang: DEFAULT_LOCALE };

const PortalInterfaceContext = createContext<PortalInterfaceProps | undefined>(undefined);

/**
 * English interface, laid out left to right, in every app language. Popups portaled to `<body>`
 * take `dir` and `lang` from `usePortalInterfaceProps()`; text resolved outside React uses `m`
 * from `englishInterfaceMessages`. Document content keeps its own direction.
 */
export function EnglishInterfaceScope({ children }: { readonly children: ReactNode }) {
  // A Compute panel inside a Compute file surface is already in scope.
  const nested = useContext(PortalInterfaceContext) !== undefined;
  if (nested) return children;
  const scoped = (
    <DirectionProvider direction="ltr">
      <PortalInterfaceContext value={ENGLISH_PORTAL}>{children}</PortalInterfaceContext>
    </DirectionProvider>
  );
  // A nested provider neither publishes `m()`'s resolver nor writes `<html lang dir>`. Until it
  // has the English catalog it renders its fallback with source text, which is English, so the
  // same tree renders at once and stays mounted when the catalog arrives.
  return (
    <GTProvider locale={DEFAULT_LOCALE} fallback={scoped}>
      {scoped}
    </GTProvider>
  );
}

/** Spread on a Base UI `Portal`: `dir` and `lang` of the scope that opened the popup, if any. */
export function usePortalInterfaceProps(): PortalInterfaceProps | undefined {
  return useContext(PortalInterfaceContext);
}
