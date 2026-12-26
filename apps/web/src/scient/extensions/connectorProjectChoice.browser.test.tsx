import "~/index.css";
import {
  ConnectorId,
  type ConnectorSummary,
  type DiscoverEntry,
} from "@t3tools/contracts/scient/extensions";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { AgentRows, AvailabilityRows } from "./ExtensionDetailPages";
import { EntryItem } from "./ExtensionItems";
import { updateConnector } from "./extensionsState";

const lab = ProjectId.make("project-lab");
const thesis = ProjectId.make("project-thesis");

const state = vi.hoisted(() => ({
  update: vi.fn(),
  setAvailability: vi.fn(),
  setAgents: vi.fn(),
  connectors: [] as ConnectorSummary[],
}));
vi.mock("./ExtensionsPage", async (importOriginal) => {
  const agent = (instanceId: string, displayName: string, status: string) => ({
    provider: {
      instanceId,
      driver: instanceId,
      displayName,
      enabled: true,
      installed: true,
      status,
    },
    support: {
      providerInstanceId: instanceId,
      driver: instanceId,
      displayName,
      status: "supported",
    },
  });
  const agents = [
    agent("claudeAgent", "Claude", "ready"),
    agent("codex", "Codex", "error"),
    agent("scient", "Scient Agent", "ready"),
  ];
  const environment = {
    environmentId: "synthetic",
    canWrite: true,
    callbackOrigin: null,
    inventory: {
      removed: [],
      providerSupport: agents.map(({ support }) => support),
      connectors: state.connectors,
    },
    providers: agents.map(({ provider }) => provider),
    projects: [
      { id: "project-lab", title: "Lab" },
      { id: "project-thesis", title: "Thesis" },
    ],
    projectsKnown: true,
  };
  return {
    ...(await importOriginal<typeof import("./ExtensionsPage")>()),
    useExtensionsEnvironment: () => environment,
    useOptionalExtensionsEnvironment: () => environment,
  };
});
vi.mock("./extensionsState", async (importOriginal) => {
  const { Atom } = await import("effect/reactivity");
  const original = await importOriginal<typeof import("./extensionsState")>();
  return {
    ...original,
    actOnProviderPlugin: { ...original.actOnProviderPlugin, permissionAtom: () => Atom.make(true) },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => (command === updateConnector ? state.update : vi.fn()),
}));
vi.mock("./AddConnectorDialog", () => ({
  AddConnectorDialog: () => <div role="dialog" aria-label="Setup form" />,
}));

const personal = {
  connectorId: ConnectorId.make("con_gmail0001"),
  displayName: "Gmail",
  availability: { type: "all-projects" },
  withheldIn: [lab],
} as unknown as ConnectorSummary;

function rows(connector: ConnectorSummary) {
  return (
    <AvailabilityRows
      connector={connector}
      name="Gmail"
      locked={false}
      setAvailability={state.setAvailability}
    />
  );
}

it("shows a project that uses another account as off, and choosing it there makes this its account", async () => {
  state.update.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  state.setAvailability.mockReset();
  await using screen = await render(rows(personal));
  // Every project but Lab, which chose the Work account.
  const inLab = screen.getByRole("switch", { name: "Turn on in Lab" });
  await expect.element(inLab).not.toBeChecked();
  expect(screen.container.textContent).not.toContain("Thesis");

  await userEvent.click(inLab);
  await vi.waitFor(() =>
    expect(state.update).toHaveBeenCalledExactlyOnceWith({
      environmentId: "synthetic",
      input: {
        connectorId: personal.connectorId,
        projectChoice: { projectId: lab, chosen: true },
      },
    }),
  );
  expect(state.setAvailability).not.toHaveBeenCalled();
});

