import { msg, T, useGT, useMessages } from "gt-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  ProviderConnectionAccount,
  ProviderConnectionOperation,
} from "@t3tools/contracts/providerLifecycle";
import type { ServerProvider } from "@t3tools/contracts/server";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CheckCircle2Icon,
  CopyIcon,
  ExternalLinkIcon,
  LoaderIcon,
  LogOutIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import { useContext, useState } from "react";
import { useEnvironmentIsOnThisDevice } from "./environmentLocality";
import { OnboardingSignInContext } from "./onboardingSignIn";

import { Button } from "../../components/ui/button";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderAuthorizationCodeForm } from "./ProviderAuthorizationCodeForm";
import {
  isActiveProviderConnectionOperation,
  providerLifecycleFailureMessage,
} from "./providerConnectionPresentation";
import { ProviderSignInFailureText, ProviderSignInReportButton } from "./ProviderSignInReport";
import { watchDesktopReturn } from "./providerSignInRequests";
import { startProviderSignIn } from "./providerSignInFlow";
import { useProviderSignInBrowser } from "./useProviderSignInBrowser";
import {
  type ScientAgentAnswerDraft,
  scientAgentAccountOperation,
  scientAgentAccounts,
  scientAgentAccountSections,
  scientAgentAnswerFor,
  scientAgentAnswerInput,
} from "./scientAgentAccountList";

const ACCOUNT_METHOD = "scient_agent_account";

class SignInInterrupted extends Schema.TaggedError<SignInInterrupted>()("SignInInterrupted", {}) {}

const isSignInInterrupted = Schema.is(SignInInterrupted);

type Pending =
  | { readonly kind: "sign-in" | "sign-out"; readonly account: string }
  | { readonly kind: "answer" | "cancel" }
  | null;

/**
 * Sign-in to the model accounts Scient Agent supports. The agent reports the
 * list and runs each sign-in; this shows the list and what the agent asks for.
 */
