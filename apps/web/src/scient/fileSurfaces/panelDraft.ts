import * as Atom from "effect/reactivity/Atom";
import type { optimisticFileAtom } from "~/components/files/projectFilesQueryState";
import { documentViewSubscription } from "../markdownEditor/persistence/documentViewNotifications";

// The panel reads a second copy of the draft through its file query. Keep
// the underlying atom synchronous for save, conflict and navigation readers.
export const panelDraft = Atom.family((draft: ReturnType<typeof optimisticFileAtom>) =>
  Atom.make((get) => {
    const subscribe = documentViewSubscription(
      (notify) => get.registry.subscribe(draft, notify),
      draft,
    );
    get.addFinalizer(subscribe(() => get.setSelf(get.once(draft))));
    return get.once(draft);
  }).pipe(Atom.setIdleTTL(0)),
);
