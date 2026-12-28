import { useAtomValue } from "@effect/atom-react";
import {
  ACCESS_SETTINGS,
  type AccessSettingId,
  accessSettingPresence,
  accessSettingTarget,
  type AccessSettingsEnvironment,
  createAccessSettingsAtom,
  createAccessSettingWriter,
  isAccessSettingSaving,
  tunnelOffQuestion,
  tunnelProblems,
} from "@t3tools/client-runtime/access-settings";
import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import {
  createCloudLinkCommands,
  createCloudLinkStateAtom,
  requireRelayClient,
} from "@t3tools/client-runtime/cloud-link";
import { environmentWriteFailure } from "@t3tools/client-runtime/environment-matrix";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
// SCIENT-FORK:START
import {
  shutdownNotices,
  describeShutdown,
  createScientConnectHost,
  createScientConnectReconcile,
} from "@t3tools/client-runtime/scient-connect-host";
// SCIENT-FORK:END
import { scopedSwitch } from "@t3tools/client-runtime/scoped-switch";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import { msg } from "gt-i18n";
import { type ReactNode, useEffect } from "react";

import { RELAY_URL } from "../../cloud/config.ts";
import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { openUrl } from "../../platform/native.ts";
import { managedRelayQueries, relayEnvironmentDiscovery } from "../../state/cloud.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession, serverEnvironment } from "../../state/server.ts";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, showAlert } from "../../ui/uikit.ts";
import { accessEnvironmentsAtom } from "./accessClients.ts";
import { useIsFocused } from "../../lib/screenState.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { ScopedToggleRow } from "./controls.tsx";
import { MatrixListRow } from "./EnvironmentMatrix.tsx";
import { openAccount } from "./T3ConnectProfilePage.tsx";

const linkStateAtom = createCloudLinkStateAtom(connectionAtomRuntime);
// SCIENT-FORK: a computer that manages itself keeps its own switch, which phones show and turn off.
const scientConnectHost = createScientConnectHost(connectionAtomRuntime);

const settingsAtom = createAccessSettingsAtom({
  accessEnvironmentsAtom,
  presentationsAtom: environmentPresentations.presentationsAtom,
  preparedConnectionValueAtom: environmentSession.preparedConnectionValueAtom,
  linkStateAtom,
  relayDiscoveryAtom: relayEnvironmentDiscovery.stateValueAtom,
  cloudConfigured: () => true,
  // SCIENT-FORK:START
  admissionAtom: scientConnectHost.admissionAtom,
  switchedOnAtom: scientConnectHost.switchedOnAtom,
  hostTurnsOn: true,
  canTurnOffAtom: scientConnectHost.turnOff.permissionAtom,
  // SCIENT-FORK:END
});

const {
  save: saveSwitch,
  refreshLink,
  refreshLinks,
} = createAccessSettingWriter({
  registry: appAtomRegistry,
  settingsAtom,
  linkStateAtom,
  commands: createCloudLinkCommands(
    connectionAtomRuntime,
    "nitro",
    Effect.sync(() => ({ relayUrl: RELAY_URL, m: mNow, prepareTunnel: requireRelayClient(mNow) })),
  ),
  reconcile: createScientConnectReconcile(appAtomRegistry, scientConnectHost), // SCIENT-FORK
  updateSettings: serverEnvironment.updateSettings,
  refreshRelayEnvironments: relayEnvironmentDiscovery.refresh,
  onTunnelsChanged: () => {
    const session = appAtomRegistry.get(managedRelaySessionAtom);
    if (session) managedRelayQueries.refreshEnvironments(appAtomRegistry, session.accountId);
  },
});

const ICONS: Record<AccessSettingId, string> = {
  approval: "checkmark.shield",
  tunnel: "globe",
  preview: "desktopcomputer",
  activity: "bell.badge",
  webhooks: "tray.and.arrow.down",
};

