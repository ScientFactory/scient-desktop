import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { toServerClock } from "@t3tools/client-runtime/clock";
import {
  connectorActions,
  connectorStatusText,
  TEST_OUTCOME_LABELS,
} from "@t3tools/client-runtime/scient-extensions";
import {
  type AtomCommand,
  type AtomCommandResult,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type ConnectorSummary,
  type ConnectorTestResult,
  type ConnectorUpdateInput,
  ExtensionsError,
  type ExtensionsInventory,
  type RemovedConnectorSummary,
} from "@t3tools/contracts/scient/extensions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Schema from "effect/Schema";
import { useGT, useMessages } from "gt-react-native";
import { useContext, useRef, useState } from "react";

import { AppText as Text } from "../../../components/ui/AppText";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListInputRow } from "../../../components/ui/ListInputRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { useDeadlinePassed } from "../../../lib/clock";
import { tryOpenExternalUrl } from "../../../lib/openExternalUrl";
import { usePreparedConnection } from "../../../state/session";
import { useAtomCommand } from "../../../state/use-atom-command";
import { SettingsSection } from "../components/SettingsSection";
import { ConnectorAccess } from "./ConnectorAccess";
import { needsComputerSignIn, phoneCallbackOrigin } from "./connectorOptions";
import { changeConnectors, extensions, quiet } from "./extensionsState";

const isExtensionsError = Schema.is(ExtensionsError);

/** Sends changes built from `data`, the list on screen. */
function useChange(data: ExtensionsInventory) {
  const registry = useContext(RegistryContext);
  return <W extends { readonly environmentId: EnvironmentId }, E>(
    command: AtomCommand<W, ExtensionsInventory, E>,
    target: W,
  ) => changeConnectors(registry, command, target, data);
}

function useAction(disabled: boolean) {
  const gt = useGT();
  const running = useRef(false);
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<{ readonly at: string; readonly message: string }>();
  /**
   * `name` is the action, and by default the section that shows its failure. An action that
   * sends nothing was refused: the list moved on from the one this render built it from.
   */
  const run = async <A,>(
    name: string,
    action: () => Promise<AtomCommandResult<A, unknown>> | undefined,
    at = name,
  ) => {
    if (disabled || running.current) return;
    const sent = action();
    if (sent === undefined) return;
    running.current = true;
    setPending(name);
    setError(undefined);
    const result = await sent.finally(() => {
      running.current = false;
      setPending(null);
    });
    if (result._tag === "Success") return result.value;
    const cause = squashAtomCommandFailure(result);
    setError({
      at,
      message: isExtensionsError(cause)
        ? cause.message
        : gt`Couldn't finish. Check the connection and update Scient on the computer.`,
    });
  };
  return { run, pending, error, setError, locked: disabled || pending !== null };
}

