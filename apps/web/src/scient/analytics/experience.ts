import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { clientPresentationMetadata } from "../../connection/clientMetadata";
import { readHostEnvironmentId } from "../../state/primaryEnvironment";
import { readPrimaryEnvironmentId } from "../../state/environments";
import { recordScientAnalyticsInContext, scientAnalyticsProductContext } from "./client";

export type Fields = Record<string, string | number | boolean>;
export type Observe = ((step: string, fields?: Fields) => void) & { readonly context?: string };

export function clientDimensions(id: EnvironmentId): Fields {
  const bridge = window.desktopBridge;
  const local = readHostEnvironmentId() ?? (bridge ? readPrimaryEnvironmentId() : null);
  const client = clientPresentationMetadata({
    desktopBridge: bridge,
    appVersion: "0.0.0",
    hosted: false,
    identity: navigator,
  });
  return {
    route: local == null ? "unknown" : local === id ? "local" : "linked",
    clientOs: client.os ?? "unknown",
    clientDeviceType: client.deviceType === "mobile" ? "phone" : (client.deviceType ?? "unknown"),
  };
}

/** Capture once. Reconnect, restart and permission changes cannot rebind a delayed outcome. */
export function observation(
  id: EnvironmentId | undefined,
  signal: "experience" | "dictation",
  dimensions: Fields = {},
): Observe | undefined {
  try {
    const environment = id ?? readPrimaryEnvironmentId();
    if (!environment) return;
    const context = scientAnalyticsProductContext(environment);
    if (!context) return;
    const client = clientDimensions(environment);
    const observe: Observe = (step, fields) => {
      try {
        recordScientAnalyticsInContext(environment, context, {
          name: "work.observed",
          properties: { ...client, ...dimensions, ...fields, signal, step },
        });
      } catch {
        /* Measurement must not change the action. */
      }
    };
    return Object.assign(observe, { context });
  } catch {
    return;
  }
}

export const elapsed = (start: number) => Math.max(0, Math.round(performance.now() - start));
