import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScientLatexResolveResult } from "@t3tools/contracts/scientLatex";
import { useEffect, useRef, useState } from "react";

import { requestLatexResolution } from "./client";
import { msg } from "gt-react";
import { m } from "~/scient/bidi/englishInterfaceMessages";

interface StoredLatexDocumentResolution {
  readonly requestKey: string;
  readonly documentKey: string;
  readonly result: ScientLatexResolveResult | null;
  readonly error: string | null;
  readonly lease: string | null;
  /** The root this document last resolved to, kept while refreshing it fails. */
  readonly established: string | null;
}

export interface LatexDocumentResolutionState {
  readonly result: ScientLatexResolveResult | null;
  readonly error: string | null;
  readonly pending: boolean;
  readonly retry: () => void;
  /**
   * The root an open document keeps showing after a refresh of its resolution
   * failed. Never a root to build or to save against: `result` stays null.
   */
  readonly establishedRootRelativePath: string | null;
}

export function useLatexDocumentResolution(input: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string;
  readonly sourceRelativePath: string;
  readonly sourceRevision: string;
  readonly contextRootRelativePath?: string;
  /**
   * The document was just renamed in place from this path. Until the new path
   * is resolved, the old path's resolution stands, with the renamed file in it.
   */
  readonly movedFrom?: string;
  /** The open document's session. An established root never outlives it. */
  readonly lease?: string | null;
}): LatexDocumentResolutionState {
  const requestRef = useRef(0);
  const [attempt, setAttempt] = useState(0);
  const retry = () => setAttempt((previous) => previous + 1);
  const [state, setState] = useState<StoredLatexDocumentResolution | null>(null);
  const { environmentId, workspaceRoot, sourceRelativePath, contextRootRelativePath } = input;
  const lease = input.lease ?? null;
  const documentKey = JSON.stringify([
    environmentId,
    workspaceRoot,
    sourceRelativePath,
    contextRootRelativePath ?? null,
  ]);
  const requestKey = JSON.stringify([attempt, documentKey, input.sourceRevision]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests document resolution over the environment connection, ignoring stale request replies
  useEffect(() => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    // Dev replays mount effects. Let cleanup retire a superseded open
    // before it starts another scan of the project on the server.
    queueMicrotask(() => {
      if (requestRef.current !== requestId) return;
      void requestLatexResolution(environmentId, {
        workspaceRoot,
        sourceRelativePath,
        ...(contextRootRelativePath === undefined ? {} : { contextRootRelativePath }),
      })
        .then((result) => {
          if (requestRef.current !== requestId) return;
          setState({
            requestKey,
            documentKey,
            result,
            error: null,
            lease,
            established: null,
          });
        })
        .catch((error: unknown) => {
          if (requestRef.current !== requestId) return;
          setState((previous) => ({
            requestKey,
            documentKey,
            result: null,
            error:
              error instanceof Error ? error.message : m(msg("LaTeX document resolution failed.")),
            lease,
            // A save elsewhere in the project can fail this request. The open
            // document keeps its root until a request answers.
            established:
              previous?.documentKey !== documentKey || previous.lease !== lease
                ? null
                : previous.result?._tag === "resolved"
                  ? previous.result.rootRelativePath
                  : previous.established,
          }));
        });
    });
    return () => {
      if (requestRef.current === requestId) requestRef.current += 1;
    };
  }, [
    requestKey,
    documentKey,
    environmentId,
    workspaceRoot,
    sourceRelativePath,
    contextRootRelativePath,
    lease,
  ]);

  // Saving a chapter changes its revision, not its document identity. Keep the
  // established root visible while refreshing that resolution.
  const current = state?.documentKey === documentKey ? state : null;
  const carried =
    current === null && input.movedFrom !== undefined
      ? carriedResolution(state, input, input.movedFrom)
      : null;
  return {
    retry,
    pending: current?.requestKey !== requestKey,
    result: current?.result ?? carried,
    error: current?.error ?? null,
    establishedRootRelativePath: current?.lease === lease ? current.established : null,
  };
}

/** The resolution of a file renamed in place, read as of its new name. */
function carriedResolution(
  state: StoredLatexDocumentResolution | null,
  input: {
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
    readonly sourceRelativePath: string;
    readonly contextRootRelativePath?: string;
  },
  movedFrom: string,
): ScientLatexResolveResult | null {
  const result = state?.result;
  const to = input.sourceRelativePath;
  // A context root that was the renamed file moved with it.
  const context =
    input.contextRootRelativePath === to ? movedFrom : (input.contextRootRelativePath ?? null);
  if (
    !result ||
    state.documentKey !==
      JSON.stringify([input.environmentId, input.workspaceRoot, movedFrom, context])
  )
    return null;
  const candidates = result.candidates.map((candidate) =>
    candidate.rootRelativePath === movedFrom ? { ...candidate, rootRelativePath: to } : candidate,
  );
  return result._tag === "resolved"
    ? {
        ...result,
        sourceRelativePath: to,
        candidates,
        rootRelativePath: result.rootRelativePath === movedFrom ? to : result.rootRelativePath,
      }
    : { ...result, sourceRelativePath: to, candidates };
}
