import {
  getEnvironmentCurrentDocument,
  getEnvironmentLatexBuild,
  getEnvironmentLatexCancel,
  getEnvironmentLatexForwardSync,
  getEnvironmentLatexInstallToolchain,
  getEnvironmentLatexInverseSync,
  getEnvironmentLatexPageAnchors,
  getEnvironmentLatexResolution,
  getEnvironmentLatexStatus,
  getEnvironmentLatexToolchain,
} from "@t3tools/client-runtime/state/scient-latex";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientCurrentDocumentRequest,
  ScientLatexForwardSyncRequest,
  ScientLatexInverseSyncRequest,
  ScientLatexPageAnchorsRequest,
  ScientLatexResolveRequest,
} from "@t3tools/contracts/scientLatex";

import { runtime } from "../../lib/runtime";
import { readPreparedConnection } from "../../state/session";

/** A LaTeX root document addressed the way the file panel addresses files. */
export interface ScientLatexDocumentRef {
  readonly workspaceRoot: string;
  readonly relativePath: string;
}

function prepared(environmentId: EnvironmentId) {
  const connection = readPreparedConnection(environmentId);
  if (connection === null) throw new Error("The selected environment is not connected.");
  return connection;
}

/** The current revision of a generated document, or null when this environment has none. */
export function readCurrentGeneratedDocument(
  environmentId: EnvironmentId,
  logicalDocumentKey: ScientCurrentDocumentRequest["logicalDocumentKey"],
) {
  return runtime.runPromise(
    getEnvironmentCurrentDocument({
      prepared: prepared(environmentId),
      request: { logicalDocumentKey },
    }),
  );
}

export function requestLatexBuild(environmentId: EnvironmentId, input: ScientLatexDocumentRef) {
  return runtime.runPromise(
    getEnvironmentLatexBuild({ prepared: prepared(environmentId), ...input }),
  );
}

export function requestLatexResolution(
  environmentId: EnvironmentId,
  request: ScientLatexResolveRequest,
) {
  return runtime.runPromise(
    getEnvironmentLatexResolution({ prepared: prepared(environmentId), request }),
  );
}

export function readLatexBuildStatus(environmentId: EnvironmentId, input: ScientLatexDocumentRef) {
  return runtime.runPromise(
    getEnvironmentLatexStatus({ prepared: prepared(environmentId), ...input }),
  );
}

export function requestLatexCancel(environmentId: EnvironmentId, input: ScientLatexDocumentRef) {
  return runtime.runPromise(
    getEnvironmentLatexCancel({ prepared: prepared(environmentId), ...input }),
  );
}

export function requestLatexForwardSync(
  environmentId: EnvironmentId,
  request: ScientLatexForwardSyncRequest,
) {
  return runtime.runPromise(
    getEnvironmentLatexForwardSync({ prepared: prepared(environmentId), request }),
  );
}

export function requestLatexInverseSync(
  environmentId: EnvironmentId,
  request: ScientLatexInverseSyncRequest,
) {
  return runtime.runPromise(
    getEnvironmentLatexInverseSync({ prepared: prepared(environmentId), request }),
  );
}

/** Where the pages of one compiled PDF begin in one of its sources. */
/** One SyncTeX query per page; `signal` stops it when the answer is no longer wanted. */
export function requestLatexPageAnchors(
  environmentId: EnvironmentId,
  request: ScientLatexPageAnchorsRequest,
  signal?: AbortSignal,
) {
  return runtime.runPromise(
    getEnvironmentLatexPageAnchors({ prepared: prepared(environmentId), request }),
    signal ? { signal } : undefined,
  );
}

function probeToolchain(connection: ReturnType<typeof prepared>, refresh: boolean) {
  return runtime.runPromise(getEnvironmentLatexToolchain({ prepared: connection, refresh }));
}

// Visual and the compiler chooser can open together. Share only outstanding
// probes on this exact connection. Explicit refresh always starts a new probe.
const probes = new WeakMap<ReturnType<typeof prepared>, ReturnType<typeof probeToolchain>>();

export function readLatexToolchain(
  environmentId: EnvironmentId,
  input: { readonly refresh: boolean },
) {
  const connection = prepared(environmentId);
  const pending = probes.get(connection);
  if (!input.refresh && pending) return pending;
  const probe = probeToolchain(connection, input.refresh).finally(() => {
    if (probes.get(connection) === probe) probes.delete(connection);
  });
  probes.set(connection, probe);
  return probe;
}

/** Asks the environment to install the LaTeX distribution Scient pins. */
export function requestLatexToolchainInstall(environmentId: EnvironmentId) {
  return runtime.runPromise(
    getEnvironmentLatexInstallToolchain({ prepared: prepared(environmentId) }),
  );
}
