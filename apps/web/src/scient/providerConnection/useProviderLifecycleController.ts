import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderConnectionMethod,
  ProviderManagedRuntimeAction,
  ProviderRuntimePlan,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";

import { useContext } from "react";
import { ManagedInstallContext, OnboardingSignInContext } from "./onboardingSignIn";
import { readPreparedConnection } from "../../state/session";
import { isConnectionTargetOnThisDevice } from "./environmentLocality";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { isRuntimePlanStale } from "./isRuntimePlanStale";
import { startProviderSignIn } from "./providerSignInFlow";
import { openProviderAuthorizationPage } from "./providerSignInPage";
import type { ProviderSignInKey } from "./providerSignInRequests";

export interface ProviderLifecycleController {
  /** The environment and instance whose sign-in page openings this controller shares. */
  readonly signInKey: ProviderSignInKey;
  readonly canRequestAntigravityBrowser?: () => boolean;
  /**
   * Starts a sign-in. When it waits on a page Scient opens, this client opens
   * it once, even if the view that asked has closed by then.
   */
  readonly startConnection: (
    method: ProviderConnectionMethod,
    mode?: "connect" | "reauthenticate",
    antigravityFlow?: "code",
  ) => Promise<ServerProvider>;
  readonly cancelConnection: (operationId: string) => Promise<ServerProvider>;
  readonly submitAuthorizationCode: (
    operationId: string,
    authorizationCode: string,
  ) => Promise<ServerProvider>;
  readonly disconnect: () => Promise<ServerProvider>;
  readonly openAuthorizationPage: (url: string) => Promise<void>;
  readonly planRuntime: (action: ProviderManagedRuntimeAction) => Promise<ProviderRuntimePlan>;
  /** Starts the qualified managed release chosen by the explicit action. */
  readonly startRuntime: (
    plan: ProviderRuntimePlan,
    options?: { readonly acceptOlderThanSystem?: boolean },
  ) => Promise<ServerProvider>;
  readonly cancelRuntime: (operationId: string) => Promise<ServerProvider>;
  readonly updateExternalRuntime: () => Promise<ServerProvider>;
  /** Runs one full status check of this provider instance and returns what it found. */
  readonly refresh: (options?: { refreshModels: boolean }) => Promise<ServerProvider>;
}

function providerFromResult(
  providers: ReadonlyArray<ServerProvider>,
  instanceId: ServerProvider["instanceId"],
): ServerProvider {
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  if (!provider) throw new Error("Scient could not read the updated provider state.");
  return provider;
}

/** A plan for another action (a shared request's answer) is never started in this one's place. */
function planForAction(
  plan: ProviderRuntimePlan,
  action: ProviderManagedRuntimeAction,
): ProviderRuntimePlan {
  if (plan.action !== action)
    throw new Error("Scient prepared a different runtime action. Try again.");
  return plan;
}

function resultValue<A, E>(result: AtomCommandResult<A, E>, fallback: string): A {
  if (result._tag === "Success") return result.value;
  if (isAtomCommandInterrupted(result)) throw new Error("The provider action was cancelled.");
  const failure = squashAtomCommandFailure(result);
  throw failure instanceof Error ? failure : new Error(fallback);
}

/**
 * Plans and starts a reviewed runtime action for any provider instance. For
 * callers that act on several providers, where one controller per provider
 * would need a hook per instance.
 */
export function useStartProviderRuntimeAction(): (input: {
  readonly environmentId: EnvironmentId;
  readonly instanceId: ServerProvider["instanceId"];
  readonly action: ProviderManagedRuntimeAction;
  /** Why this plan must not start (it would not do what the caller offered), or null. */
  readonly refuse?: ((plan: ProviderRuntimePlan) => string | null) | undefined;
}) => Promise<ServerProvider> {
  const planProviderRuntime = useAtomCommand(serverEnvironment.planProviderRuntime, {
    reportFailure: false,
  });
  const startProviderRuntime = useAtomCommand(serverEnvironment.startProviderRuntime, {
    reportFailure: false,
  });
  return async ({ environmentId, instanceId, action, refuse }) => {
    const plan = planForAction(
      resultValue(
        await planProviderRuntime({ environmentId, input: { instanceId, action } }),
        "Scient could not prepare the provider runtime action.",
      ),
      action,
    );
    const refused = refuse?.(plan);
    if (refused) throw new Error(refused);
    const started = resultValue(
      await startProviderRuntime({
        environmentId,
        input: { instanceId, action: plan.action, catalogRevision: plan.catalogRevision },
      }),
      "Scient could not start the provider runtime action.",
    );
    return providerFromResult(started.providers, instanceId);
  };
}

/**
 * The production adapter between Scient's provider lifecycle UI and T3's
 * environment-scoped provider commands. It owns no provider state: every
 * successful action returns the canonical server snapshot.
 */
