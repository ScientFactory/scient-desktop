// SCIENT-FORK:START
import { DirectionProvider } from "@base-ui/react/direction-provider";
import { interfaceDirection } from "~/scient/bidi/interfaceDirection";
// SCIENT-FORK:END
import { GTProvider } from "gt-react";
// SCIENT-FORK: useEffect keeps the interface direction on the document.
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

import { getFormattingLocale, getI18nSnapshot, subscribeI18n } from "./runtime";

export function useFormattingLocale(): string | undefined {
  return useSyncExternalStore(subscribeI18n, getFormattingLocale);
}

export function I18nProvider({ children }: { readonly children: ReactNode }) {
  const { locale } = useSyncExternalStore(subscribeI18n, getI18nSnapshot);
  // SCIENT-FORK:START — GT writes `<html dir>` from the locale alone; this effect runs after
  // GT's and keeps the interface direction, which the development pseudo-locale can turn.
  const direction = interfaceDirection(locale);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps `<html dir>`, outside React, on the interface direction
  useEffect(() => {
    document.documentElement.dir = direction;
  }, [direction]);
  // SCIENT-FORK:END
  // GT loads each catalog itself; the runtime has it cached before it names the locale here.
  return (
    // SCIENT-FORK:START — Base UI components (menus, sliders, tabs) read the direction here.
    <DirectionProvider direction={direction}>
      {/* SCIENT-FORK:END */}
      <GTProvider locale={locale}>{children}</GTProvider>
      {/* SCIENT-FORK:START */}
    </DirectionProvider>
    // SCIENT-FORK:END
  );
}