export function ScientAgentAccounts(props: {
  readonly environmentId: EnvironmentId;
  readonly provider: ServerProvider;
  readonly disabled?: boolean;
  /** Only these accounts, without the heading or search: one sign-in offered where it is needed. */
  readonly only?: (account: ProviderConnectionAccount) => boolean;
}) {
  const startConnection = useAtomCommand(serverEnvironment.startProviderConnection, {
    reportFailure: false,
  });
  const cancelConnection = useAtomCommand(serverEnvironment.cancelProviderConnection, {
    reportFailure: false,
  });
  const submitAnswer = useAtomCommand(serverEnvironment.submitProviderAuthorizationCode, {
    reportFailure: false,
  });
  const disconnect = useAtomCommand(serverEnvironment.disconnectProvider, {
    reportFailure: false,
  });
  const onThisDevice = useEnvironmentIsOnThisDevice(props.environmentId);
  const onboarding = useContext(OnboardingSignInContext);
  const m = useMessages();
  const [query, setQuery] = useState("");
  // What was typed belongs to the sign-in and question it was typed for.
  // Another client can replace that sign-in with one for a different account,
  // or answer the question so the agent asks the next; the draft must not
  // follow it there.
  const [draft, setDraft] = useState<ScientAgentAnswerDraft>({
    operationId: "",
    questionId: undefined,
    value: "",
  });
  const [pending, setPending] = useState<Pending>(null);
  // `signIn` names the account whose sign-in start failed, so that failure alone
  // can be told apart from the failed sign-in the server records for it.
  const [error, setError] = useState<{ readonly text: string; readonly signIn?: string } | null>(
    null,
  );
  const { copyToClipboard } = useCopyToClipboard();
  const gt = useGT();

  const listed = scientAgentAccounts(props.provider);
  const operation = scientAgentAccountOperation(props.provider);
  const active = isActiveProviderConnectionOperation(operation) ? operation : null;
  const failed = operation?.status === "failed" ? operation : null;
  const answer = scientAgentAnswerFor(draft, active);
  const setAnswer = (value: string) =>
    setDraft({ operationId: active?.operationId ?? "", questionId: active?.questionId, value });
  const signInKey = { environmentId: props.environmentId, instanceId: props.provider.instanceId };
  const providerName = props.provider.displayName?.trim() || "Scient Agent";
  const browser = useProviderSignInBrowser(signInKey, active, providerName);
  const shownError =
    error?.text ?? (browser.opening?.status === "failed" ? browser.opening.error : null);
  // Without a list there is nothing to choose from, but a sign-in that is
  // running or just failed is still shown.
  if (listed === undefined && active === null && failed === null) return null;
  const accounts = (listed ?? []).filter((account) => props.only?.(account) ?? true);

  const instanceId = props.provider.instanceId;
  const nameOf = (id: string | undefined) =>
    accounts.find((account) => account.id === id)?.name ?? gt`the account`;
  const busy = pending !== null || props.disabled === true;
  // A sign-in the agent refused fails twice: the click's own reply, and the
  // failed sign-in the server records. Say it once, naming the account.
  const repeatedFailure =
    failed !== null &&
    failed.message.length > 0 &&
    error?.signIn !== undefined &&
    error.signIn === failed.account &&
    error.text.includes(failed.message)
      ? `${nameOf(failed.account)}: ${failed.message}`
      : null;

  const fail = (failure: unknown, fallback: string, signIn?: string) =>
    setError({
      text: providerLifecycleFailureMessage(failure, fallback),
      ...(signIn === undefined ? {} : { signIn }),
    });

  const signIn = async (account: ProviderConnectionAccount) => {
    setError(null);
    setPending({ kind: "sign-in", account: account.id });
    // Opens the account's sign-in page for this client once, even if this view
    // closes. A failure is thrown into the opener unwrapped, so it can keep the
    // request id when the outcome is unknown (a lost reply) and release it when
    // the server rejected the start.
    const failure = await startProviderSignIn({
      key: signInKey,
      chromeProfile: onboarding?.chromeProfile,
      onStartResult: onboarding?.beginLaunch?.(props.provider, "accountOperation"),
      providerName,
      previousOperationId: operation?.operationId ?? null,
      start: async (signInRequestId) => {
        const desktopReturn =
          onThisDevice && account.kind !== "key"
            ? await window.desktopBridge?.prepareProviderReturn?.().catch(() => null)
            : null;
        if (desktopReturn) watchDesktopReturn(signInKey, signInRequestId, desktopReturn);
        onboarding?.requested(signInKey, signInRequestId, !!desktopReturn);
        const result = await startConnection({
          environmentId: props.environmentId,
          input: {
            instanceId,
            method: ACCOUNT_METHOD,
            account: account.id,
            signInRequestId,
            ...(desktopReturn ? { desktopReturn } : {}),
          },
        });
        if (result._tag === "Success") return result.value;
        throw isAtomCommandInterrupted(result)
          ? new SignInInterrupted()
          : squashAtomCommandFailure(result);
      },
      operationOf: (started) =>
        started.providers.find((provider) => provider.instanceId === instanceId)?.connection
          ?.accountOperation,
    }).then(
      () => null,
      (cause: unknown) => cause,
    );
    setPending(null);
    if (failure !== null && !isSignInInterrupted(failure)) {
      fail(
        failure,
        m(msg`Scient could not start the ${{ account: account.name }} sign-in.`),
        account.id,
      );
    }
  };

  const signOut = async (account: ProviderConnectionAccount) => {
    setError(null);
    setPending({ kind: "sign-out", account: account.id });
    const result = await disconnect({
      environmentId: props.environmentId,
      input: { instanceId, account: account.id },
    });
    setPending(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      fail(
        squashAtomCommandFailure(result),
        m(msg`Scient could not sign out of ${{ account: account.name }}.`),
      );
    }
  };

  const sendAnswer = async (current: ProviderConnectionOperation) => {
    if (answer.trim().length === 0) return;
    setError(null);
    setPending({ kind: "answer" });
    const result = await submitAnswer({
      environmentId: props.environmentId,
      input: scientAgentAnswerInput(instanceId, current, answer),
    });
    setPending(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        fail(
          squashAtomCommandFailure(result),
          m(msg("Scient could not hand your answer to Scient Agent.")),
        );
      }
      return;
    }
    setAnswer("");
  };

  const cancel = async (current: ProviderConnectionOperation) => {
    setError(null);
    setPending({ kind: "cancel" });
    const result = await cancelConnection({
      environmentId: props.environmentId,
      input: { instanceId, operationId: current.operationId },
    });
    setPending(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      fail(squashAtomCommandFailure(result), m(msg("Scient could not cancel the sign-in.")));
    }
  };

  const sections = scientAgentAccountSections(accounts, query);
  const activeKind = accounts.find((account) => account.id === active?.account)?.kind;
  const nothingMatches =
    sections.yours.length + sections.accounts.length + sections.keys.length === 0;

  return (
    <section aria-label={gt`Model accounts`} className="space-y-3">
      {props.only ? null : (
        <p className="text-sm font-medium text-foreground">
          <T>Model accounts</T>
        </p>
      )}
      {active ? (
        <div className="space-y-3 rounded-lg border bg-muted/30 p-3">
          <div className="flex items-start gap-3">
            <LoaderIcon className="mt-0.5 size-5 shrink-0 animate-spin text-primary" aria-hidden />
            <div className="min-w-0">
              <p className="text-sm font-medium text-foreground">
                {active.status === "verifying"
                  ? gt`Verifying ${{ account: nameOf(active.account) }}`
                  : gt`Signing in to ${{ account: nameOf(active.account) }}`}
              </p>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                {active.instructions ?? active.message}
              </p>
            </div>
          </div>
          {active.userCode ? (
            <div className="flex items-center justify-between gap-3 rounded-lg border bg-background p-3">
              <div>
                <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
                  <T>Device code</T>
                </p>
                <code className="mt-1 block text-base font-semibold tracking-wider text-foreground">
                  {active.userCode}
                </code>
              </div>
              <Button
                type="button"
                size="icon-sm"
                variant="outline"
                aria-label={gt`Copy device code`}
                onClick={() => copyToClipboard(active.userCode!, undefined)}
              >
                <CopyIcon />
              </Button>
            </div>
          ) : null}
          {active.acceptsAuthorizationCode === true && active.status !== "verifying" ? (
            <ProviderAuthorizationCodeForm
              authorizationCode={answer}
              disabled={busy}
              inputLabel={
                active.instructions ?? gt`Answer for ${{ account: nameOf(active.account) }}`
              }
              onAuthorizationCodeChange={setAnswer}
              onSubmit={() => void sendAnswer(active)}
              placeholder={activeKind === "key" ? gt`Paste the API key` : gt`Paste the code or URL`}
              providerName={nameOf(active.account)}
              // Always hidden: a key, a code and a redirect URL are all
              // credentials, and the list that says which this is can be missing.
              secret
              submitting={pending?.kind === "answer"}
            />
          ) : null}
          <div className="flex flex-wrap items-center justify-between gap-2">
            {active.authorizationUrl ? (
              <Button
                type="button"
                size="sm"
                variant="ghost-primary"
                onClick={() => void browser.reopen()}
              >
                <ExternalLinkIcon />
                <T>Open the sign-in page</T>
              </Button>
            ) : (
              <span />
            )}
            <Button
              type="button"
              size="sm"
              variant="ghost-destructive-action"
              disabled={busy}
              onClick={() => void cancel(active)}
            >
              {pending?.kind === "cancel" ? <LoaderIcon className="animate-spin" /> : <XIcon />}
              <T>Cancel</T>
            </Button>
          </div>
        </div>
      ) : listed === undefined ? null : (
        <>
          {props.only ? null : (
            <input
              aria-label={gt`Search model accounts`}
              autoCapitalize="none"
              autoComplete="off"
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none transition-colors placeholder:text-placeholder focus-visible:border-ring"
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={gt`Search accounts and keys`}
              spellCheck={false}
              type="search"
              value={query}
            />
          )}
          <div className="max-h-64 overflow-y-auto overscroll-contain rounded-lg border bg-background">
            <AccountGroup
              accounts={sections.yours}
              busy={busy}
              label={gt`Your accounts`}
              pending={pending}
              onSignIn={signIn}
              onSignOut={signOut}
            />
            <AccountGroup
              accounts={sections.accounts}
              busy={busy}
              label={gt`Sign in with an account`}
              pending={pending}
              onSignIn={signIn}
              onSignOut={signOut}
            />
            <AccountGroup
              accounts={sections.keys}
              busy={busy}
              label={gt`Add an API key`}
              pending={pending}
              onSignIn={signIn}
              onSignOut={signOut}
            />
            {nothingMatches ? (
              <p className="p-3 text-xs text-muted-foreground">
                <T>No account matches that search.</T>
              </p>
            ) : null}
          </div>
        </>
      )}
      {failed && repeatedFailure === null ? (
        <ProviderSignInFailureText operation={failed} provider={props.provider}>
          <p className="text-xs leading-relaxed text-muted-foreground" role="status">
            {nameOf(failed.account)}: {failed.message}
          </p>
        </ProviderSignInFailureText>
      ) : null}
      {shownError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/5 p-3 text-xs leading-relaxed text-destructive"
        >
          <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1">{repeatedFailure ?? shownError}</span>
          {repeatedFailure !== null ? (
            <ProviderSignInReportButton operation={failed} provider={props.provider} />
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function AccountGroup(props: {
  readonly accounts: ReadonlyArray<ProviderConnectionAccount>;
  readonly busy: boolean;
  readonly label: string;
  readonly pending: Pending;
  readonly onSignIn: (account: ProviderConnectionAccount) => Promise<void>;
  readonly onSignOut: (account: ProviderConnectionAccount) => Promise<void>;
}) {
  const gt = useGT();
  if (props.accounts.length === 0) return null;
  const working = (account: ProviderConnectionAccount, kind: "sign-in" | "sign-out") =>
    props.pending?.kind === kind && props.pending.account === account.id;
  return (
    <div>
      {/* Opaque: rows scroll under it, and dark themes' muted color is nearly transparent. */}
      <p className="sticky top-0 z-10 border-b bg-background bg-linear-to-b from-muted to-muted px-3 py-1.5 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
        {props.label}
      </p>
      <ul className="divide-y">
        {props.accounts.map((account) => (
          <li key={account.id} className="flex items-center justify-between gap-3 px-3 py-2">
            <span className="flex min-w-0 items-center gap-2 text-sm text-foreground">
              {account.connected ? (
                <CheckCircle2Icon className="size-4 shrink-0 text-success" aria-hidden />
              ) : null}
              <span className="truncate">{account.name}</span>
            </span>
            <span className="flex shrink-0 items-center gap-1">
              {account.connected ? null : (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-primary"
                  disabled={props.busy}
                  onClick={() => void props.onSignIn(account)}
                >
                  {working(account, "sign-in") ? <LoaderIcon className="animate-spin" /> : null}
                  {account.kind === "key" ? gt`Add key` : gt`Sign in`}
                </Button>
              )}
              {/* A stored sign-in can be removed whether or not it still works. */}
              {account.canDisconnect ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost-destructive-action"
                  disabled={props.busy}
                  onClick={() => void props.onSignOut(account)}
                >
                  {working(account, "sign-out") ? (
                    <LoaderIcon className="animate-spin" />
                  ) : (
                    <LogOutIcon />
                  )}
                  <T>Sign out</T>
                </Button>
              ) : account.connected ? (
                <span className="text-xs text-muted-foreground">
                  <T>From environment</T>
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
