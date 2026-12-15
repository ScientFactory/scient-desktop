// SCIENT-FORK:START
import { DirectionProvider } from "@base-ui/react/direction-provider";
import { interfaceDirection } from "~/scient/bidi/interfaceDirection";
// SCIENT-FORK:END
// SCIENT-FORK: useLocale names the interface direction.
import { GTProvider, useLocale } from "gt-react";
// SCIENT-FORK: useEffect keeps the interface direction on the document.
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { getFormattingLocale, subscribeI18n } from "./runtime";

export function useFormattingLocale(): string | undefined {
  return useSyncExternalStore(subscribeI18n, getFormattingLocale);
}

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  return (
    <GTProvider>
      {/* SCIENT-FORK:START */}
      <InterfaceDirection>
        {/* SCIENT-FORK:END */}
        {children}
        {/* SCIENT-FORK:START */}
      </InterfaceDirection>
      {/* SCIENT-FORK:END */}
    </GTProvider>
  );
}

// SCIENT-FORK:START
function InterfaceDirection({ children }: { readonly children: ReactNode }) {
  const locale = useLocale();
  const direction = interfaceDirection(locale);
  // GT writes `<html dir>` from the locale alone, in a layout effect, on every change of locale.
  // This effect runs after GT's and keeps the interface direction, which the development
  // pseudo-locale can turn.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps `<html dir>`, outside React, on the interface direction
  useEffect(() => {
    document.documentElement.dir = interfaceDirection(locale);
  }, [locale]);
  // Base UI components (menus, sliders, tabs) read the direction here.
  return <DirectionProvider direction={direction}>{children}</DirectionProvider>;
}
// SCIENT-FORK:END
