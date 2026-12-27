import { useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import {
  ScientMarkdownWorkspaceSurface,
  type ScientMarkdownWorkspaceSurfaceProps,
} from "../ScientMarkdownWorkspaceSurface";
import type { MarkdownPersistenceLease } from "../persistence/markdownPersistenceRegistry";
import type { MarkdownViewBinding } from "./MarkdownPairedViews";
import { createMarkdownViewSwitch } from "./markdownViewSwitch";

/** The binding a shown Rendered view has while its Source has not been opened. */
export function renderedViewBinding(
  persistence: () => MarkdownPersistenceLease,
): MarkdownViewBinding {
  return {
    kind: "rendered",
    viewSwitch: createMarkdownViewSwitch({
      initial: "rendered",
      readTarget: () => {
        const snapshot = persistence().getSnapshot();
        return { source: snapshot.draftSource, editVersion: snapshot.editVersion };
      },
      closeHistoryGroup: () => persistence().closeHistoryGroup(),
    }),
    reportUploads: () => {},
  };
}

/** Rendered as the file panel shows it, without mounting the Source it is paired with. */
export function RenderedAlone(props: Omit<ScientMarkdownWorkspaceSurfaceProps, "viewBinding">) {
  const persistence = useStableCallback(() => props.persistence);
  const [viewBinding] = useState(() => renderedViewBinding(persistence));
  return <ScientMarkdownWorkspaceSurface {...props} viewBinding={viewBinding} />;
}
