import "@fontsource-variable/inter";
import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  ProjectId,
  WS_METHODS,
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2ShellStreamItem,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi, onTestFinished } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  EMPTY_SCIENT_PERSONALIZATION_PROFILE,
  EMPTY_SCIENT_ONBOARDING_STATE,
  SCIENT_ONBOARDING_STORAGE_KEY,
  SCIENT_PERSONALIZATION_STORAGE_KEY,
} from "~/scient/onboarding/model";
import { environmentShell } from "~/state/shell";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  answerRpc,
  installFakeEnvironment,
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

async function expectProjectAboveComposer(label: string) {
  await vi.waitFor(() => {
    const picker = document.querySelector("[data-draft-project-trigger]");
    const surface = document.querySelector("[data-chat-composer-surface]");
    if (!picker || !surface) throw new Error("Waiting for the project picker and composer");
    expect(picker.textContent).toContain(label);
    expect(picker.closest("[data-chat-composer-form]")).toBeNull();
    expect(picker.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      surface.getBoundingClientRect().top,
    );
  });
}

it("waits for the live project list before opening a draft", async () => {
  for (const [key, value] of [
    [
      SCIENT_PERSONALIZATION_STORAGE_KEY,
      { ...EMPTY_SCIENT_PERSONALIZATION_PROFILE, askedAt: "2026-01-01T00:00:00.000Z" },
    ],
    [SCIENT_ONBOARDING_STORAGE_KEY, { ...EMPTY_SCIENT_ONBOARDING_STATE, status: "dismissed" }],
  ] as const) {
    const previous = localStorage.getItem(key);
    localStorage.setItem(key, JSON.stringify(value));
    onTestFinished(() => {
      if (previous === null) localStorage.removeItem(key);
      else localStorage.setItem(key, previous);
    });
  }
  using _environment = installFakeEnvironment([], {
    scratchWorkspaceRoot: "/workspace/scratch",
    scientProjectsRoot: "/Users/Alex/Scient Projects",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const channel = new TransformStream<
    OrchestrationV2ShellStreamItem,
    OrchestrationV2ShellStreamItem
  >();
  const shell = channel.writable.getWriter();
  using _shell = answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeShell, () =>
    Stream.fromReadableStream({ evaluate: () => channel.readable, onError: (error) => error }),
  );
  const snapshot = (sequence: number, title?: string): OrchestrationV2ShellStreamItem => ({
    kind: "snapshot",
    snapshot: {
      schemaVersion: 1,
      snapshotSequence: sequence,
      threads: [],
      archivedThreads: [],
      projects: title
        ? [
            {
              id: ProjectId.make("project-" + title),
              title,
              workspaceRoot: `/workspace/${title}`,
              repositoryIdentity: null,
              defaultModelSelection: null,
              scripts: [],
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
            },
          ]
        : [],
    },
  });
  const ensure = vi.fn(() => Effect.succeed({ projectId: ProjectId.make("project-scratch") }));
  using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, ensure);
  using _sources = answerRpc(WS_METHODS.serverDiscoverSourceControl, () =>
    Effect.succeed({ versionControlSystems: [], sourceControlProviders: [] }),
  );
  await page.viewport(1190, 790);
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await shell.write(snapshot(1));
  await expect
    .poll(() => appAtomRegistry.get(environmentShell.statusAtom(ENVIRONMENT_ID)))
    .toBe("synchronizing");
  await expect.element(page.getByText("Opening conversation…")).toBeVisible();
  expect(document.body.textContent).not.toContain("Add a project, or start without one.");
  expect(document.body.textContent).not.toContain("No projects yet");
  expect(ensure).not.toHaveBeenCalled();

  // A real project arrives before synchronization. It must win without creating Scratch.
  await shell.write(snapshot(2, "Courses"));
  await shell.write({ kind: "synchronized" });
  await expectProjectAboveComposer("Courses");
  expect(ensure).not.toHaveBeenCalled();

  // The last project is removed. The same route now has a confirmed empty list.
  await shell.write(snapshot(3));
  await expect.poll(() => ensure.mock.calls.length).toBe(1);
  expect(document.body.textContent).not.toContain("Start without a project");
  await shell.write(snapshot(4, "scratch"));
  await expect.element(page.getByRole("button", { name: "Import previous work" })).toBeVisible();
  await expectProjectAboveComposer("No project");
  expect(ensure).toHaveBeenCalledTimes(1);
  expect(router.state.location.pathname).toMatch(/^\/draft\//);
  const trigger = page.getByRole("combobox", { name: "No project" });
  await trigger.click();
  await expect.element(page.getByRole("option", { name: "Add project" })).toBeVisible();
});
