import "@fontsource-variable/inter";
import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { createNewThreadHandler } from "~/hooks/useHandleNewThread";
import { scientSourcePdfSurface } from "~/scient/rightPanel/surfaces";
import { openWholeLibrary } from "~/scient/sources/librarySourceRequest";
import { useRightPanelStore, selectThreadRightPanelState } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render, stubGlobal } from "../../../test/render";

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

it.each(["General", "Study"])(
  "creates a %s project from a projectless draft with Enter",
  async (choice) => {
    const scratchProjectId = ProjectId.make("project-scratch");
    using _environment = installFakeEnvironment([], {
      extraProjects: [{ id: scratchProjectId, title: "scratch" }],
      scratchWorkspaceRoot: "/workspace/scratch",
      scientProjectsRoot: "/Users/Alex/Scient Projects",
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });

    using _sources = answerRpc(WS_METHODS.serverDiscoverSourceControl, () =>
      Effect.succeed({ versionControlSystems: [], sourceControlProviders: [] }),
    );
    const emptyDraft = DraftId.make("draft-project-start-" + choice.toLowerCase());
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, scratchProjectId), emptyDraft);

    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${emptyDraft}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, {
      // AppRoot brings its own router.
      router: false,
    });

    await expect
      .element(page.getByRole("button", { name: "New project", exact: true }))
      .toBeVisible();
    await expectProjectAboveComposer("No project");
    const create = vi.fn((_: unknown) =>
      Effect.succeed({ projectId: PROJECT_ID, workspaceRoot: "/workspace/render" }),
    );
    using _create = answerRpc(WS_METHODS.projectsCreateNew, create);
    await expect.element(page.getByRole("button", { name: "Import previous work" })).toBeVisible();
    await page.getByRole("button", { name: "More options", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "Git URL", exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Overleaf", exact: true })).toBeVisible();
    await expect.element(page.getByRole("button", { name: "Other Git services" })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Other locations", exact: true }))
      .toBeVisible();
    await page.getByRole("button", { name: "Git URL", exact: true }).click();
    await expect.element(page.getByPlaceholder("Enter Git clone URL")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await page.getByRole("button", { name: "New project", exact: true }).click();
    const title = page.getByRole("textbox", { name: "Name your project" });
    await expect.element(title).toHaveFocus();
    await expect.element(title).toHaveAttribute("placeholder", "e.g. My Next Big Idea");
    await expect.element(title).toHaveValue("");
    await expect.element(page.getByRole("radio", { name: "General" })).toBeChecked();
    const submit = page.getByRole("button", { name: "Create project" });
    await expect.element(submit).toBeDisabled();
    if (choice === "Study") {
      await page.getByText("Research", { exact: true }).click();
      await expect.element(title).toHaveAttribute("placeholder", "e.g. Thesis (Final Final)");
      await page.getByText("Study", { exact: true }).click();
      await expect.element(title).toHaveAttribute("placeholder", "e.g. Finals Survival Kit");
      await expect.element(title).toHaveValue("");
      await page.getByText("General", { exact: true }).click();
    }
    await title.fill("not/valid");
    await expect.element(submit).toBeDisabled();
    await title.fill("Statistics 101");
    await expect.element(submit).toBeEnabled();
    if (choice === "General") {
      await userEvent.keyboard("{Enter}");
      await expect.poll(() => create.mock.calls.length).toBe(1);
      expect(create.mock.calls[0]?.[0]).toMatchObject({
        name: "Statistics 101",
        startingPoint: "blank",
      });
      expect(create.mock.calls[0]?.[0]).not.toHaveProperty("parentDirectory");
      return;
    }
    await page.getByText("Study", { exact: true }).click();
    await expect.element(page.getByRole("radio", { name: "Study" })).toBeChecked();
    await page.getByRole("button", { name: "Open an existing folder" }).click();
    const browser = page.getByRole("combobox");
    await expect.element(browser).toBeVisible();
    await expect.element(browser).not.toHaveValue("Statistics 101");
    expect(create).not.toHaveBeenCalled();
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect.element(page.getByRole("radio", { name: "Study" })).toBeChecked();
    await expect.element(title).toHaveValue("Statistics 101");
    await page.getByRole("button", { name: "Change location" }).click();
    const parent = page.getByRole("textbox", { name: "Parent folder" });
    await expect.element(parent).toBeVisible();
    await parent.fill("/workspace/courses");
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByText("/workspace/courses", { exact: true })).toBeVisible();
    expect(create).not.toHaveBeenCalled();
    await expect.element(title).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => create.mock.calls.length).toBe(1);
    expect(create.mock.calls[0]?.[0]).toMatchObject({
      name: "Statistics 101",
      startingPoint: "study",
      parentDirectory: "/workspace/courses",
    });
  },
);