it("keeps ordinary project switches on availability", async () => {
  state.update.mockReset();
  state.setAvailability.mockReset().mockResolvedValue(undefined);
  await using screen = await render(
    rows({
      ...personal,
      availability: { type: "projects", projectIds: [lab] },
      withheldIn: [lab],
    }),
  );
  await expect.element(screen.getByRole("switch", { name: "Turn on in Lab" })).not.toBeChecked();
  await userEvent.click(screen.getByRole("switch", { name: "Turn on in Thesis" }));
  expect(state.setAvailability).toHaveBeenCalledExactlyOnceWith({
    type: "projects",
    projectIds: [lab, thesis],
  });
  expect(state.update).not.toHaveBeenCalled();
});

it("lets two shared accounts be restricted to one per project and clears the choice explicitly", async () => {
  state.update.mockReset().mockResolvedValue({ _tag: "Success", value: undefined });
  const work = {
    ...personal,
    withheldIn: [],
    chosenIn: [lab],
    connectorId: ConnectorId.make("con_gmail0002"),
    accountLabel: "Work",
  };
  await using screen = await render(
    <AvailabilityRows
      connector={personal}
      connections={[personal, work]}
      name="Gmail"
      locked={false}
      setAvailability={state.setAvailability}
    />,
  );
  await screen.getByRole("button", { name: "Account by project" }).click();
  const accounts = screen.getByRole("combobox", { name: "Account for Lab" });
  await expect.element(accounts).toHaveValue(work.connectorId);
  await userEvent.selectOptions(accounts, "All available accounts");
  await vi.waitFor(() =>
    expect(state.update).toHaveBeenCalledWith({
      environmentId: "synthetic",
      input: {
        connectorId: personal.connectorId,
        projectChoice: { projectId: lab, chosen: false },
      },
    }),
  );
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Account for Thesis" }),
    "Work",
  );
  await vi.waitFor(() =>
    expect(state.update).toHaveBeenCalledWith({
      environmentId: "synthetic",
      input: { connectorId: work.connectorId, projectChoice: { projectId: thesis, chosen: true } },
    }),
  );
});

it("keeps and lists an agent that is failing right now when agents are chosen", async () => {
  state.setAgents.mockReset().mockResolvedValue(undefined);
  const agentRows = (connector: ConnectorSummary) => (
    <AgentRows connector={connector} name="Gmail" locked={false} setAgents={state.setAgents} />
  );
  await using screen = await render(agentRows(personal));
  await userEvent.selectOptions(
    screen.getByRole("combobox", { name: "Which agents get Gmail" }),
    "Selected agents",
  );
  expect(state.setAgents).toHaveBeenCalledExactlyOnceWith(["claudeAgent", "codex", "scient"]);
  await screen.rerender(
    agentRows({ ...personal, agents: [ProviderInstanceId.make("claudeAgent")] }),
  );
  await expect.element(screen.getByRole("switch", { name: "Turn on for Codex" })).not.toBeChecked();
});

it("keeps a Discover row's setup form open when adding turns the row into its connector", async () => {
  state.connectors.length = 0;
  const entry = {
    name: "io.example/notes",
    title: "Notes",
    remotes: [],
    installable: true,
    localPackage: { environment: [{ name: "NOTES_TOKEN" }] },
  } as unknown as DiscoverEntry;
  await using screen = await render(<EntryItem entry={entry} />);
  await screen.getByRole("button", { name: "Connect Notes" }).click();
  await page.getByRole("dialog", { name: "Connect Notes for" }).getByRole("button").click();
  const form = page.getByRole("dialog", { name: "Setup form" });
  await expect.element(form).toBeInTheDocument();
  // The form added it: the catalog now names its connector, and the row shows that instead.
  const connectorId = ConnectorId.make("con_notes0001");
  state.connectors.push({ ...personal, connectorId, displayName: "Notes", auth: {} } as never);
  await screen.rerender(<EntryItem entry={{ ...entry, installedConnectorId: connectorId }} />);
  await expect.element(screen.getByRole("button", { name: "More for Notes" })).toBeInTheDocument();
  expect(form.query()).not.toBeNull();
});