export function RemovedConnector({
  environmentId,
  item,
  data,
  disabled,
}: {
  readonly environmentId: EnvironmentId;
  readonly item: RemovedConnectorSummary;
  readonly data: ExtensionsInventory;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const change = useChange(data);
  const allowed = useAtomValue(extensions.undo.permissionAtom(environmentId));
  const { run, pending, error, locked } = useAction(disabled || !allowed);
  return (
    <>
      <ListActionRow
        label={gt`Undo removal of ${{ name: item.displayName }}`}
        description={item.serverName}
        loading={pending !== null}
        disabled={locked}
        onPress={() =>
          void run("undo", () =>
            change(extensions.undo, { environmentId, input: { connectorId: item.connectorId } }),
          )
        }
      />
      {error && (
        <Text accessibilityRole="alert" className="px-4 pb-3 text-danger-foreground">
          {error.message}
        </Text>
      )}
    </>
  );
}

export function ConnectorDetail({
  environmentId,
  connector,
  data,
  canWrite,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly connector: ConnectorSummary;
  readonly data: ExtensionsInventory;
  readonly canWrite: boolean;
  /** No change can be built from `data`: this connection can't, or the list is being re-read. */
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const { connectorId, auth, authRevision, local } = connector;
  const target = { environmentId, input: { connectorId } };
  const prepared = usePreparedConnection(environmentId);
  const origin =
    prepared._tag === "Some"
      ? phoneCallbackOrigin(prepared.value.target._tag, prepared.value.httpBaseUrl)
      : null;
  const change = useChange(data);
  const test = useAtomCommand(extensions.test, quiet);
  const signIn = useAtomCommand(extensions.signIn, quiet);
  const canTest = useAtomValue(extensions.test.permissionAtom(environmentId));
  const canRemove = useAtomValue(extensions.remove.permissionAtom(environmentId));
  const canSignIn = useAtomValue(extensions.signIn.permissionAtom(environmentId));
  const { run, pending, locked, error, setError } = useAction(readOnly);
  const [tested, setTested] = useState<{ revision: number; result: ConnectorTestResult }>();
  // Every finished sign-in moves `authRevision`; other changes to the connector leave it.
  const [opening, setOpening] = useState<{ readonly revision: number; readonly until: number }>();
  const signInExpired = useDeadlinePassed(opening?.until ?? null);
  const [key, setKey] = useState("");
  const [savedRevision, setSavedRevision] = useState<number>();
  const result = tested?.revision === authRevision ? tested.result : undefined;
  const movedTo = result?.movedTo;
  const allowed = connectorActions(connector);
  const problem = (section: string) => (error?.at === section ? error.message : undefined);
  const send = (patch: Omit<ConnectorUpdateInput, "connectorId">) =>
    change(extensions.update, { environmentId, input: { connectorId, ...patch } });
  const updateSettings = (patch: Omit<ConnectorUpdateInput, "connectorId">, section: string) =>
    run(
      "update",
      () =>
        send(
          patch.agents !== undefined || patch.availability !== undefined
            ? { ...patch, ifUpdatedAt: connector.updatedAt }
            : patch,
        ),
      section,
    );
  const saveKey = async (value: string) => {
    const credentialValue = value.trim();
    if (!credentialValue) return;
    const response = await run("key", () => {
      const sent = send({ credentialValue });
      // Cleared once it is on its way: a refused key stays in the field.
      if (sent) {
        setKey("");
        setSavedRevision(undefined);
      }
      return sent;
    });
    const saved = response?.connectors.find((item) => item.connectorId === connectorId);
    if (!saved) return;
    // Older servers can ignore unknown update fields. Only a new generation confirms a change.
    if (saved.authRevision > authRevision) setSavedRevision(saved.authRevision);
    else setError({ at: "key", message: gt`Update Scient on the computer to change this key.` });
  };
  const check = async () => {
    setTested(undefined);
    const answer = await run("test", () => test(target), "connection");
    if (answer?.connectorId === connectorId) setTested({ revision: authRevision, result: answer });
  };
  const saveAddress = async (url: string) => {
    const saved = await run("move", () => send({ url }), "connection");
    if (saved) setTested(undefined);
  };
  const open = async (callbackOrigin: string) => {
    setOpening(undefined);
    const answer = await run(
      "sign-in",
      () => signIn({ environmentId, input: { connectorId, callbackOrigin } }),
      "connection",
    );
    if (!answer) return;
    if (
      /^https:\/\//i.test(answer.authorizationUrl) &&
      (await tryOpenExternalUrl(answer.authorizationUrl, "provider-auth"))
    )
      setOpening({
        revision: authRevision,
        // The computer's deadline, on this phone's clock.
        until: Date.parse(answer.expiresAt) - toServerClock(environmentId, 0),
      });
    else
      setError({
        at: "connection",
        message: gt`Couldn't open sign-in. Sign in on the computer.`,
      });
  };
  const waitingForSignIn = opening?.revision === authRevision && !signInExpired;
  const cannotStart = local?.problem ?? local?.missingProgram;
  return (
    <>
      <SettingsSection separated title={gt`Connection`} problem={problem("connection")}>
        <ListRowLayout
          label={connector.accountLabel ?? connector.serverName}
          description={
            connectorStatusText(connector, m) ??
            (connector.lastError ? gt`Needs attention` : gt`Connected`)
          }
        />
        <ListToggleRow
          label={gt`Use with agents`}
          value={connector.enabled}
          disabled={locked}
          onValueChange={(enabled) => void updateSettings({ enabled }, "connection")}
        />
        {canWrite && canTest && allowed.canTest && (
          <ListActionRow
            label={gt`Test`}
            disabled={locked}
            loading={pending === "test"}
            onPress={() => void check()}
          />
        )}
        {result && (
          <ListRowLayout
            label={m(TEST_OUTCOME_LABELS[result.outcome])}
            {...(result.message ? { description: result.message } : {})}
          />
        )}
        {movedTo && canWrite && (
          <ListActionRow
            label={gt`Save new address`}
            description={movedTo}
            disabled={locked}
            loading={pending === "move"}
            onPress={() => void saveAddress(movedTo)}
          />
        )}
        {auth.type === "oauth" && canSignIn && canWrite && origin && (
          <ListActionRow
            label={allowed.signIn ? gt`Sign in` : gt`Reconnect`}
            disabled={locked}
            loading={pending === "sign-in"}
            onPress={() => void open(origin)}
            {...(waitingForSignIn
              ? { description: gt`Finish sign-in in your browser.` }
              : auth.usesOwnClient
                ? {
                    description: gt`This uses your own sign-in app. If the service refuses, sign in on the computer.`,
                  }
                : {})}
          />
        )}
        {needsComputerSignIn(connector, origin) && (
          <ListRowLayout label={gt`Sign in on the computer.`} />
        )}
        {!!local?.missing.length && (
          <ListRowLayout
            label={gt`Finish setup on the computer.`}
            description={local.missing.join(", ")}
          />
        )}
        {cannotStart && <ListRowLayout label={cannotStart} tone="danger" />}
        {connector.lastError && (
          <ListRowLayout label={gt`Last error`} description={connector.lastError} />
        )}
      </SettingsSection>
      {auth.type === "credential" && canWrite && (
        <SettingsSection separated title={gt`Key`} problem={problem("key")}>
          <ListInputRow
            accessibilityLabel={gt`New key`}
            placeholder={auth.strategy === "basic" ? gt`Username:password` : gt`New key`}
            secret
            value={key}
            onChangeText={setKey}
            disabled={locked}
            onSubmit={(value) => void saveKey(value)}
          />
          <ListActionRow
            label={gt`Save key`}
            disabled={locked || !key.trim()}
            loading={pending === "key"}
            onPress={() => void saveKey(key)}
          />
          {savedRevision === authRevision && !key && <ListRowLayout label={gt`Key saved`} />}
        </SettingsSection>
      )}
      <ConnectorAccess
        environmentId={environmentId}
        connector={connector}
        data={data}
        locked={locked}
        problem={problem}
        update={updateSettings}
      />
      {canRemove && canWrite && data.removed !== undefined && (
        <SettingsSection footer={gt`You can undo removal for 30 days.`} problem={problem("remove")}>
          <ListActionRow
            tone="danger"
            label={gt`Remove`}
            loading={pending === "remove"}
            disabled={locked}
            onPress={() => void run("remove", () => change(extensions.remove, target))}
          />
        </SettingsSection>
      )}
    </>
  );
}
