import { useAtomValue } from "@effect/atom-react";
import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { connectorStatusText } from "@t3tools/client-runtime/scient-extensions";
import { AuthOrchestrationReadScope } from "@t3tools/contracts/auth";
import type { ConnectorId, ExtensionsInventory } from "@t3tools/contracts/scient/extensions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Image } from "expo-image";
import { useGT, useMessages } from "gt-react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../../components/ui/AppText";
import { ListActionRow } from "../../../components/ui/ListActionRow";
import { ListRow } from "../../../components/ui/ListRow";
import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ScreenScrollView } from "../../../components/ui/ScreenScrollView";
import { environmentCatalog } from "../../../connection/catalog";
import { environmentPresentations } from "../../../state/presentation";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { useRemoteConnections } from "../../../state/use-remote-environment-registry";
import { SettingsScreen } from "../components/SettingsScreen";
import { SettingsSection } from "../components/SettingsSection";
import { ConnectorDetail, RemovedConnector } from "./ConnectorDetail";
import { latestInventory } from "./connectorOptions";
import { extensions, inventory, savedAnswer } from "./extensionsState";

type Environment = { readonly environmentId: EnvironmentId };
type Detail = Environment & { readonly connectorId: ConnectorId };

export function SettingsExtensionsRouteScreen({ route }: StaticScreenProps<Environment>) {
  return <ExtensionsPage key={route.params.environmentId} {...route.params} />;
}

export function SettingsConnectorRouteScreen({ route }: StaticScreenProps<Detail>) {
  return <ExtensionsPage key={JSON.stringify(route.params)} {...route.params} />;
}

