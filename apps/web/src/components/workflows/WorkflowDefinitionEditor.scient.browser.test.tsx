import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import WorkflowDefinitionEditor from "./WorkflowDefinitionEditor";

const canSave = Atom.make(true);
const state = vi.hoisted(() => ({
  capabilities: {} as { scientApi?: boolean },
  save: vi.fn(),
}));

vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      workflowDefinition: vi.fn(),
      saveWorkflowDefinition: {
        ...actual.serverEnvironment.saveWorkflowDefinition,
        permissionAtom: () => canSave,
      },
    },
  };
});
vi.mock("../../state/query", () => ({
  useEnvironmentQuery: () => ({
    data: {
      directory: "/workflows",
      single: false,
      files: [],
      problems: [],
      revision: 1,
      ...state.capabilities,
    },
    error: null,
  }),
}));
vi.mock("../../state/use-atom-command", () => ({ useAtomCommand: () => state.save }));

it.each([
  [{ scientApi: true }, "Scient"],
  [{}, "T3"],
] as const)("a new file on %j saves with the %s API", async (capabilities, api) => {
  state.capabilities = capabilities;
  state.save.mockReset().mockResolvedValue(AsyncResult.success({ changed: true, problems: [] }));
  const actions = document.createElement("div");
  const environmentId = EnvironmentId.make("remote");
  await using screen = await render(
    <WorkflowDefinitionEditor
      environmentId={environmentId}
      grouped={false}
      file="example.ts"
      away={null}
      actions={actions}
      onOpen={vi.fn()}
    />,
  );
  await vi.waitFor(() => {
    const firstLine = screen.container
      .querySelector("diffs-container")
      ?.shadowRoot?.querySelector('[data-line="1"]');
    expect(firstLine?.textContent).toContain(` = ${api};`);
  });
  expect(actions.querySelector("button")?.textContent).toBe("Save");
  actions.querySelector("button")?.click();
  await vi.waitFor(() =>
    expect(state.save).toHaveBeenCalledWith({
      environmentId,
      input: { name: "example.ts", source: expect.stringContaining(` = ${api};`) },
    }),
  );
});
