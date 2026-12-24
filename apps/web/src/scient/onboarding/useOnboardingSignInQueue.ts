import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderConnectionMethod,
  ProviderConnectionOperation,
} from "@t3tools/contracts/providerLifecycle";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { createContext, useRef, useState } from "react";
import {
  isActiveProviderConnectionOperation,
  isProviderRuntimePresentedAsInstalled,
} from "../providerConnection/providerConnectionPresentation";
import { isProviderSignInStartingHere } from "../providerConnection/providerSignInStarting";
import { useProviderSignInChanges } from "../providerConnection/providerSignInRequests";
import { needsUsableModel } from "../providerConnection/modelSetupState";
import { oneClickSignInMethod } from "../providerConnection/oneClickSignIn";
import type { GettingStartedProviderChoice } from "./ScientGettingStartedView";

interface Setup {
  readonly instanceId: ProviderInstanceId;
  readonly installId: string;
  // Null means the user must choose an account or a method first.
  readonly method: ProviderConnectionMethod | null;
}

interface Launch {
  readonly field: "operation" | "accountOperation";
  readonly instanceId: ProviderInstanceId;
  readonly previousId: string | undefined;
  readonly installId: string | undefined;
  readonly operationId?: string;
}

function active(provider: ServerProvider) {
  return (
    isActiveProviderConnectionOperation(provider.connection?.operation) ||
    isActiveProviderConnectionOperation(provider.connection?.accountOperation)
  );
}

// Store intentions only. Each row uses its live controller and browser choice when its turn comes.
// The lifetime is one Connect step on one environment. Settings and other windows are independent.
export function useOnboardingSignInQueue(
  environmentId: EnvironmentId,
  choices: readonly GettingStartedProviderChoice[],
  dialog: ProviderInstanceId | undefined,
  returning: boolean,
) {
  useProviderSignInChanges();
  const [waiting, setWaiting] = useState<readonly Setup[]>([]);
  const [launches, setLaunches] = useState<readonly Launch[]>([]);
  const claimed = useRef(new WeakSet<Setup>());
  const find = (id: ProviderInstanceId) =>
    choices.find((choice) => choice.entry?.instanceId === id);
  const starting = (instanceId: ProviderInstanceId) =>
    isProviderSignInStartingHere({ environmentId, instanceId });
  const current = waiting.filter((job) => {
    const choice = find(job.instanceId);
    const provider = choice?.entry?.snapshot;
    if (
      !provider?.enabled ||
      !choice?.actionable ||
      choice.ready ||
      active(provider) ||
      starting(job.instanceId)
    )
      return false;
    const runtime = provider.connection?.runtime?.operation;
    if (
      runtime?.operationId !== job.installId ||
      runtime.status !== "succeeded" ||
      !isProviderRuntimePresentedAsInstalled(provider)
    )
      return false;
    if (job.method === null) {
      // A connected account does not prove a model: the agent may still have none that can run.
      if (needsUsableModel(provider)) return true;
      if (provider.auth.required !== false && provider.auth.status === "authenticated")
        return false;
      return !provider.connection?.accounts?.some((a) => a.connected);
    }
    return (
      provider.auth.status !== "authenticated" &&
      provider.auth.required !== false &&
      oneClickSignInMethod(provider) === job.method
    );
  });
  if (current.length !== waiting.length) setWaiting(current);

  // A start reply can arrive before the corresponding streamed snapshot. Keep the
  // slot through that gap, then let the provider's real operation decide when it ends.
  const live = launches.filter(({ field, instanceId, installId, previousId, operationId }) => {
    const choice = find(instanceId);
    const provider = choice?.entry?.snapshot;
    if (
      !provider?.enabled ||
      !choice?.actionable ||
      (field === "operation" && (choice.ready || provider.auth.status === "authenticated"))
    )
      return false;
    const connection = provider.connection;
    if (connection?.runtime?.operation?.operationId !== installId) return false;
    // Once the stream has advanced past the pre-start state it owns the row,
    // including a newer retry that superseded the original operation.
    const id = connection?.[field]?.operationId;
    return id === previousId && (!operationId || id !== operationId);
  });
  if (live.length !== launches.length) setLaunches(live);
  const hasOtherLogin = (except?: ProviderInstanceId) =>
    live.some((item) => item.instanceId !== except) ||
    choices.some(
      ({ entry }) =>
        entry?.enabled &&
        entry.instanceId !== except &&
        (active(entry.snapshot) || starting(entry.instanceId)),
    );
  const busy = returning || hasOtherLogin();
  const next = busy
    ? undefined
    : dialog
      ? current.find((job) => job.instanceId === dialog)
      : current[0];

  function enqueue(job: Setup) {
    setWaiting((items) => [...items.filter((other) => other.instanceId !== job.instanceId), job]);
  }
  function claim(job: Setup) {
    // An explicit click may race automatic dispatch or React's effect replay.
    if (claimed.current.has(job)) return false;
    claimed.current.add(job);
    setWaiting((items) => items.filter((item) => item !== job));
    return true;
  }

  // Track at the command boundary. A dialog may close before the start reply arrives.
  function beginLaunch(provider: ServerProvider, field: Launch["field"]) {
    const launch: Launch = {
      field,
      instanceId: provider.instanceId,
      previousId: provider.connection?.[field]?.operationId,
      installId: provider.connection?.runtime?.operation?.operationId,
    };
    setLaunches((items) => [...items, launch]);
    return (op: ProviderConnectionOperation | null | undefined) => {
      const operationId = isActiveProviderConnectionOperation(op) ? op?.operationId : undefined;
      setLaunches((items) =>
        items.flatMap((item) =>
          item !== launch ? [item] : operationId ? [{ ...launch, operationId }] : [],
        ),
      );
    };
  }
  return { current, next, enqueue, claim, live, beginLaunch, hasOtherLogin };
}

export const OnboardingSetupContext = createContext<ReturnType<
  typeof useOnboardingSignInQueue
> | null>(null);
