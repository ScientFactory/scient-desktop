import { useAtomValue } from "@effect/atom-react";
import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isWildcardHost } from "@t3tools/shared/hostClassification";
import { isLoopbackHost } from "@t3tools/shared/preview";
// SCIENT-FORK:START — every loopback alias, such as 127.0.0.2, routes through the environment;
// MCP elicitation links are validated by the same host test.
import { listensOnLoopback } from "@t3tools/shared/hostClassification";
// SCIENT-FORK:END
import * as Schema from "effect/Schema";
import { msg, useMessages } from "gt-react";

import { isElectron } from "~/env";

import { readLocalApi } from "~/localApi";
import { environmentPresentations } from "~/state/presentation";
import {
  canForwardPorts,
  forwardedUrl,
  forwardPort,
  PortForwardSameMachineError,
  useForwardLocality,
} from "~/state/portForwards";
import { useEnvironmentScope } from "~/state/session";

import {
  resolveReachableExternalServerUrl,
  tunnelsEnvironmentLoopback,
} from "./browserTargetResolver";

const isSameMachineError = Schema.is(PortForwardSameMachineError);

/** The port of an http(s) URL on a loopback or wildcard host; null for any other URL. */
export function loopbackWebPort(url: string): number | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    // SCIENT-FORK:START — every loopback alias routes through the environment.
    if (!listensOnLoopback(parsed.hostname)) return null;
    // SCIENT-FORK:END
    return Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
  } catch {
    return null;
  }
}

/**
 * Opens a URL from an environment's output in the system browser. That browser reaches another
 * machine's loopback only through a desktop forward or the environment's private address, so
 * those URLs open through one or not at all.
 */
export function useOpenInSystemBrowser(
  environmentId: EnvironmentId | null,
): (url: string) => Promise<void> {
  const m = useMessages();
  // Select flags, not the presentation: its server config changes on every provider or settings push.
  const connectedForwardable = useAtomValue(environmentPresentations.presentationsAtom, (all) => {
    const environment = environmentId === null ? undefined : all.get(environmentId);
    return environment?.connection.phase === "connected" && canForwardPorts(environment);
  });
  const tunnelsLoopback = useAtomValue(environmentPresentations.presentationsAtom, (all) =>
    tunnelsEnvironmentLoopback(
      environmentId === null ? undefined : all.get(environmentId)?.entry.target,
    ),
  );
  const forwardable =
    useEnvironmentScope(environmentId, AuthTerminalOperateScope) && connectedForwardable;
  const locality = useForwardLocality(forwardable ? environmentId : null);
  return async (url) => {
    const api = readLocalApi();
    if (!api) throw new Error(m(msg("Link opening is unavailable.")));
    const port = loopbackWebPort(url);
    if (environmentId === null || port === null) {
      await api.shell.openExternal(url);
      return;
    }
    const unreachable = () =>
      new Error(
        m(
          msg`localhost:${{ port }} runs on another machine, and port forwarding isn't available for it right now.`,
        ),
      );
    if (!isElectron) {
      // No forward on the web: use the environment's own private address, or refuse.
      let reachable: string;
      try {
        reachable = resolveReachableExternalServerUrl(environmentId, url);
      } catch {
        throw unreachable();
      }
      await api.shell.openExternal(reachable);
      return;
    }
    if (locality === "local" || !tunnelsLoopback) {
      await api.shell.openExternal(url);
      return;
    }
    // SCIENT-FORK:START — a forward keeps only the port, not a loopback alias's own address; a
    // wildcard bind also listens on loopback, so it forwards too.
    const host = new URL(url).hostname;
    if (!forwardable || (!isLoopbackHost(host) && !isWildcardHost(host))) throw unreachable();
    // SCIENT-FORK:END
    // Starting a forward runs the probe; only a confirmed local environment opens directly.
    // SCIENT-FORK:START — the desktop can finish the locality probe during this click.
    const forward = await forwardPort(environmentId, port, m).catch((error: unknown) => {
      if (isSameMachineError(error)) return null;
      throw error;
    });
    await api.shell.openExternal(forward === null ? url : forwardedUrl(forward, url));
    // SCIENT-FORK:END
  };
}
