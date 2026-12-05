import { EnvironmentId } from "@t3tools/contracts";

import type { RelayEnvironmentView } from "../connection/useConnectionController";
import type { ConnectedEnvironmentSummary } from "../../state/remote-runtime-types";

const SHOWCASE_LOCAL_ENVIRONMENT_DISPLAY_URLS: Readonly<Record<string, string>> = {
  "Lab Workstation": "https://lab-workstation.tail9f3a.ts.net/",
  "University HPC": "https://hpc-node-07.tail9f3a.ts.net/",
  "MacBook Pro": "http://100.82.16.5:3773/",
};

export function applyShowcaseLocalEnvironmentDisplayUrls(
  environments: ReadonlyArray<ConnectedEnvironmentSummary>,
): ReadonlyArray<ConnectedEnvironmentSummary> {
  return environments.map((environment) => ({
    ...environment,
    displayUrl:
      SHOWCASE_LOCAL_ENVIRONMENT_DISPLAY_URLS[environment.environmentLabel] ??
      environment.displayUrl,
  }));
}

export function resolveShowcaseEnvironmentUpdateDisplayUrl(input: {
  readonly actualDisplayUrl: string;
  readonly presentedDisplayUrl: string;
  readonly submittedDisplayUrl: string;
}): string {
  return input.submittedDisplayUrl === input.presentedDisplayUrl
    ? input.actualDisplayUrl
    : input.submittedDisplayUrl;
}

const fieldLaptopId = EnvironmentId.make("showcase-field-laptop");
const fieldLaptopEndpoint = {
  httpBaseUrl: "https://field-laptop.lumen-lab.org",
  wsBaseUrl: "wss://field-laptop.lumen-lab.org",
  providerKind: "t3_relay" as const,
};

export const SHOWCASE_CONNECTED_CLOUD_ENVIRONMENTS: ReadonlyArray<ConnectedEnvironmentSummary> = [
  {
    environmentId: EnvironmentId.make("showcase-gpu-node"),
    // oxlint-disable-next-line t3code/no-untranslated-copy -- showcase fixture data
    environmentLabel: "GPU Node",
    displayUrl: "https://gpu-node.lumen-lab.org",
    isRelayManaged: true,
    isEnabled: true,
    connectionState: "connected",
    connectionError: null,
    connectionErrorTraceId: null,
  },
];

export const SHOWCASE_AVAILABLE_CLOUD_ENVIRONMENTS: ReadonlyArray<RelayEnvironmentView> = [
  {
    environment: {
      environmentId: fieldLaptopId,
      // oxlint-disable-next-line t3code/no-untranslated-copy -- showcase fixture data
      label: "Field Laptop",
      endpoint: fieldLaptopEndpoint,
      linkedAt: "2026-07-16T08:00:00.000Z",
    },
    availability: "online",
    status: {
      environmentId: fieldLaptopId,
      endpoint: fieldLaptopEndpoint,
      status: "online",
      checkedAt: "2026-07-16T08:41:00.000Z",
    },
    error: null,
    traceId: null,
  },
];
