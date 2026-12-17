import type { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import {
  makeAcpRegistryDriver,
  type AcpRegistryDriverEnv,
} from "@t3tools/provider-acp-registry/server/driver";
import { makeFxDriver } from "@t3tools/provider-fx/server";
import { makeKiroDriver } from "@t3tools/provider-kiro/server";
import { ProviderHost } from "@t3tools/provider-core/server/ProviderHost";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";

import { ServerSettingsService } from "../serverSettings.ts";
import { scientAcpProviderBridge } from "../orchestration-v2/Adapters/ScientAcpApplicationBridge.ts";
import { makeAcpRegistryManagedRuntimeActions } from "../scient/providerLifecycle/AcpRegistryManagedRuntimeActions.ts";
import type { ScientProviderDriver } from "./ScientProviderInstance.ts";

/** fx speaks ACP without a private system seam, so its awareness rides the first prompt. */
export const FxDriver = makeFxDriver({ application: scientAcpProviderBridge });

/** Kiro gets Scient's prompts and runtime instructions, not T3 Code's; awareness rides the first prompt. */
export const KiroDriver = makeKiroDriver({ application: scientAcpProviderBridge });

export type AcpRegistryCompositionEnv = AcpRegistryDriverEnv | ServerSettingsService;

const acpRegistryPackageDriver = makeAcpRegistryDriver({
  application: scientAcpProviderBridge,
  productName: "Scient",
});

/** Keep installation ownership in Scient while the package owns ACP Registry protocol behavior. */
export const AcpRegistryDriver = {
  ...acpRegistryPackageDriver,
  create: Effect.fn("AppProviderDriverComposition.create")(function* (input) {
    const host = yield* ProviderHost;
    const hostEnvironment = yield* HostProcess.Environment;
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      input.environment,
      hostEnvironment,
    );
    const settings = { ...input.config, enabled: input.enabled } satisfies AcpRegistrySettings;
    const managedRuntimeActions = yield* makeAcpRegistryManagedRuntimeActions({
      instanceId: input.instanceId,
      settings,
      environment: processEnvironment,
      instanceEnvironment: input.environment,
      cwd: host.paths.cwd,
    });
    const instance = yield* acpRegistryPackageDriver.create(input);
    return { ...instance, managedRuntimeActions };
  }),
} satisfies ScientProviderDriver<AcpRegistrySettings, AcpRegistryCompositionEnv>;
