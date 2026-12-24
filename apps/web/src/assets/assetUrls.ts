import { useMessages } from "gt-react";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  type AssetUrlState as RuntimeAssetUrlState,
  assetUrlStateFromResult,
  EMPTY_ASSET_URL_ATOM,
  isAssetUrlRefused,
  makeRevisionedAssetUrlFamily,
  resolveAssetUrl,
  retainShownAssetUrl,
  type ShownAssetUrl,
} from "@t3tools/client-runtime/state/assets";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { AssetResource } from "@t3tools/contracts/assets";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { assetEnvironment } from "~/state/assets";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { environmentPresentations } from "~/state/presentation";
import { readEnvironmentScope, usePreparedConnection } from "~/state/session";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";

export { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";

// SCIENT-FORK:START — every state carries `refresh`, so a failed signed URL can be re-minted.
export type AssetUrlState = RuntimeAssetUrlState & {
  readonly refresh: () => void;
  readonly waiting?: boolean;
  /** On a failure, the error the server returned, so a viewer can say why. */
  readonly error?: unknown;
};
// SCIENT-FORK:END

const revisionedAssetUrl = makeRevisionedAssetUrlFamily(assetEnvironment.createUrl);

/**
 * Pass `revision` for a workspace file whose bytes can change under the same
 * path; each new revision gets a freshly minted URL.
 */
export function useAssetUrlState(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  revision?: string | null,
): AssetUrlState {
  // SCIENT-FORK:START — Scient gates `environment-file` too and returns `refresh` in every state;
  // `reason` mirrors client-runtime's `blockedAssetUrlState`.
  const fileAccess = useFilesystemReadAccess(environmentId, useMessages());
  const canReadResource = fileAccess.canReadFiles || resource === null || !isFileResource(resource);
  const preparedConnection = usePreparedConnection(environmentId);
  const assetAtom =
    !canReadResource || environmentId === null || resource === null
      ? EMPTY_ASSET_URL_ATOM
      : revision === undefined
        ? assetEnvironment.createUrl({ environmentId, input: { resource } })
        : revisionedAssetUrl({ environmentId, input: { resource }, revision });
  const result = useAtomValue(assetAtom);
  const refresh = useAtomRefresh(assetAtom);
  if (!canReadResource) {
    if (fileAccess.isPending) return { _tag: "Loading", refresh };
    // An error means the session check itself failed, such as when offline.
    return fileAccess.error === null
      ? { _tag: "Failure", refresh, reason: "missing-file-access" }
      : { _tag: "Failure", refresh };
  }
  return {
    ...assetUrlStateFromResult(
      result,
      preparedConnection._tag === "Some" ? preparedConnection.value.httpBaseUrl : null,
    ),
    refresh,
    ...(result.waiting ? { waiting: true } : {}),
    ...(result._tag === "Failure" ? { error: squashAtomCommandFailure(result) } : {}),
  };
  // SCIENT-FORK:END
}

const NO_CONNECTION_PHASE_ATOM = Atom.make<EnvironmentConnectionPhase | undefined>(undefined);

/**
 * `state` for an image shown in place: once resolved, the URL stays through a dropped
 * connection, so the loaded image stays on screen until the host refuses it.
 */
export function useShownImageAssetUrlState(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
  state: AssetUrlState,
): AssetUrlState {
  const connectionPhase = useAtomValue(
    environmentId === null || state._tag !== "Failure"
      ? NO_CONNECTION_PHASE_ATOM
      : environmentPresentations.connectionPhaseAtom(environmentId),
  );
  const key = JSON.stringify([environmentId, resource]);
  const [shown, setShown] = useState<ShownAssetUrl | null>(null);
  const next = retainShownAssetUrl(
    shown,
    key,
    state,
    isAssetUrlRefused(state, connectionPhase, state.waiting === true),
  );
  if (next !== shown) setShown(next);
  // SCIENT-FORK: a retained image keeps the current state's `refresh`.
  return state._tag === "Success"
    ? state
    : next
      ? { ...next.state, refresh: state.refresh }
      : state;
}

export function useAssetUrlRefresh(
  environmentId: EnvironmentId | null,
  resource: AssetResource | null,
): () => Promise<string | null> {
  const connection = usePreparedConnection(environmentId);
  const httpBaseUrl = connection._tag === "Some" ? connection.value.httpBaseUrl : null;
  const refresh = useAtomQueryRunner(assetEnvironment.createUrl, {
    reportFailure: false,
    refresh: true,
  });
  // SCIENT-FORK:START — a stable callback: mint effects key on its identity, and a new
  // identity on every render re-mints the URL and remounts heavy previews (Office).
  return useStableCallback(async () => {
    if (environmentId === null || resource === null || httpBaseUrl === null) return null;
    // SCIENT-FORK:START — file access can be revoked while the signed URL is minted.
    const needsReadAccess = isFileResource(resource);
    if (needsReadAccess && !readEnvironmentScope(environmentId, AuthFilesystemReadScope))
      return null;
    const result = await refresh({ environmentId, input: { resource } });
    if (needsReadAccess && !readEnvironmentScope(environmentId, AuthFilesystemReadScope))
      return null;
    // SCIENT-FORK:END
    if (result._tag === "Failure") throw squashAtomCommandFailure(result);
    return resolveAssetUrl(httpBaseUrl, result.value.relativeUrl);
  });
  // SCIENT-FORK:END
}

export function useAssetUrls(
  environmentId: EnvironmentId,
  resources: ReadonlyArray<AssetResource>,
): ReadonlyArray<string | null> {
  const preparedConnection = usePreparedConnection(environmentId);
  const { canReadFiles } = useFilesystemReadAccess(environmentId);
  const allowedResources = canReadFiles
    ? resources
    : resources.filter((resource) => !isFileResource(resource));
  const results = useAtomValue(
    assetEnvironment.createUrls({
      environmentId,
      resources: allowedResources,
    }),
  );
  if (preparedConnection._tag === "None") return resources.map(() => null);
  const urls: Array<string | null> = [];
  let resultIndex = 0;
  for (const resource of resources) {
    if (!canReadFiles && isFileResource(resource)) {
      urls.push(null);
      continue;
    }
    const result = results[resultIndex];
    resultIndex += 1;
    urls.push(
      result && AsyncResult.isSuccess(result)
        ? resolveAssetUrl(preparedConnection.value.httpBaseUrl, result.value.relativeUrl)
        : null,
    );
  }
  return urls;
}

function isFileResource(resource: AssetResource): boolean {
  return (
    // SCIENT-FORK:START — environment files need `filesystem:read` too.
    resource._tag === "environment-file" ||
    // SCIENT-FORK:END
    resource._tag === "workspace-file" ||
    resource._tag === "media-file" ||
    resource._tag === "draft-workspace-file" ||
    (resource._tag === "native-app-icon" && resource.app._tag === "app-path")
  );
}
