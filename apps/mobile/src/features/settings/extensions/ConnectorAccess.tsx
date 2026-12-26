import { useAtomValue } from "@effect/atom-react";
import {
  type ConnectorSummary,
  type ConnectorUpdateInput,
  type ExtensionsInventory,
  isConnectorAvailableIn,
} from "@t3tools/contracts/scient/extensions";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useGT } from "gt-react-native";

import { ListRowLayout } from "../../../components/ui/ListRowLayout";
import { ListToggleRow } from "../../../components/ui/ListToggleRow";
import { ThemedSwitch } from "../../../components/ui/ThemedSwitch";
import { useProjects } from "../../../state/entities";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentShellReadiness } from "../../../state/shell";
import { SettingsSection } from "../components/SettingsSection";
import { connectorAgents, projectChange, toggleSelection } from "./connectorOptions";

export function ConnectorAccess({
  environmentId,
  connector,
  data,
  locked,
  problem,
  update,
}: {
  readonly environmentId: EnvironmentId;
  readonly connector: ConnectorSummary;
  readonly data: ExtensionsInventory;
  readonly locked: boolean;
  /** Why the last change in a section failed. */
  readonly problem: (section: string) => string | undefined;
  readonly update: (patch: Omit<ConnectorUpdateInput, "connectorId">, section: string) => void;
}) {
  const gt = useGT();
  const { synced } = useEnvironmentShellReadiness(environmentId);
  const projects = useProjects().filter(
    (project) => project.environmentId === environmentId && !project.isScratch,
  );
  const ids = projects.map((project) => project.id);
  const allProjects = connector.availability.type === "all-projects";
  const providers = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.providers ?? [];
  const agents = connectorAgents(providers, data.providerSupport);
  const selected = connector.agents;
  const multipleAccounts =
    connector.withheldIn?.length ||
    connector.chosenIn?.length ||
    data.connectors.some(
      (item) => item.url === connector.url && item.connectorId !== connector.connectorId,
    );
  return (
    <>
      <SettingsSection title={gt`Projects`} separated problem={problem("projects")}>
        <ListToggleRow
          label={gt`All projects`}
          value={allProjects}
          disabled={locked || !synced}
          onValueChange={(all) =>
            update(
              {
                availability: all ? { type: "all-projects" } : { type: "projects", projectIds: [] },
              },
              "projects",
            )
          }
        />
        {!synced ? (
          <ListRowLayout label={gt`Loading projects…`} />
        ) : !allProjects && !projects.length ? (
          <ListRowLayout label={gt`No projects yet.`} />
        ) : (
          projects.map((project) => {
            const withheld = connector.withheldIn?.includes(project.id);
            if (allProjects && !withheld) return null;
            return (
              <ListToggleRow
                key={project.id}
                label={project.title}
                {...(withheld ? { description: gt`Turn on to use this account instead.` } : {})}
                value={isConnectorAvailableIn(connector, project.id)}
                disabled={locked}
                onValueChange={(on) =>
                  update(projectChange(connector, ids, project.id, on), "projects")
                }
              />
            );
          })
        )}
      </SettingsSection>
      {multipleAccounts && synced && projects.length > 0 ? (
        <SettingsSection
          separated
          title={gt`Account by project`}
          footer={gt`Use only this account for the selected projects.`}
          problem={problem("accounts")}
        >
          {projects.map((project) => (
            // Projects above has a switch with this project's name too: this one says what it does.
            <ListRowLayout
              key={project.id}
              label={project.title}
              description={gt`Use only this account here`}
              disabled={locked}
              accessory={
                <ThemedSwitch
                  accessibilityLabel={gt`Use only this account in ${{ project: project.title }}`}
                  disabled={locked}
                  style={{ alignSelf: "center" }}
                  value={connector.chosenIn?.includes(project.id) ?? false}
                  onValueChange={(chosen) =>
                    update({ projectChoice: { projectId: project.id, chosen } }, "accounts")
                  }
                />
              }
            />
          ))}
        </SettingsSection>
      ) : null}
      {agents.length > 1 || selected !== undefined ? (
        <SettingsSection title={gt`Agents`} separated problem={problem("agents")}>
          <ListToggleRow
            label={gt`All agents`}
            value={selected === undefined}
            disabled={locked}
            onValueChange={(all) =>
              update({ agents: all ? null : agents.map((agent) => agent.instanceId) }, "agents")
            }
          />
          {selected &&
            agents.map((agent) => {
              const on = selected.includes(agent.instanceId);
              const support = data.providerSupport.find(
                (item) => item.providerInstanceId === agent.instanceId,
              );
              return (
                <ListToggleRow
                  key={agent.instanceId}
                  label={agent.displayName ?? support?.displayName ?? agent.driver}
                  value={on}
                  disabled={locked || (on && selected.length === 1)}
                  onValueChange={(checked) =>
                    update(
                      { agents: toggleSelection(selected, agent.instanceId, checked) },
                      "agents",
                    )
                  }
                />
              );
            })}
        </SettingsSection>
      ) : null}
    </>
  );
}
