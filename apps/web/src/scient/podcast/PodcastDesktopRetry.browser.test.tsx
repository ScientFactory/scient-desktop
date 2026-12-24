import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  CODEX_PROVIDER,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";
import { deleteThreadPodcast, openThreadPodcast } from "./threadPodcastDraft";
import { renderLocalPodcast } from "./renderLocalPodcast";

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

vi.mock(import("./PodcastSpeechModelSetup"), async (original) => ({
  ...(await original()),
  supportsPodcastModelManagement: () => true,
  useInstalledPodcastModels: () => ["q8"] as const,
}));
vi.mock(import("./renderLocalPodcast"), async (original) => ({
  ...(await original()),
  renderLocalPodcast: vi.fn(async (...[, , , signal]: Parameters<typeof renderLocalPodcast>) => {
    await new Promise<void>((resolve) =>
      signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    throw signal.reason;
  }),
}));

it("does not recreate a trashed script when a stopped desktop episode is reopened and retried", async () => {
  await page.viewport(1440, 1000);
  const thread = threadWithHistory("desktop-retry", 1);
  using _environment = installFakeEnvironment([thread], {
    providers: [{ ...CODEX_PROVIDER, supportsPodcastTextGeneration: true }],
  });
  using _writer = answerRpc(WS_METHODS.projectsPodcastText, () =>
    Effect.succeed({ reply: "TITLE: Field notes\nA short soil experiment." }),
  );
  using _status = answerRpc(WS_METHODS.projectsPodcastJob, () => Effect.succeed(null));
  using _listing = answerRpc(WS_METHODS.projectsListDirectory, () =>
    Effect.succeed({ entries: [], complete: true }),
  );
  const create = vi.fn(({ relativePath }: { relativePath: string }) =>
    Effect.succeed({ relativePath, revision: "original" }),
  );
  using _create = answerRpc(WS_METHODS.projectsWriteFile, create);
  using _missing = answerRpc(
    WS_METHODS.projectsReadFile,
    ({ relativePath }: { relativePath: string }) =>
      Effect.succeed({
        relativePath,
        exists: false,
        contents: "",
        truncated: false,
        byteLength: 0,
        revision: "missing",
      }),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    podcastNarrationEngine: "local",
    onboardingCompletedAt: "2026-11-25T00:00:00.000Z",
  });
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const close = () => useRightPanelStore.getState().closeSurface(ref, "scient:podcast");
  using _cleanup = {
    [Symbol.dispose]: () => {
      close();
      deleteThreadPodcast(ref);
    },
  };
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for desktop-retry.")).toBeVisible();
  await act(() => openThreadPodcast(ref, { prompt: "Explain the soil test." }));
  await page.getByRole("button", { name: "Generate podcast" }).click();
  await expect.poll(() => vi.mocked(renderLocalPodcast).mock.calls.length).toBe(1);
  const panel = page.getByRole("region", { name: "Podcast episode" });
  await panel.getByRole("button", { name: "Stop", exact: true }).click();
  await expect.element(panel.getByRole("button", { name: "Generate audio" })).toBeEnabled();
  await act(() => {
    close();
  });
  await expect.element(panel).not.toBeInTheDocument();
  await act(() => openThreadPodcast(ref));
  await panel.getByRole("button", { name: "Generate audio" }).click();
  await expect
    .element(panel.getByText("The episode files are no longer in the project."))
    .toBeVisible();
  expect(create).toHaveBeenCalledTimes(1);
  expect(renderLocalPodcast).toHaveBeenCalledTimes(1);
});