function ExtensionsPage({
  environmentId,
  connectorId,
}: Environment & { readonly connectorId?: ConnectorId }) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { connectedEnvironments } = useRemoteConnections();
  const environment = connectedEnvironments.find((item) => item.environmentId === environmentId);
  const connected = environment?.isEnabled && environment.connectionState === "connected";
  const outdated = useAtomValue(environmentPresentations.presentationAtom(environmentId))?.entry
    .serverUpdateRequired;
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const canWrite = useAtomValue(extensions.update.permissionAtom(environmentId));
  const unavailable = !environment
    ? gt`This environment is no longer saved on this device.`
    : outdated
      ? gt`Update Scient on the computer to use Extensions.`
      : !connected
        ? gt`Connect this environment to manage it.`
        : !canRead
          ? gt`This connection can't read extensions.`
          : null;
  const query = useEnvironmentQuery(unavailable ? null : inventory({ environmentId, input: {} }));
  const session = useAtomValue(environmentCatalog.sessionGenerationAtom(environmentId));
  const answer = useAtomValue(savedAnswer(environmentId));
  const data = query.data && latestInventory(query.data, answer, session);
  const connector = data?.connectors.find((item) => item.connectorId === connectorId);
  const removed = data?.removed?.find((item) => item.connectorId === connectorId);
  const title =
    connector?.displayName ??
    removed?.displayName ??
    (connectorId ? gt`Connector` : gt`Extensions`);
  return (
    <SettingsScreen
      title={title}
      refresh={
        unavailable
          ? undefined
          : {
              accessibilityLabel: gt`Refresh`,
              disabled: query.isPending,
              onPress: query.refresh,
            }
      }
    >
      <ScreenScrollView
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        className="flex-1"
        contentContainerClassName="gap-5 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        {unavailable ? (
          <Text className="px-2 text-foreground-muted">{unavailable}</Text>
        ) : query.error ? (
          <SettingsSection
            problem={gt`Couldn't load extensions. Check the connection and update Scient on the computer.`}
          >
            <ListActionRow label={gt`Try again`} onPress={query.refresh} />
          </SettingsSection>
        ) : !data ? (
          <Text className="px-2 text-foreground-muted">{gt`Loading…`}</Text>
        ) : (
          <>
            {!canWrite && (
              <Text className="px-2 text-foreground-muted">{gt`This connection can only view extensions.`}</Text>
            )}
            {data.diagnostics.map((item) => (
              <Text
                key={JSON.stringify([item.code, item.subject, item.message])}
                className="px-2 text-danger-foreground"
              >
                {item.message}
              </Text>
            ))}
            {connector ? (
              <ConnectorDetail
                environmentId={environmentId}
                connector={connector}
                data={data}
                canWrite={canWrite}
              />
            ) : removed ? (
              <SettingsSection title={gt`Recently removed`}>
                <RemovedConnector
                  environmentId={environmentId}
                  item={removed}
                  disabled={!canWrite}
                />
              </SettingsSection>
            ) : connectorId ? (
              <Text className="px-2 text-foreground-muted">{gt`This connector is no longer available.`}</Text>
            ) : (
              <ExtensionList environmentId={environmentId} data={data} disabled={!canWrite} />
            )}
          </>
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function ExtensionList({
  environmentId,
  data,
  disabled,
}: Environment & {
  readonly data: ExtensionsInventory;
  readonly disabled: boolean;
}) {
  const navigation = useNavigation();
  const gt = useGT();
  const m = useMessages();
  const providers = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.providers ?? [];
  const servers = Object.entries(
    useAtomValue(serverEnvironment.settingsValueAtom(environmentId))?.mcpServers ?? {},
  );
  const rows = data.connectors.map((connector) => {
    const status = connectorStatusText(connector, m);
    return {
      connector,
      status,
      needsYou: connector.enabled && (status !== null || !!connector.lastError),
    };
  });
  const group = (needsYou: boolean) => {
    const items = rows.filter((row) => row.needsYou === needsYou);
    if (!items.length) return null;
    return (
      <SettingsSection separated title={needsYou ? gt`Needs you` : gt`Connectors`}>
        {items.map(({ connector, status }) => (
          <ListRow
            key={connector.connectorId}
            label={connector.displayName}
            description={[
              connector.accountLabel,
              status ?? (connector.lastError ? gt`Needs attention` : gt`Connected`),
            ]
              .filter(Boolean)
              .join(" · ")}
            leading={
              connector.iconUrl ? (
                <Image
                  source={{ uri: connector.iconUrl }}
                  style={{ width: 24, height: 24 }}
                  contentFit="contain"
                />
              ) : (
                <Text className="font-t3-medium text-foreground">
                  {connector.displayName.slice(0, 1)}
                </Text>
              )
            }
            onPress={() =>
              navigation.navigate("SettingsConnector", {
                environmentId,
                connectorId: connector.connectorId,
              })
            }
          />
        ))}
      </SettingsSection>
    );
  };
  return (
    <>
      {group(true)}
      {group(false)}
      {!rows.length && (
        <Text className="px-2 text-foreground-muted">{gt`Add connectors in Extensions on the computer.`}</Text>
      )}
      {data.removed?.length ? (
        <SettingsSection title={gt`Recently removed`} separated>
          {data.removed.map((item) => (
            <RemovedConnector
              key={item.connectorId}
              environmentId={environmentId}
              item={item}
              disabled={disabled}
            />
          ))}
        </SettingsSection>
      ) : null}
      {data.plugins.length > 0 && (
        <SettingsSection
          separated
          title={gt`Scient plugins`}
          footer={gt`Manage plugins in Extensions on the computer.`}
        >
          {data.plugins.map((plugin) => (
            <ListRowLayout
              key={plugin.pluginId}
              label={plugin.displayName}
              detail={plugin.enabled ? gt`On` : gt`Off`}
            />
          ))}
        </SettingsSection>
      )}
      {providers.map((provider) =>
        provider.plugins?.length ? (
          <SettingsSection
            key={provider.instanceId}
            separated
            title={gt`Plugins · ${{ agent: provider.displayName ?? provider.driver }}`}
          >
            {provider.plugins.map((plugin) => (
              <ListRowLayout
                key={plugin.id}
                label={plugin.displayName ?? plugin.name}
                detail={plugin.enabled ? gt`On` : gt`Off`}
              />
            ))}
          </SettingsSection>
        ) : null,
      )}
      {servers.length > 0 && (
        <SettingsSection separated title={gt`Servers from settings`}>
          {servers.map(([name, server]) => (
            <ListRowLayout
              key={name}
              label={name}
              detail={server.enabled === false ? gt`Off` : gt`On`}
            />
          ))}
        </SettingsSection>
      )}
    </>
  );
}
