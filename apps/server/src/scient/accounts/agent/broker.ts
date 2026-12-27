import type { PreviewAutomationError } from "@t3tools/contracts/previewAutomation";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import * as Effect from "effect/Effect";
import type {
  PreviewAutomationBroker,
  PreviewAutomationInvokeInput,
} from "../../../mcp/PreviewAutomationBroker.ts";
import { fail } from "../AccountsService.ts";
import type { PersistentOpen } from "./persistentOpen.ts";

type Invoke<E> = <A>(
  operation: PreviewAutomationInvokeInput["operation"],
  input: unknown,
  tabId?: PreviewTabId,
) => Effect.Effect<A, E>;

interface InvokeOptions {
  /** Keep later inspections and writes in the store selected at open. */
  readonly persistent?: PersistentOpen | undefined;
  /** Only the guarded engine may submit a saved credential. */
  readonly guardedSignIn?: true;
  /** False for reads in the background, which must not change the agent's current tab. */
  readonly updateCurrentTab?: boolean;
  /** Longer than the broker's default, for an operation that waits on the site. */
  readonly timeoutMs?: number;
}

/** Calls the preview browser for one invocation, optionally turning its errors into `E`. */
export function previewInvoker<E>(
  broker: PreviewAutomationBroker["Service"],
  scope: PreviewAutomationInvokeInput["scope"],
  options: InvokeOptions & { readonly mapError: (error: PreviewAutomationError) => E },
): Invoke<E>;
export function previewInvoker(
  broker: PreviewAutomationBroker["Service"],
  scope: PreviewAutomationInvokeInput["scope"],
  options?: InvokeOptions,
): Invoke<PreviewAutomationError>;
export function previewInvoker<E>(
  broker: PreviewAutomationBroker["Service"],
  scope: PreviewAutomationInvokeInput["scope"],
  {
    mapError,
    persistent,
    ...request
  }: InvokeOptions & { readonly mapError?: (error: PreviewAutomationError) => E } = {},
): Invoke<E | PreviewAutomationError> {
  return <A>(
    operation: PreviewAutomationInvokeInput["operation"],
    input: unknown,
    tabId?: PreviewTabId,
  ) => {
    const call = broker.invoke<A>({
      scope,
      operation,
      input: persistent?.scientPersistentKey ? { ...(input as object), ...persistent } : input,
      ...(tabId === undefined ? {} : { tabId }),
      ...request,
    });
    return mapError ? call.pipe(Effect.mapError(mapError)) : call;
  };
}

/** Saved logins go into Scient's browser: Chrome is the person's, with its own sign-ins. */
export const refuseChromeTab = (tabId: PreviewTabId | undefined) =>
  tabId?.startsWith("chrome:")
    ? Effect.fail(
        fail(
          "denied",
          "Scient uses saved logins only in its own browser. Open the page there, or ask the user to sign in to it in Chrome.",
        ),
      )
    : Effect.void;

/** Browser errors are written for agents (a full tab limit, a closed tab); keep them. */
export const browserFailure = (fallback: string) => (error: PreviewAutomationError) =>
  fail("unavailable", error.message || fallback);