export function useProviderLifecycleController(input: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
}): ProviderLifecycleController {
  const startProviderConnection = useAtomCommand(serverEnvironment.startProviderConnection, {
    reportFailure: false,
  });
  const cancelProviderConnection = useAtomCommand(serverEnvironment.cancelProviderConnection, {
    reportFailure: false,
  });
  const submitProviderAuthorizationCode = useAtomCommand(
    serverEnvironment.submitProviderAuthorizationCode,
    { reportFailure: false },
  );
  const disconnectProvider = useAtomCommand(serverEnvironment.disconnectProvider, {
    reportFailure: false,
  });
  const planProviderRuntime = useAtomCommand(serverEnvironment.planProviderRuntime, {
    reportFailure: false,
  });
  const startProviderRuntime = useAtomCommand(serverEnvironment.startProviderRuntime, {
    reportFailure: false,
  });
  const cancelProviderRuntime = useAtomCommand(serverEnvironment.cancelProviderRuntime, {
    reportFailure: false,
  });
  const updateProvider = useAtomCommand(serverEnvironment.updateProvider, {
    reportFailure: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });

  const trackInstall = useContext(ManagedInstallContext);
  const onboarding = useContext(OnboardingSignInContext);
  const instanceId = input.provider.instanceId;
  const providerDriver = input.provider.driver;
  const signInKey = { environmentId: input.environmentId, instanceId };
  const providerName = input.provider.displayName?.trim() || "provider";
  const currentOperationId = input.provider.connection?.operation?.operationId ?? null;

  const canUseSystemBrowser =
    onboarding?.usesSystemBrowser ?? onboarding?.chromeProfile === undefined;
  const canRequestAntigravityBrowser = () => {
    // Resolve at launch, including after an install. A loopback URL alone can be a tunnel.
    if (!canUseSystemBrowser) return false;
    const connection = readPreparedConnection(input.environmentId);
    return connection !== null && isConnectionTargetOnThisDevice(connection.target);
  };
  const startConnection = async (
    method: ProviderConnectionMethod,
    mode?: "connect" | "reauthenticate",
    antigravityFlow?: "code",
  ) => {
    return startProviderSignIn({
      key: signInKey,
      chromeProfile: onboarding?.chromeProfile,
      onStartResult: onboarding?.beginLaunch?.(input.provider, "operation"),
      providerName,
      previousOperationId: currentOperationId,
      start: async (signInRequestId) => {
        onboarding?.requested(signInKey, signInRequestId);
        const result = await startProviderConnection({
          environmentId: input.environmentId,
          input: {
            instanceId,
            method,
            signInRequestId,
            ...(mode ? { mode } : {}),
            ...(method === "antigravity_google" &&
            antigravityFlow !== "code" &&
            mode !== "reauthenticate" &&
            canRequestAntigravityBrowser()
              ? { antigravityBrowser: true }
              : {}),
          },
        });
        const value = resultValue(result, "Scient could not start provider sign in.");
        return providerFromResult(value.providers, instanceId);
      },
      operationOf: (provider) => provider.connection?.operation,
    });
  };

  const cancelConnection = async (operationId: string) => {
    const result = await cancelProviderConnection({
      environmentId: input.environmentId,
      input: { instanceId, operationId },
    });
    const value = resultValue(result, "Scient could not cancel provider sign in.");
    return providerFromResult(value.providers, instanceId);
  };

  const submitAuthorizationCode = async (operationId: string, authorizationCode: string) => {
    const result = await submitProviderAuthorizationCode({
      environmentId: input.environmentId,
      input: { instanceId, operationId, authorizationCode },
    });
    const value = resultValue(result, "Scient could not submit the provider authorization code.");
    return providerFromResult(value.providers, instanceId);
  };

  const disconnect = async () => {
    const result = await disconnectProvider({
      environmentId: input.environmentId,
      input: { instanceId },
    });
    const value = resultValue(result, "Scient could not disconnect the provider account.");
    return providerFromResult(value.providers, instanceId);
  };

  const planRuntime = async (action: ProviderManagedRuntimeAction) => {
    const result = await planProviderRuntime({
      environmentId: input.environmentId,
      input: { instanceId, action },
    });
    return planForAction(
      resultValue(result, "Scient could not prepare the provider runtime action."),
      action,
    );
  };

  const startRuntime = async (
    plan: ProviderRuntimePlan,
    options?: { readonly acceptOlderThanSystem?: boolean },
  ) => {
    const start = async (currentPlan: ProviderRuntimePlan) =>
      resultValue(
        await startProviderRuntime({
          environmentId: input.environmentId,
          input: {
            instanceId,
            action: currentPlan.action,
            catalogRevision: currentPlan.catalogRevision,
            ...(options?.acceptOlderThanSystem === true ? { acceptOlderThanSystem: true } : {}),
          },
        }),
        "Scient could not start the provider runtime action.",
      );
    const value = await start(plan).catch(async (cause: unknown) => {
      if (plan.action === "remove" || !isRuntimePlanStale(cause)) throw cause;
      return start(await planRuntime(plan.action));
    });
    const started = providerFromResult(value.providers, instanceId);
    const op = started.connection?.runtime?.operation;
    if (plan.action === "install" && op?.action === "install") trackInstall?.(op.operationId);
    return started;
  };

  const cancelRuntime = async (operationId: string) => {
    const result = await cancelProviderRuntime({
      environmentId: input.environmentId,
      input: { instanceId, operationId },
    });
    const value = resultValue(result, "Scient could not cancel the provider runtime action.");
    return providerFromResult(value.providers, instanceId);
  };

  const updateExternalRuntime = async () => {
    const result = await updateProvider({
      environmentId: input.environmentId,
      input: { provider: providerDriver, instanceId },
    });
    const value = resultValue(result, "Scient could not update the provider.");
    return providerFromResult(value.providers, instanceId);
  };

  const refresh: ProviderLifecycleController["refresh"] = async (options) => {
    const result = await refreshProviders({
      environmentId: input.environmentId,
      input: { instanceId, ...(options?.refreshModels ? { refreshModels: true } : {}) },
    });
    const value = resultValue(result, "Scient could not check the provider.");
    return providerFromResult(value.providers, instanceId);
  };

  return {
    signInKey,
    canRequestAntigravityBrowser,
    startConnection,
    cancelConnection,
    submitAuthorizationCode,
    disconnect,
    openAuthorizationPage: (url) => openProviderAuthorizationPage(url, onboarding?.chromeProfile),
    planRuntime,
    startRuntime,
    cancelRuntime,
    updateExternalRuntime,
    refresh,
  };
}