/** The switches of Sharing & access, each written to every environment in view that can take it. */
export function AccessSettingsSection(props: {
  readonly environments: ReadonlyArray<AccessEnvironment>;
  /** Rows below the switches. */
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const theme = useTheme();
  const all = useAtomValue(settingsAtom);
  const notices = useAtomValue(shutdownNotices);
  const focused = useIsFocused();
  // Other clients can change a link while this page is covered.
  useEffect(() => {
    if (focused) {
      refreshLinks();
      for (const notice of appAtomRegistry.get(shutdownNotices)) void notice.check();
    }
  }, [focused]);
  const signedIn = useAtomValue(managedRelaySessionAtom) !== null;
  const settings = all.filter(({ environment }) =>
    props.environments.some(({ environmentId }) => environmentId === environment.environmentId),
  );
  return (
    <GroupedSection separated title={m(msg("Settings"))}>
      {notices.map((notice) => {
        const { title, detail, canCheck } = describeShutdown(notice, m);
        return (
          <MatrixListRow
            key={notice.environmentId}
            title={title}
            note={detail ? { tone: "muted", text: detail } : null}
            {...(canCheck
              ? { action: m(msg("Check again")), onPress: () => void notice.check() }
              : {})}
          />
        );
      })}
      {ACCESS_SETTINGS.map(({ id, label, description }) => {
        const account = id === "tunnel" || id === "activity" || id === "webhooks";
        const presence = accessSettingPresence(id, settings);
        if (presence === "hidden") return null;
        if (
          account &&
          !signedIn &&
          !(id === "tunnel" && settings.some((e) => e.switchedOn === true))
        ) {
          return id === "tunnel" ? (
            <MatrixListRow
              key={id}
              leading={<Icon name={ICONS[id]} size={22} color={theme.icon} />}
              title={m(label)}
              value={m(msg("Sign in"))}
              chevron
              onPress={openAccount}
            />
          ) : null;
        }
        return (
          <AccessSwitch
            key={id}
            id={id}
            label={
              id === "tunnel" && settings.some((e) => typeof e.switchedOn === "boolean")
                ? "Scient Connect"
                : m(label)
            }
            description={presence === "checking" ? m(msg("Checking…")) : m(description)}
            settings={settings}
          />
        );
      })}
      {tunnelProblems(settings, m).map((problem) => (
        <MatrixListRow
          key={problem.environmentId}
          leading={<Icon name="exclamationmark.triangle" size={22} color={theme.icon} />}
          oneLine
          title={m(msg("Tunnel not working"))}
          note={{ tone: "muted", text: problem.label }}
          chevron
          onPress={() => void explainProblem(problem)}
        />
      ))}
      {settings.map(({ environment: { environmentId, label }, linkFailure }) =>
        linkFailure === null ? null : (
          <MatrixListRow
            key={environmentId}
            leading={<Icon name="exclamationmark.triangle" size={22} color={theme.icon} />}
            oneLine
            title={m(msg("Couldn't check T3 Connect"))}
            note={{
              tone: "muted",
              text: linkFailure.retrying ? m(msg("Checking…")) : label,
            }}
            disabled={linkFailure.retrying}
            chevron
            onPress={() => void explainFailure(environmentId, linkFailure.error)}
          />
        ),
      )}
      {props.children}
    </GroupedSection>
  );
}

async function explainProblem(problem: ReturnType<typeof tunnelProblems>[number]) {
  const pressed = await showAlert(mNow(msg("Tunnel not working")), problem.message, [
    { title: mNow(msg("Close")), style: "cancel" },
    { title: mNow(msg("More info")), style: "default" },
  ]);
  if (pressed === 1) openUrl(problem.helpUrl);
}

async function explainFailure(environmentId: EnvironmentId, error: unknown) {
  const pressed = await showAlert(
    mNow(msg("Couldn't check T3 Connect")),
    errorDisplayMessage(error, mNow) ?? mNow(msg("The environment request failed.")),
    [
      { title: mNow(msg("Close")), style: "cancel" },
      { title: mNow(msg("Try again")), style: "default" },
    ],
  );
  if (pressed === 1) refreshLink(environmentId);
}

function AccessSwitch(props: {
  readonly id: AccessSettingId;
  readonly label: string;
  readonly description: string;
  readonly settings: ReadonlyArray<AccessSettingsEnvironment>;
}) {
  const m = useMessages();
  const { id, label, settings } = props;
  const state = scopedSwitch(
    settings.flatMap((entry) => accessSettingTarget(id, entry) ?? []),
    m,
  );
  const saving = isAccessSettingSaving(id, settings);

  const save = async (environments: ReadonlyArray<AccessEnvironment>, on: boolean) => {
    const outcome = await saveSwitch(id, environments, on, mNow, settings);
    const failure = environmentWriteFailure(outcome, mNow);
    if (failure === null) return;
    const pressed = await showAlert(failure.title, failure.message, [
      { title: mNow(msg("Close")), style: "cancel" },
      { title: mNow(msg("Try again")), style: "default" },
    ]);
    if (pressed === 1) {
      await save(
        outcome.failed.map(({ environment }) => environment),
        on,
      );
    }
  };
  const change = async (on: boolean) => {
    const environments = state.writes(on);
    const question =
      id === "tunnel" && !on
        ? tunnelOffQuestion(
            settings.filter(({ environment }) =>
              environments.some(({ environmentId }) => environmentId === environment.environmentId),
            ),
            m,
          )
        : null;
    if (question !== null) {
      const confirmed = await confirmAlert({
        title: question.title,
        message: question.message,
        confirmTitle: question.confirm,
        destructive: true,
      });
      if (!confirmed) return;
    }
    await save(environments, on);
  };
  return (
    <ScopedToggleRow
      icon={ICONS[id]}
      title={label}
      description={props.description}
      state={state}
      saving={saving}
      onChange={(on) => void change(on)}
    />
  );
}
