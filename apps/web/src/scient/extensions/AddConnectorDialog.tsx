import { VaultSecretRef } from "@t3tools/contracts/scient/secrets";
import type { AccountSummary } from "@t3tools/contracts/scient/accounts";
import type {
  ConnectorAddInput,
  ConnectorSummary,
  CredentialStrategy,
  DiscoverEntry,
} from "@t3tools/contracts/scient/extensions";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { connectorKeyFits } from "@t3tools/shared/scientConnectorKeys";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { useEffect, useState } from "react";

import { SecretInput } from "../../components/settings/SecretInput";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { NativeSelect } from "../../components/ui/select";
import { toastManager } from "../../components/ui/toast";
import type { MessageResolver } from "../../i18n/messages";
import { useEnvironmentQuery } from "../../state/query";
import { ApiKeyAccountPicker, keyOptions } from "../accounts/ApiKeyAccountPicker";
import { accountsState } from "../accounts/accountsState";
import { useAccountsExternalIdentities } from "../accounts/useAccountsExternalIdentities";
import { useAtomCommand } from "../../state/use-atom-command";
import { AddLocalConnectorDialog } from "./AddLocalConnectorDialog";
import { addOptions, anotherAccountRemote } from "./connectorAccounts";
import { AccountNameField, AvailableInField, useAddProjects } from "./ConnectorAddOptions";
import { addConnector, startConnectorSignIn } from "./extensionsState";
import { GitHubConnect, type SourceControlLogin } from "./GitHubConnect";
import {
  ActionError,
  commandFailureMessage,
  commandFailureMove,
  commandFailureRetryable,
  SignInBlockedNotice,
} from "./ExtensionsFeedback";
import {
  entryAddTarget,
  entryNeedsToken,
  validateCuratedAddress,
  installableRemotes,
  validateConnectorUrl,
  validateHeaderName,
} from "./extensionsView";
import { type NamedValue, NamedValueRows } from "./NamedValueRows";
import { openAuthorizationPage } from "./openAuthorizationPage";

type AuthMode = "automatic" | "api-key";

/** `msg()` strings: resolve them where they are shown. */
const STRATEGY_LABELS: Readonly<Record<CredentialStrategy, string>> = {
  bearer: msg("Bearer token"),
  header: msg("Custom header"),
  basic: msg("Basic auth"),
};

interface AddConnectorErrors {
  accountLabel?: string;
  url?: string;
  remote?: string;
  clientId?: string;
  headerName?: string;
  value?: string;
  accountId?: string;
  headers?: string;
}

interface Draft {
  readonly url: string;
  readonly remoteUrl: string;
  readonly displayName: string;
  readonly authMode: AuthMode;
  readonly showAdvanced: boolean;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly strategy: CredentialStrategy;
  readonly headerName: string;
  readonly value: string;
  readonly headers: ReadonlyArray<NamedValue>;
  readonly accountId: string;
  /** Another account of a connected service: tells it apart from the others. */
  readonly accountLabel: string;
  /** The one project it is for; null for every project. */
  readonly projectId: ProjectId | null;
}

function emptyDraft(
  entry: DiscoverEntry | null,
  initialUrl = "",
  anotherAccountOf?: ConnectorSummary,
  headers: ReadonlyArray<NamedValue> = [],
  name = "",
): Draft {
  return {
    url: anotherAccountOf && entry === null ? anotherAccountOf.url : initialUrl,
    // Another account starts on the address the first one uses; nothing else carries over.
    remoteUrl: anotherAccountOf
      ? anotherAccountRemote(entry, anotherAccountOf)
      : entry?.address
        ? ""
        : entry
          ? (installableRemotes(entry)[0]?.url ?? "")
          : "",
    displayName: anotherAccountOf?.displayName ?? entry?.title ?? name,
    authMode: entryNeedsToken(entry) || entry?.apiKey ? "api-key" : "automatic",
    showAdvanced: entry?.oauthClientRequired === true,
    clientId: "",
    clientSecret: "",
    strategy: entry?.apiKey?.strategy ?? "bearer",
    headerName: entry?.apiKey?.headerName ?? "",
    value: "",
    headers,
    accountId: "",
    accountLabel: "",
    projectId: null,
  };
}

