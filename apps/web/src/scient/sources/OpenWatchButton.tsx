import { T } from "gt-react";

import { InlineButton } from "../../components/ui/button";
import { useOpenWholeLibrary } from "./useOpenWholeLibrary";

/** Opens the literature watch that owns a scheduled run, in this computer's Library. */
export function OpenWatchButton({ watchId }: { readonly watchId: string }) {
  const openLibrary = useOpenWholeLibrary();
  return (
    <InlineButton tone="muted" onClick={() => void openLibrary(watchId)}>
      <T>Open watch</T>
    </InlineButton>
  );
}
