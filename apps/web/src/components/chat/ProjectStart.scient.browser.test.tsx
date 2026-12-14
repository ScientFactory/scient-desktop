import "@fontsource-variable/inter";
import "~/index.css";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProjectId, WS_METHODS } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { expect, it, vi, onTestFinished } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The draft route loads ChatView lazily; importing it here keeps its first transform out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  EMPTY_SCIENT_PERSONALIZATION_PROFILE,
  SCIENT_PERSONALIZATION_STORAGE_KEY,
} from "~/scient/onboarding/model";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { sourceControlEnvironment } from "~/state/sourceControl";
import { getRouter } from "~/router";
import { setOverleafTokenSaved } from "~/scient/overleaf/overleafStore";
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

function rememberProfile() {
  const previous = localStorage.getItem(SCIENT_PERSONALIZATION_STORAGE_KEY);
  localStorage.setItem(
    SCIENT_PERSONALIZATION_STORAGE_KEY,
    JSON.stringify({
      ...EMPTY_SCIENT_PERSONALIZATION_PROFILE,
      askedAt: "2026-01-01T00:00:00.000Z",
    }),
  );
  onTestFinished(() => {
    if (previous === null) localStorage.removeItem(SCIENT_PERSONALIZATION_STORAGE_KEY);
    else localStorage.setItem(SCIENT_PERSONALIZATION_STORAGE_KEY, previous);
    setOverleafTokenSaved(ENVIRONMENT_ID, false);
  });
}

it.each([false, true])(
  "starts Home with the latest project selected (connected services: %s)",
  async (connected) => {
    await page.viewport(1190, 790);
    rememberProfile();
    using _environment = installFakeEnvironment([], {
      scientProjectsRoot: "/Users/Alex/Scient Projects",
      settings: { offeredSourceControlProviders: { gitlab: true, bitbucket: false } },
    });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    using _sources = answerRpc(WS_METHODS.serverDiscoverSourceControl, () =>
      Effect.succeed({
        versionControlSystems: [
          {
            kind: "git",
            status: "available",
            label: "Git",
            implemented: true,
            version: Option.none(),
            detail: Option.none(),
            installHint: "Install Git",
          },
        ],
        sourceControlProviders: ["GitHub", "GitLab", "Bitbucket", "GitCafe", "Forgejo"].map(
          (label) => ({
            kind: label.toLowerCase(),
            label,
            status: "available",
            installHint: "Install CLI",
            version: Option.none(),
            detail: Option.none(),
            auth: {
              status: connected && label === "GitHub" ? "authenticated" : "unauthenticated",
              account: connected && label === "GitHub" ? Option.some("alex") : Option.none(),
              host: Option.none(),
              detail: Option.none(),
            },
          }),
        ),
      }),
    );
    setOverleafTokenSaved(ENVIRONMENT_ID, connected);
    const draft = DraftId.make("ordinary-project-draft");
    if (!connected) {
      useComposerDraftStore
        .getState()
        .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draft);
    }
    const router = getRouter(
      createMemoryHistory({ initialEntries: [connected ? "/" : `/draft/${draft}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await expect.element(page.getByText("What should we work on?", { exact: true })).toBeVisible();
    if (!connected) {
      await expect.element(page.getByText("Other ways to start")).not.toBeInTheDocument();
      await page.getByRole("button", { name: "Home", exact: true }).click();
    }
    await expect.element(page.getByText("Other ways to start")).toBeVisible();
    // Discovery is cached across views. Refresh after switching the fake account.
    appAtomRegistry.refresh(
      sourceControlEnvironment.discovery({ environmentId: ENVIRONMENT_ID, input: {} }),
    );
    await expectProjectAboveComposer("render");
    const github = page.getByRole("button", { name: "GitHub", exact: true });
    const overleaf = page.getByRole("button", { name: "Overleaf", exact: true });
    if (connected) {
      await expect.element(github).toBeVisible();
      await expect.element(overleaf).toBeVisible();
      expect(
        github.element().compareDocumentPosition(overleaf.element()) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    } else {
      await expect.element(github).not.toBeInTheDocument();
      await expect.element(overleaf).not.toBeInTheDocument();
    }
    await expect
      .element(page.getByRole("button", { name: "Import previous work" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Choose a folder" })).toBeVisible();
    await page.getByRole("button", { name: "Git URL", exact: true }).click();
    await expect.element(page.getByPlaceholder("Enter Git clone URL")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await page.getByRole("button", { name: "More options", exact: true }).click();
    await expect.element(page.getByRole("button", { name: "GitLab", exact: true })).toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Bitbucket", exact: true }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Other Git services" }).click();
    await expect.poll(() => router.state.location.pathname).toBe("/settings/source-control");
    // The project shortcut should leave room for the provider list beneath Version Control.
    await vi.waitFor(() => {
      const section = document.getElementById("source-control");
      const scroller = section?.closest("[data-settings-page-scroll]");
      if (!section || !scroller) throw new Error("Waiting for version control settings");
      const offset = section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      expect(Math.abs(offset)).toBeLessThan(16);
    });
  },
);

it("returns an otherwise empty Scratch workspace to Start and imports a local ZIP", async () => {
  rememberProfile();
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
