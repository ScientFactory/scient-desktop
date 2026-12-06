import { ConnectorId, type ConnectorSummary, EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { render as renderScreen } from "../../../test/render";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

const state = vi.hoisted(() => ({
  add: vi.fn(),
  importable: vi.fn(),
  inspect: vi.fn(),
  install: vi.fn(),
  skillsInspect: vi.fn(),
  skillsAdd: vi.fn(),
  skillsUndo: vi.fn(),
  skillsImportable: vi.fn(),
  startChat: vi.fn(),
  test: vi.fn(),
  other: vi.fn(),
  toast: vi.fn(),
  onOpenChange: vi.fn(),
}));

vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({ isSuccess: false, isPending: false, data: null, refresh: vi.fn() }),
}));
vi.mock("./extensionsState", () => ({
  addConnector: "add",
  inspectLocalBundle: "inspect",
  installScientPlugin: "install",
  listImportableConnectors: "importable",
  testConnector: "test",
  updateConnector: "update",
  startConnectorSignIn: "start-sign-in",
}));
vi.mock("../../state/environments", () => ({ usePrimaryEnvironmentId: () => "local" }));
vi.mock("../skills/scientSkillsState", () => ({
  inspectPersonalSkills: "skills-inspect",
  addPersonalSkills: "skills-add",
  undoPersonalSkill: "skills-undo",
  listImportableSkills: "skills-importable",
}));
vi.mock("./connectorAgentChat", () => ({
  useConnectorAgentChat: () => undefined,
  MAKE_CONNECTOR_PROMPT: "",
  fixConnectorPrompt: () => "",
  improveConnectorPrompt: () => "",
}));
vi.mock("../accounts/useSignIn", () => ({ useSignIn: () => async () => false }));
vi.mock("../skills/skillAgentChat", () => ({
  useSkillAgentChat: () => state.startChat,
  finishSkillPrompt: (candidate: { readonly name?: string }, source: string) =>
    `finish ${candidate.name ?? "notes"} from ${source}`,
}));
vi.mock("../../state/use-atom-command", () => {
  const commands: Record<string, unknown> = {
    add: state.add,
    importable: state.importable,
    inspect: state.inspect,
    install: state.install,
    test: state.test,
    "skills-inspect": state.skillsInspect,
    "skills-add": state.skillsAdd,
    "skills-undo": state.skillsUndo,
    "skills-importable": state.skillsImportable,
  };
  return {
    useAtomCommand: (command: unknown) =>
      (typeof command === "string" ? commands[command] : undefined) ?? state.other,
  };
});
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: state.toast } }));
vi.mock("../../components/chat/providerIconUtils", () => ({ AVAILABLE_PROVIDER_OPTIONS: [] }));

import { AddLocalConnectorDialog } from "./AddLocalConnectorDialog";

const environmentId = EnvironmentId.make("local");

const connector: ConnectorSummary = {
  connectorId: ConnectorId.make("con_linear0001"),
  serverName: "linear",
  displayName: "Linear",
  url: "https://mcp.linear.app/mcp",
  source: { type: "url" },
  auth: { type: "oauth", usesOwnClient: false },
  status: "needs-auth",
  authRevision: 0,
  enabled: true,
  availability: { type: "all-projects" },
  createdAt: "2026-10-21T00:00:00.000Z",
  updatedAt: "2026-10-21T00:00:00.000Z",
};

describe("local connectors", () => {
  it("runs a typed command under Advanced, split like a shell, keeping Windows backslashes", async () => {
    state.add.mockReset().mockResolvedValue({
      _tag: "Success",
      value: { connector, nextStep: "ready" },
    });
    state.importable.mockReset().mockResolvedValue({ _tag: "Success", value: { servers: [] } });
    state.test.mockReset().mockResolvedValue({
      _tag: "Success",
      value: {
        connectorId: connector.connectorId,
        outcome: "ok",
        checkedAt: connector.updatedAt,
        tools: [{ name: "search" }],
      },
    });
    state.skillsInspect.mockReset().mockResolvedValue({ _tag: "Success", value: { kind: "none" } });
    state.skillsImportable
      .mockReset()
      .mockResolvedValue({ _tag: "Success", value: { skills: [] } });
    await using _screen = await renderScreen(
      <AddLocalConnectorDialog
        open
        onOpenChange={state.onOpenChange}
        environmentId={environmentId}
        entry={null}
      />,
    );
    await page.getByRole("button", { name: "Run a command…" }).click();
    await userEvent.fill(
      page.getByLabelText("Command"),
      String.raw`C:\Tools\server.exe "My Notes" --port 3`,
    );
    await page.getByRole("button", { name: "Add", exact: true }).click();
    expect(state.add).toHaveBeenCalledWith({
      environmentId,
      input: {
        target: {
          type: "local-command",
          command: String.raw`C:\Tools\server.exe`,
          args: ["My Notes", "--port", "3"],
          environment: [],
        },
      },
    });
  });
});