it("returns an otherwise empty Scratch workspace to Start and imports a local ZIP", async () => {
  using _environment = installFakeEnvironment([], {
    scratchWorkspaceRoot: "/workspace/render",
    scientProjectsRoot: "/Users/Alex/Scient Projects",
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  using _sources = answerRpc(WS_METHODS.serverDiscoverSourceControl, () =>
    Effect.succeed({ versionControlSystems: [], sourceControlProviders: [] }),
  );
  const router = getRouter(createMemoryHistory({ initialEntries: ["/"] }));
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByRole("button", { name: "Import previous work" })).toBeVisible();
  const pickProjectZip = vi.fn(async () => "/tmp/My course.zip");
  using _bridge = stubGlobal("desktopBridge", {
    getWslState: async () => null,
    getLocalEnvironmentBootstraps: () => [],
    getWindowZoomFactor: () => 1,
    localDriveFolder: async () => null,
    pickProjectZip,
  });
  const create = vi.fn((_: unknown) =>
    Effect.succeed({ projectId: PROJECT_ID, workspaceRoot: "/workspace/render" }),
  );
  using _create = answerRpc(WS_METHODS.projectsCreateNew, create);
  await page.getByRole("button", { name: "More options", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Import ZIP", exact: true })).toBeVisible();
  await page.viewport(390, 790);
  await page.getByRole("button", { name: "Google Drive", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Choose a synced folder" })).toBeVisible();
  await page.getByRole("button", { name: "Import a downloaded ZIP" }).click();
  expect(pickProjectZip).toHaveBeenCalledTimes(1);
  await expect
    .element(page.getByRole("textbox", { name: "Name your project" }))
    .toHaveValue("My course");
  await page.getByRole("button", { name: "Create project", exact: true }).click();
  await expect.poll(() => create.mock.calls.length).toBe(1);
  expect(create.mock.calls[0]?.[0]).toMatchObject({
    name: "My course",
    zipPath: "/tmp/My course.zip",
    startingPoint: "blank",
  });
});

it.each(["legacy", "dedicated"])(
  "keeps a chat without a project separate from a %s Library draft",
  async (kind) => {
    await page.viewport(1360, 850);
    const scratchId = ProjectId.make("project-scratch");
    const root = "/workspace/scratch";
    using _environment = installFakeEnvironment([], {
      extraProjects: [{ id: scratchId, title: "scratch" }],
      scratchWorkspaceRoot: root,
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    using _scratch = answerRpc(WS_METHODS.projectsEnsureScratch, () =>
      Effect.succeed({ projectId: scratchId }),
    );
    const projectDraft = DraftId.make("draft-other-project");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), projectDraft);
    const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${projectDraft}`] }));
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    const chat = page.getByTestId("sidebar-new-without-project");
    await expect.element(chat).toBeVisible();
    const start = createNewThreadHandler(router);
    const library = await start(scopeProjectRef(ENVIRONMENT_ID, scratchId), {
      collectionDraft: kind === "dedicated",
    });
    if (!library) throw new Error("Missing Library draft");
    const threadRef = scopeThreadRef(ENVIRONMENT_ID, library.threadId);
    openWholeLibrary({ threadRef, root });
    await router.navigate({ to: "/draft/$draftId", params: { draftId: projectDraft } });
    await expect.element(chat).toBeVisible();
    await chat.click();
    await vi.waitFor(() =>
      expect(router.state.location.pathname).not.toBe(`/draft/${projectDraft}`),
    );
    const chatPath = router.state.location.pathname;
    expect(chatPath).not.toBe(`/draft/${library.draftId}`);
    await expectProjectAboveComposer("No project");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef),
    ).toMatchObject({ isOpen: true, maximized: true, activeSurfaceId: "scient:sources" });
    const session = useComposerDraftStore
      .getState()
      .getDraftSession(DraftId.make(chatPath.slice("/draft/".length)));
    if (!session) throw new Error("Missing projectless chat");
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        scopeThreadRef(session.environmentId, session.threadId),
      ).isOpen,
    ).toBe(false);
    const openLibrary = async () => {
      await page.getByRole("button", { name: "Collections" }).click();
      await page.getByRole("menuitem", { name: "Library" }).click();
      await vi.waitFor(() =>
        expect(router.state.location.pathname).toBe(`/draft/${library.draftId}`),
      );
    };
    await openLibrary();
    const pdf = scientSourcePdfSurface({
      sourceId: "paper",
      attachmentId: "attachment",
      fileName: "paper.pdf",
    });
    useRightPanelStore.getState().openScient(threadRef, pdf);
    await chat.click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(chatPath));
    await expectProjectAboveComposer("No project");
    await openLibrary();
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef).surfaces,
    ).toContainEqual(pdf);
    await router.navigate({ to: "/draft/$draftId", params: { draftId: projectDraft } });
    await expectProjectAboveComposer("render");
    const picker = document.querySelector<HTMLElement>("[data-draft-project-trigger]");
    if (!picker) throw new Error("Missing project picker");
    await userEvent.click(page.elementLocator(picker));
    await page.getByRole("option", { name: "No project" }).click();
    await vi.waitFor(() => expect(router.state.location.pathname).toBe(chatPath));
    await expectProjectAboveComposer("No project");
  },
);
