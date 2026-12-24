import "~/index.css";

import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { NodeId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Subagent,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it keeps its slow first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const STARTED = DateTime.makeUnsafe("2026-03-17T19:10:00.000Z");
const ENDED = DateTime.makeUnsafe("2026-03-17T19:11:40.000Z");
const SCRIPT_PATH = "/workspace/.scient/workflows/review-paper.js";

function subagent(
  threadId: ThreadId,
  fields: Partial<OrchestrationV2Subagent> & Pick<OrchestrationV2Subagent, "id" | "status">,
): OrchestrationV2Subagent {
  return {
    threadId,
    runId: null,
    parentNodeId: NodeId.make(`${threadId}-root`),
    origin: "provider_native",
    createdBy: "agent",
    driver: ProviderDriverKind.make("codex"),
    providerInstanceId: ProviderInstanceId.make("codex"),
    providerThreadId: null,
    childThreadId: null,
    nativeTaskRef: null,
    prompt: "Check the paper",
    title: null,
    model: "gpt-5.4",
    result: null,
    startedAt: STARTED,
    completedAt: null,
    updatedAt: ENDED,
    ...fields,
  };
}

it("shows each subagent's reported effort and tokens, their total, and a workflow's script", async () => {
  await page.viewport(1280, 800);
  const base = threadWithHistory("thread-subagents", 1);
  const thread = {
    ...base,
    subagents: [
      subagent(base.id, {
        id: NodeId.make("workflow-review"),
        status: "running",
        title: "review-paper",
        workflow: {
          name: "review-paper",
          runHandles: { scriptPath: SCRIPT_PATH },
          phases: [{ index: 0, title: "Check" }],
          agents: [
            {
              index: 0,
              label: "Check references",
              state: "completed",
              phaseIndex: 0,
              model: "gpt-5.4",
              effort: "high",
              totalTokens: 18_200,
              toolCalls: 12,
              startedAt: 1_773_774_600_000,
              completedAt: 1_773_774_700_000,
              result: "All 42 citations resolve",
            },
            {
              index: 1,
              label: "Check figures",
              state: "running",
              phaseIndex: 0,
              model: "gpt-5.4",
              totalTokens: 9_100,
              toolCalls: 5,
              startedAt: 1_773_774_600_000,
            },
          ],
        },
      }),
      subagent(base.id, {
        id: NodeId.make("subagent-tests"),
        status: "failed",
        title: "Run tests",
        result: "Command failed: exit 1",
        completedAt: ENDED,
        presentation: {
          kind: "subagent",
          effort: "medium",
          usage: { totalTokens: 3_400, toolUses: 2 },
        },
      }),
    ],
  };
  using _environment = installFakeEnvironment([thread]);
  using _script = answerRpc(ORCHESTRATION_V2_WS_METHODS.getWorkflowScript, () =>
    Effect.succeed({
      scriptPath: SCRIPT_PATH,
      contents:
        'export default workflow("review-paper", async (run) => {\n  await run.phase("Check");\n});\n',
      truncated: false,
    }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(thread.id));
  await expect
    .element(page.getByText("Answer 0 for thread-subagents.", { exact: false }))
    .toBeVisible();
  useRightPanelStore.getState().open(threadRef, "subagents");
  const panel = page.getByTestId("thread-subagents-panel");
  await expect.element(panel.getByText("· medium · 3.4k tok")).toBeVisible();
  await expect.element(panel.getByText("high · 18.2k tok")).toBeVisible();
  // The workflow counts once, through its members.
  await expect.element(panel.getByText("Σ 30.7k tok")).toBeVisible();
  await panel.getByRole("button", { name: "script" }).click();
  await expect.element(panel.getByText('workflow("review-paper"', { exact: false })).toBeVisible();

  const directory = import.meta.env.VITE_SCIENT_SUBAGENTS_SCREENSHOTS;
  if (directory) {
    await page.screenshot({ path: `${directory}/subagents-tab-light.png` });
    const background = document.body.style.backgroundColor;
    document.body.style.backgroundColor = "var(--background)";
    document.documentElement.classList.add("dark");
    try {
      await page.screenshot({ path: `${directory}/subagents-tab-dark.png` });
    } finally {
      document.documentElement.classList.remove("dark");
      document.body.style.backgroundColor = background;
    }
  }
});