function validateAddConnectorDraft(
  draft: Draft,
  entry: DiscoverEntry | null,
  accounts: ReadonlyArray<AccountSummary>,
  resolve: MessageResolver,
  anotherAccount = false,
): AddConnectorErrors {
  const errors: AddConnectorErrors = {};
  // The server refuses a second connection to an address without a name for it.
  if (anotherAccount && draft.accountLabel.trim().length === 0) {
    errors.accountLabel = resolve(msg("Enter an account name."));
  }
  if (entry === null) {
    const url = validateConnectorUrl(draft.url, resolve);
    if (url !== null) errors.url = url;
  } else if (entry.address) {
    const error = validateCuratedAddress(draft.remoteUrl, entry.address.urlTemplate, resolve);
    if (error) errors.remote = error;
  } else if (!installableRemotes(entry).some((remote) => remote.url === draft.remoteUrl)) {
    errors.remote = resolve(msg("Choose an endpoint."));
  }
  if (draft.authMode === "automatic") {
    if (
      (entry?.oauthClientRequired || draft.clientSecret.trim().length > 0) &&
      draft.clientId.trim().length === 0
    ) {
      errors.clientId = resolve(
        entry?.oauthClientRequired
          ? msg("Enter the registered client ID.")
          : msg("Enter the client ID to use a client secret."),
      );
    }
  } else {
    if (draft.strategy === "header") {
      const headerName = validateHeaderName(draft.headerName, resolve);
      if (headerName !== null) errors.headerName = headerName;
    }
    const value = draft.value.trim();
    if (draft.accountId) {
      if (!accounts.some((account) => account.accountId === draft.accountId))
        errors.accountId = resolve(msg("Choose an account."));
    } else if (value.length === 0) errors.value = resolve(msg("Enter the key."));
    else if (!draft.accountId && draft.strategy === "basic" && !value.includes(":")) {
      errors.value = resolve(msg("Use user:password."));
    }
  }
  const badHeader = draft.headers.find(
    (header) =>
      (header.name.trim() || header.value.trim()) &&
      (validateHeaderName(header.name, resolve) !== null || !header.value.trim()),
  );
  if (badHeader)
    errors.headers =
      validateHeaderName(badHeader.name, resolve) ??
      resolve(msg`Enter a value for ${{ name: badHeader.name.trim() }}.`);
  return errors;
}

function toAddInput(
  draft: Draft,
  entry: DiscoverEntry | null,
  agents?: ReadonlyArray<ProviderInstanceId>,
): ConnectorAddInput {
  const displayName = draft.displayName.trim();
  const clientId = draft.clientId.trim();
  const clientSecret = draft.clientSecret.trim();
  const description = entry?.description?.trim().slice(0, 1000);
  const headers = draft.headers.filter((header) => header.name.trim() || header.value.trim());
  return {
    target: entry
      ? entryAddTarget(entry, draft.remoteUrl.trim())
      : { type: "url", url: draft.url.trim() },
    ...(displayName ? { displayName } : {}),
    ...(description ? { description } : {}),
    ...(agents === undefined ? {} : { agents }),
    ...addOptions({ projectId: draft.projectId, accountLabel: draft.accountLabel }),
    ...(headers.length > 0
      ? {
          headers: headers.map(({ name, value, secret }) => ({
            name: name.trim(),
            value: value.trim(),
            secret,
          })),
        }
      : {}),
    ...(draft.authMode === "automatic" && clientId
      ? { oauthClient: { clientId, ...(clientSecret ? { clientSecret } : {}) } }
      : {}),
    ...(draft.authMode === "api-key"
      ? {
          credential: {
            ...(draft.accountId
              ? {
                  type: "bound" as const,
                  secretRef: VaultSecretRef.make(`account:${draft.accountId}:token`),
                }
              : { type: "entered" as const, value: draft.value.trim() }),
            strategy: draft.strategy,
            ...(draft.strategy === "header" ? { headerName: draft.headerName.trim() } : {}),
          },
        }
      : {}),
  };
}

