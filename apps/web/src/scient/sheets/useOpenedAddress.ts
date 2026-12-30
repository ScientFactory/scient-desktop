import { useState } from "react";

import type { Resolve } from "./sheetDocument";

/**
 * The download address a file was opened at. Once the file is there, a newer address must not open it again. Until
 * then the newest counts: the first can be a remembered one that no longer leads anywhere.
 */
export function useOpenedAddress(url: string | undefined, reloadKey: string) {
  const [opened, setOpened] = useState<{ url: string; count: number; resolve: Resolve }>();
  const [loaded, setLoaded] = useState(false);
  const [wish, reopen] = useState<Resolve>();
  const [asked, setAsked] = useState(reloadKey);
  if (asked !== reloadKey) {
    setAsked(reloadKey);
    reopen("ask");
  }
  const newer = !loaded && opened?.url !== url;
  if (url !== undefined && (newer || wish)) {
    setOpened({ url, count: (opened?.count ?? 0) + 1, resolve: wish ?? opened?.resolve ?? "ask" });
    reopen(undefined);
  }
  return { opened, reopen, setLoaded };
}
