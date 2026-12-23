import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useState } from "react";

import { readScientSources } from "./client";
import { libraryCitationCandidates, type LibraryCitationCandidate } from "./libraryCitations";

// Source, Visual and link navigation often mount together. Share their
// identical read only within this round of effects. Later refreshes and
// reopens must get a fresh Library even if an older request is still pending.
const starting = new Map<string, ReturnType<typeof readScientSources>>();

function readForMount(environmentId: EnvironmentId, root: string, request: string) {
  const existing = starting.get(request);
  if (existing) return existing;
  const read = readScientSources(environmentId, root);
  starting.set(request, read);
  queueMicrotask(() => starting.delete(request));
  return read;
}

/**
 * The Library sources a document in this project can cite, or null while the
 * first read is pending. A new `refresh` value reads the Library again.
 */
export function useLibraryCitations(input: {
  /** Null reads nothing, for a document without an environment. */
  readonly environmentId: EnvironmentId | null;
  readonly root: string;
  readonly refresh: string;
}): ReadonlyArray<LibraryCitationCandidate> | null {
  const context = `${input.environmentId}\0${input.root}`;
  const request = `${context}\0${input.refresh}`;
  const [loaded, setLoaded] = useState<{
    readonly context: string;
    readonly request: string;
    readonly candidates: ReadonlyArray<LibraryCitationCandidate>;
  } | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the Library lives on the server; this reads it for the open document's project
  useEffect(() => {
    const environmentId = input.environmentId;
    if (environmentId === null) return;
    let current = true;
    // A disconnected environment throws before any request; it just has no Library yet.
    Promise.resolve()
      .then(() => (current ? readForMount(environmentId, input.root, request) : null))
      .then(
        (overview) => {
          if (!current || !overview) return;
          setLoaded({ context, request, candidates: libraryCitationCandidates(overview.records) });
        },
        () => {
          if (current) setLoaded({ context, request, candidates: [] });
        },
      );
    return () => {
      current = false;
    };
  }, [context, request, input.environmentId, input.root]);

  return loaded?.context === context ? loaded.candidates : null;
}