/** Fields in visual order; the first invalid one takes focus after a failed submit. */
const FIELD_IDS: ReadonlyArray<readonly [keyof AddConnectorErrors, string]> = [
  ["accountLabel", "connector-account-label"],
  ["url", "connector-url"],
  ["remote", "connector-remote"],
  ["clientId", "connector-client-id"],
  ["headerName", "connector-header-name"],
  ["value", "connector-key"],
  ["accountId", "connector-account"],
  ["headers", "connector-headers"],
];

function FieldError({
  id,
  message,
}: {
  readonly id: string;
  readonly message: string | undefined;
}) {
  return (
    <p id={id} aria-live="polite" className="text-xs text-destructive-foreground empty:hidden">
      {message}
    </p>
  );
}

/** Wires a control to its error message for assistive technology. */
function invalidProps(fieldId: string, message: string | undefined) {
  return message ? { "aria-invalid": true as const, "aria-describedby": `${fieldId}-error` } : {};
}

interface AddConnectorDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  /** Prefills a registry target; null adds by URL. */
  readonly entry: DiscoverEntry | null;
  readonly callbackOrigin: string | null;
  /** A web address already given, from Add your own. */
  readonly initialUrl?: string;
  /** The name and headers another agent uses it with; key values are typed again. */
  readonly initialName?: string;
  readonly initialHeaders?: ReadonlyArray<NamedValue>;
  /** It uses an API key there. */
  readonly startWithKey?: boolean;
  /** Shows Back instead of Cancel, returning to Add your own. */
  readonly onBack?: () => void;
  /** The agents chosen when it was added from Discover; absent gives it to every agent. */
  readonly agents?: ReadonlyArray<ProviderInstanceId> | undefined;
  /**
   * Adds another account of this connected service, on the same address. Nothing of its sign-in,
   * key or client carries over.
   */
  readonly anotherAccountOf?: ConnectorSummary | undefined;
  /** The connection it added, once the form closes; for going to its page. */
  readonly onAdded?: ((connector: ConnectorSummary) => void) | undefined;
}

/** After a few seconds of adding, the person hears that the server is still waking up. */
const STILL_CONNECTING_AFTER_MS = 4_000;

function useStillConnecting(submitting: boolean): boolean {
  const [slow, setSlow] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer, held while an add waits, that shows the note
  useEffect(() => {
    if (!submitting) return;
    const timer = window.setTimeout(() => setSlow(true), STILL_CONNECTING_AFTER_MS);
    return () => {
      window.clearTimeout(timer);
      setSlow(false);
    };
  }, [submitting]);
  return submitting && slow;
}

/** A registry entry that only runs locally gets the local form; another account is always hosted. */
export function AddConnectorDialog(props: AddConnectorDialogProps) {
  return props.entry?.localPackage === undefined || props.anotherAccountOf !== undefined ? (
    <RemoteConnectorDialog {...props} />
  ) : (
    <AddLocalConnectorDialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      environmentId={props.environmentId}
      entry={props.entry}
      agents={props.agents}
      onAdded={props.onAdded}
    />
  );
}

function RemoteConnectorDialog({
  open,
  onOpenChange,
  environmentId,
  entry,
  callbackOrigin,
  initialUrl,
  initialName,
  initialHeaders,
  startWithKey = false,
  onBack,
  agents,
  anotherAccountOf,
  onAdded,
}: AddConnectorDialogProps) {
  const gt = useGT();
  const messages = useMessages();
  const anotherAccount = anotherAccountOf !== undefined;
  const projects = useAddProjects(environmentId);
  const github = entryNeedsToken(entry) === true;
  const [githubToken, setGithubToken] = useState(false);
  const add = useAtomCommand(addConnector, { reportFailure: false });
  const startSignIn = useAtomCommand(startConnectorSignIn, { reportFailure: true });
  const [draft, setDraft] = useState(() => ({
    ...emptyDraft(entry, initialUrl, anotherAccountOf, initialHeaders, initialName),
    ...(startWithKey ? { authMode: "api-key" as const } : {}),
  }));
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  /** A typed address the server moved from, on its own origin: offered, never applied by itself. */
  const [movedTo, setMovedTo] = useState<string | null>(null);
  const slow = useStillConnecting(submitting);
  const [needsSignIn, setNeedsSignIn] = useState<ConnectorSummary | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [signInError, setSignInError] = useState<string | null>(null);
  const [blockedSignInUrl, setBlockedSignInUrl] = useState<string | null>(null);
  const accountsQuery = useEnvironmentQuery(accountsState.snapshot({ environmentId, input: {} }));
  const externalIdentitiesQuery = useAccountsExternalIdentities(environmentId, open && github);
  // Another account never offers the key the first one already uses.
  const usedAccountId =
    anotherAccountOf?.auth.type === "credential" ? anotherAccountOf.auth.accountId : undefined;
  const matchingAccounts = accountsQuery.isSuccess
    ? (accountsQuery.data?.accounts.filter(
        (account) =>
          account.accountId !== usedAccountId &&
          connectorKeyFits(account, {
            connectorId: "",
            url: entry ? draft.remoteUrl : draft.url.trim(),
            strategy: draft.strategy,
            headerName: draft.headerName.trim() || undefined,
          }),
      ) ?? [])
    : [];
  const managedElsewhereRows =
    externalIdentitiesQuery.data?.identities ?? accountsQuery.data?.managedElsewhere;
  const githubLogins: ReadonlyArray<SourceControlLogin> =
    managedElsewhereRows?.flatMap((row) =>
      row.kind === "github" && (row.detail ?? "github.com").toLowerCase() === "github.com"
        ? [{ login: row.name, via: row.via }]
        : [],
    ) ?? [];
  const errors = validateAddConnectorDraft(
    draft,
    entry,
    matchingAccounts,
    messages,
    anotherAccount,
  );
  const shownErrors = attempted ? errors : {};
  const remotes = entry ? installableRemotes(entry) : [];

  const patch = (next: Partial<Draft>) => setDraft((current) => ({ ...current, ...next }));
  const accountHint =
    draft.projectId === null
      ? gt`Check which account you sign in to. Both accounts can be available in the same project.`
      : gt`Check which account you sign in to. This project will use the new account instead of the others.`;
  const accountNameField = anotherAccount ? (
    <AccountNameField
      id="connector-account-label"
      value={draft.accountLabel}
      error={shownErrors.accountLabel}
      onChange={(accountLabel) => patch({ accountLabel })}
    />
  ) : null;
  const availableInField = (
    <AvailableInField
      id="connector-project"
      projects={projects}
      value={draft.projectId}
      disabled={submitting}
      onChange={(projectId) => patch({ projectId })}
    />
  );
  const close = () => onOpenChange(false);
  /** Closes the form; once a connection was added, its page is next. */
  const finish = (connector: ConnectorSummary) => {
    close();
    onAdded?.(connector);
  };
  /** The success line names the account when there are several. */
  const connectedTitle = (connector: ConnectorSummary) =>
    connector.accountLabel
      ? gt`${{ name: connector.displayName }} connected as ${{ account: connector.accountLabel }}`
      : gt`${{ name: connector.displayName }} connected`;

  const connectWithSourceControl = async (account: string) => {
    if (submitting) return;
    if (errors.accountLabel !== undefined) {
      setAttempted(true);
      document.getElementById("connector-account-label")?.focus();
      return;
    }
    setSubmitting(true);
    setServerError(null);
    const result = await add({
      environmentId,
      input: {
        ...toAddInput({ ...draft, authMode: "automatic", clientId: "" }, entry, agents),
        credential: { type: "source-control", account },
      },
    });
    setSubmitting(false);
    if (result._tag === "Failure") {
      setServerError(commandFailureMessage(result, messages));
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`${{ name: result.value.connector.displayName }} connected as ${{ account }}`,
    });
    finish(result.value.connector);
  };

  const submit = async () => {
    if (submitting) return;
    const invalid = FIELD_IDS.find(([field]) => errors[field] !== undefined);
    if (invalid) {
      setAttempted(true);
      document.getElementById(invalid[1])?.focus();
      return;
    }
    const input = toAddInput(draft, entry, agents);
    const sentSecret =
      draft.value.length > 0 ||
      draft.clientSecret.length > 0 ||
      draft.headers.some((header) => header.secret);
    // Secrets leave the form as soon as they are sent, whatever the outcome.
    patch({
      value: "",
      clientSecret: "",
      headers: draft.headers.map((header) => (header.secret ? { ...header, value: "" } : header)),
    });
    setAttempted(false);
    setSubmitting(true);
    setServerError(null);
    setMovedTo(null);
    const result = await add({ environmentId, input });
    setSubmitting(false);
    if (result._tag === "Failure") {
      const message = commandFailureMessage(result, messages);
      if (message === null) return;
      setMovedTo(entry ? null : commandFailureMove(result));
      // Only where sending the key again could help.
      setServerError(
        sentSecret && commandFailureRetryable(result)
          ? gt`${{ message }} Enter the key again to retry.`
          : message,
      );
      return;
    }
    if (result.value.nextStep === "sign-in-required") {
      setNeedsSignIn(result.value.connector);
      return;
    }
    toastManager.add({ type: "success", title: connectedTitle(result.value.connector) });
    finish(result.value.connector);
  };

  const signIn = async (connector: ConnectorSummary) => {
    if (callbackOrigin === null || signingIn) return;
    setSigningIn(true);
    setSignInError(null);
    setBlockedSignInUrl(null);
    const opening = await openAuthorizationPage(async () => {
      const result = await startSignIn({
        environmentId,
        input: { connectorId: connector.connectorId, callbackOrigin },
      });
      setSignInError(commandFailureMessage(result, messages));
      return result._tag === "Success" ? result.value.authorizationUrl : null;
    }).finally(() => setSigningIn(false));
    if (opening.outcome === "opened") finish(connector);
    else if (opening.outcome === "blocked") setBlockedSignInUrl(opening.url);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          if (needsSignIn) finish(needsSignIn);
          else close();
        } else onOpenChange(true);
      }}
    >
      <DialogPopup className="max-w-md">
        {needsSignIn ? (
          <>
            <DialogHeader>
              <DialogTitle>
                <T>
                  Sign in to <Var>{needsSignIn.displayName}</Var>
                </T>
              </DialogTitle>
              <DialogDescription>
                <T>Added. Sign in to finish connecting. Agents receive it after you sign in.</T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="grid gap-2">
                <ActionError message={signInError} />
                <SignInBlockedNotice url={blockedSignInUrl} />
              </div>
            </DialogPanel>
            <DialogFooter variant="bare">
              <Button variant="outline" onClick={() => finish(needsSignIn)}>
                <T>Later</T>
              </Button>
              <Button
                disabled={callbackOrigin === null || signingIn}
                onClick={() => void signIn(needsSignIn)}
              >
                <T>Sign in</T>
              </Button>
            </DialogFooter>
          </>
        ) : github && !githubToken ? (
          <>
            <DialogHeader>
              <DialogTitle>{anotherAccount ? gt`Add another account` : gt`Add GitHub`}</DialogTitle>
              <DialogDescription>
                {anotherAccount
                  ? accountHint
                  : gt`Connect GitHub to work with your repositories, issues and pull requests.`}
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="grid gap-3">
                {accountNameField}
                {availableInField}
                <GitHubConnect
                  environmentId={environmentId}
                  logins={githubLogins}
                  checkingLogins={
                    githubLogins.length === 0 &&
                    (externalIdentitiesQuery.isPending ||
                      (externalIdentitiesQuery.data === null && accountsQuery.isPending))
                  }
                  busy={submitting}
                  onConnect={(account) => void connectWithSourceControl(account)}
                  onUseToken={() => {
                    setServerError(null);
                    setGithubToken(true);
                  }}
                />
                <ActionError message={serverError} />
              </div>
            </DialogPanel>
            <DialogFooter variant="bare">
              <Button variant="outline" onClick={close}>
                <T>Cancel</T>
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {anotherAccount
                  ? gt`Add another account`
                  : entry
                    ? gt`Add ${{ name: entry.title ?? entry.name }}`
                    : gt`Add from a web address`}
              </DialogTitle>
              <DialogDescription>
                {anotherAccount
                  ? accountHint
                  : github
                    ? gt`Connect GitHub to work with your repositories, issues and pull requests.`
                    : gt`A remote MCP server. Scient keeps its sign-in; agents never receive it.`}
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <form
                className="grid grid-cols-1 gap-4 [overflow-wrap:anywhere]"
                noValidate
                onSubmit={(event) => {
                  event.preventDefault();
                  void submit();
                }}
              >
                {accountNameField}
                {anotherAccount ? null : entry?.address ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="connector-remote">{entry.address.fieldLabel}</Label>
                    <Input
                      id="connector-remote"
                      value={draft.remoteUrl}
                      placeholder={entry.address.placeholder}
                      {...invalidProps("connector-remote", shownErrors.remote)}
                      onChange={(event) => patch({ remoteUrl: event.target.value })}
                    />
                    <FieldError id="connector-remote-error" message={shownErrors.remote} />
                  </div>
                ) : github ? null : entry ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="connector-remote">
                      <T>Endpoint</T>
                    </Label>
                    <NativeSelect
                      id="connector-remote"
                      value={draft.remoteUrl}
                      {...invalidProps("connector-remote", shownErrors.remote)}
                      onChange={(event) => patch({ remoteUrl: event.target.value })}
                    >
                      {remotes.map((remote) => (
                        <option key={remote.url} value={remote.url}>
                          {remote.url}
                        </option>
                      ))}
                    </NativeSelect>
                    <FieldError id="connector-remote-error" message={shownErrors.remote} />
                  </div>
                ) : (
                  <div className="grid gap-1.5">
                    <Label htmlFor="connector-url">
                      <T>Server URL</T>
                    </Label>
                    <Input
                      id="connector-url"
                      placeholder="https://mcp.example.com/mcp"
                      value={draft.url}
                      autoFocus
                      {...invalidProps("connector-url", shownErrors.url)}
                      onChange={(event) => patch({ url: event.target.value })}
                    />
                    <FieldError id="connector-url-error" message={shownErrors.url} />
                  </div>
                )}
                {!github && !anotherAccount ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="connector-name">
                      <T>Name (optional)</T>
                    </Label>
                    <Input
                      id="connector-name"
                      placeholder={gt`Defaults to the server's name`}
                      value={draft.displayName}
                      onChange={(event) => patch({ displayName: event.target.value })}
                    />
                  </div>
                ) : null}
                {availableInField}
                {github ? (
                  <p className="text-sm text-muted-foreground">
                    <T>
                      Use a{" "}
                      <a
                        className="underline"
                        href="https://github.com/settings/personal-access-tokens/new"
                        target="_blank"
                        rel="noreferrer"
                      >
                        GitHub personal access token
                      </a>{" "}
                      with access to the repositories you need.
                    </T>
                  </p>
                ) : null}
                {!github && !entry?.apiKey ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="connector-auth">
                      <T>Authentication</T>
                    </Label>
                    <NativeSelect
                      id="connector-auth"
                      disabled={github}
                      value={draft.authMode}
                      onChange={(event) =>
                        // A key typed for one mode never rides along with another.
                        patch({
                          authMode: event.target.value as AuthMode,
                          value: "",
                          clientSecret: "",
                        })
                      }
                    >
                      <option value="automatic">{gt`Sign in if the server asks`}</option>
                      <option value="api-key">{gt`API key`}</option>
                    </NativeSelect>
                  </div>
                ) : null}
                {draft.authMode === "automatic" ? (
                  <div className="grid gap-3">
                    {!entry?.oauthClientRequired ? (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost-muted"
                        className="-ms-2 justify-self-start"
                        aria-expanded={draft.showAdvanced}
                        onClick={() =>
                          patch(
                            draft.showAdvanced
                              ? {
                                  showAdvanced: false,
                                  clientId: "",
                                  clientSecret: "",
                                }
                              : { showAdvanced: true },
                          )
                        }
                      >
                        <T>Advanced</T>
                      </Button>
                    ) : null}
                    {draft.showAdvanced ? (
                      <>
                        <p className="text-xs text-muted-foreground">
                          {entry?.oauthClientRequired
                            ? gt`Use an OAuth client you registered with the service.`
                            : gt`Use an OAuth client you registered with the service. Leave empty to register automatically.`}
                        </p>
                        <div className="grid gap-1.5">
                          <Label htmlFor="connector-client-id">
                            <T>Client ID</T>
                          </Label>
                          <Input
                            id="connector-client-id"
                            value={draft.clientId}
                            {...invalidProps("connector-client-id", shownErrors.clientId)}
                            onChange={(event) => patch({ clientId: event.target.value })}
                          />
                          <FieldError
                            id="connector-client-id-error"
                            message={shownErrors.clientId}
                          />
                        </div>
                        <div className="grid gap-1.5">
                          <Label htmlFor="connector-client-secret">
                            <T>Client secret (optional)</T>
                          </Label>
                          <SecretInput
                            id="connector-client-secret"
                            value={draft.clientSecret}
                            onChange={(event) => patch({ clientSecret: event.target.value })}
                          />
                        </div>
                      </>
                    ) : null}
                  </div>
                ) : draft.authMode === "api-key" ? (
                  <div className="grid gap-3">
                    {!github && !entry?.apiKey ? (
                      <div className="grid gap-1.5">
                        <Label htmlFor="connector-strategy">
                          <T>Send as</T>
                        </Label>
                        <NativeSelect
                          id="connector-strategy"
                          disabled={github}
                          value={draft.strategy}
                          onChange={(event) =>
                            patch({ strategy: event.target.value as CredentialStrategy })
                          }
                        >
                          {(Object.keys(STRATEGY_LABELS) as CredentialStrategy[]).map(
                            (strategy) => (
                              <option key={strategy} value={strategy}>
                                {messages(STRATEGY_LABELS[strategy])}
                              </option>
                            ),
                          )}
                        </NativeSelect>
                      </div>
                    ) : null}
                    {draft.strategy === "header" && !entry?.apiKey ? (
                      <div className="grid gap-1.5">
                        <Label htmlFor="connector-header-name">
                          <T>Header name</T>
                        </Label>
                        <Input
                          id="connector-header-name"
                          // oxlint-disable-next-line t3code/no-untranslated-copy -- an HTTP header name
                          placeholder="X-API-Key"
                          value={draft.headerName}
                          {...invalidProps("connector-header-name", shownErrors.headerName)}
                          onChange={(event) => patch({ headerName: event.target.value })}
                        />
                        <FieldError
                          id="connector-header-name-error"
                          message={shownErrors.headerName}
                        />
                      </div>
                    ) : null}
                    {matchingAccounts.length > 0 || draft.accountId ? (
                      <div className="grid gap-1.5">
                        <Label htmlFor="connector-account">
                          <T>Key</T>
                        </Label>
                        <ApiKeyAccountPicker
                          id="connector-account"
                          value={draft.accountId}
                          emptyLabel={gt`Enter a key`}
                          options={keyOptions(
                            { accounts: matchingAccounts, sameKeys: accountsQuery.data?.sameKeys },
                            { kind: "connector", id: "" },
                            () => true,
                            undefined,
                            draft.accountId,
                          )}
                          {...invalidProps("connector-account", shownErrors.accountId)}
                          onChange={(event) => patch({ accountId: event.target.value, value: "" })}
                        />
                        <FieldError id="connector-account-error" message={shownErrors.accountId} />
                      </div>
                    ) : null}
                    {!draft.accountId ? (
                      <div className="grid gap-1.5">
                        <Label htmlFor="connector-key">
                          {entry?.apiKey?.fieldLabel ??
                            (github
                              ? gt`Use a token`
                              : draft.strategy === "basic"
                                ? gt`User and password`
                                : gt({ context: "an API key" })`Key`)}
                        </Label>
                        {entry?.apiKey ? (
                          <a
                            className="text-xs text-muted-foreground underline"
                            href={entry.apiKey.helpUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            <T>Get a key</T>
                          </a>
                        ) : null}
                        <SecretInput
                          id="connector-key"
                          placeholder={
                            github
                              ? gt`Paste your GitHub token`
                              : draft.strategy === "basic"
                                ? "user:password"
                                : undefined
                          }
                          value={draft.value}
                          {...invalidProps("connector-key", shownErrors.value)}
                          onChange={(event) => patch({ value: event.target.value })}
                        />
                        <FieldError id="connector-key-error" message={shownErrors.value} />
                        <p className="text-xs text-muted-foreground">
                          <T>Sent once and stored on the server. It is never shown again.</T>
                        </p>
                      </div>
                    ) : null}
                  </div>
                ) : null}
                {entry === null && !anotherAccount ? (
                  <div id="connector-headers" tabIndex={-1} className="grid gap-1.5">
                    <NamedValueRows
                      kind="header"
                      values={draft.headers}
                      onChange={(headers) => patch({ headers })}
                    />
                    <FieldError id="connector-headers-error" message={shownErrors.headers} />
                  </div>
                ) : null}
                {serverError ? (
                  <p role="alert" className="text-sm break-words text-destructive-foreground">
                    {serverError}
                  </p>
                ) : null}
                {movedTo !== null ? (
                  <div>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        const typed = draft.url.trim();
                        // The person's own query stays; the server's answer never carries one.
                        const query = URL.canParse(typed) ? new URL(typed).search : "";
                        patch({ url: `${movedTo}${query}` });
                        setMovedTo(null);
                        setServerError(null);
                      }}
                    >
                      <T>Use this address</T>
                    </Button>
                  </div>
                ) : null}
                {slow ? (
                  <p role="status" className="text-xs text-muted-foreground">
                    <T>Still connecting. A hosted server can take up to 30 seconds to wake up.</T>
                  </p>
                ) : null}
                <button type="submit" hidden />
              </form>
            </DialogPanel>
            <DialogFooter variant="bare">
              <Button
                variant="outline"
                // Back unmounts this form, so it waits for a pending Add to answer here.
                disabled={onBack !== undefined && submitting}
                onClick={onBack ?? close}
              >
                {onBack ? gt`Back` : gt`Cancel`}
              </Button>
              <Button disabled={submitting} onClick={() => void submit()}>
                {submitting
                  ? gt`Adding…`
                  : anotherAccount
                    ? gt`Add account`
                    : gt({ context: "verb, adds an extension" })`Add`}
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}
