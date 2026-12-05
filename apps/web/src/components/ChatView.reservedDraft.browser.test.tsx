import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ThreadId, WS_METHODS, type ProjectPodcastJobInput } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily, and its first transform (React Compiler over ~4k lines)
// takes 6-11s; importing it here keeps that out of the test's timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { forgetPodcastRender, openPodcastRender } from "~/scient/podcast/podcastActivity";
import { openThreadPodcast } from "~/scient/podcast/threadPodcastDraft";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import { environmentThreadDetails } from "~/state/threads";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  installFakeEnvironment,
  requestedThreadSubscriptions,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

// A load of a draft's reserved thread before the server creates it answers 404, which reads as
// deleted and leaves the new thread unloaded until a retry up to 30 seconds later.
it("an open new-thread draft does not load its reserved thread before the server lists it", async () => {
  const existing = threadWithHistory("thread-existing", 1);
  using _environment = installFakeEnvironment([existing]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-reserved");
  const reservedThreadId = ThreadId.make("thread-reserved");
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
    threadId: reservedThreadId,
  });
  drafts.setPrompt(draftId, "Reserved draft readiness");
  // Open a listed thread first, so the shell has the project before the draft route mounts.
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${existing.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for thread-existing.")).toBeVisible();
  const detailReads = vi.spyOn(environmentThreadDetails, "quietThreadAtom");
  using _restoreDetailReads = { [Symbol.dispose]: () => detailReads.mockRestore() };

  await act(() => router.navigate({ to: "/draft/$draftId", params: { draftId } }));
  await expect
    .element(page.getByTestId("composer-editor"))
    .toHaveTextContent("Reserved draft readiness");
  const ref = scopeThreadRef(ENVIRONMENT_ID, reservedThreadId);
  using _panel = {
    [Symbol.dispose]: () => {
      useRightPanelStore.getState().closeSurface(ref, "scient:podcast");
      forgetPodcastRender(ref, "unlisted-legacy");
    },
  };
  await act(() => {
    openThreadPodcast(ref);
    // A legacy target is the only podcast path that needs the orchestration detail.
    openPodcastRender(ref, {
      key: "unlisted-legacy",
      stem: "unlisted-legacy",
      number: 1,
      status: "ready",
    });
  });
  await expect.element(page.getByRole("button", { name: "Generate podcast" })).toBeVisible();
  expect(detailReads.mock.calls.some(([ref]) => ref.threadId === reservedThreadId)).toBe(false);
  expect(requestedThreadSubscriptions()).not.toContain(reservedThreadId);
});

it("adds the podcast prompt to chat without sending or changing chat permissions", async () => {
  await page.viewport(1400, 900);
  const thread = threadWithHistory("podcast-prompt-chat", 1);
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-11-25T00:00:00.000Z",
  });
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _panel = {
    [Symbol.dispose]: () => useRightPanelStore.getState().closeSurface(ref, "scient:podcast"),
  };
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  const permissions = page.getByRole("button", { name: "Permissions: Full access" });
  await expect.element(permissions).toBeVisible();

  await act(() => openThreadPodcast(ref));
  await page.getByRole("button", { name: "Draft prompt in chat" }).click();
  await expect
    .poll(() => page.getByTestId("composer-editor").element().textContent)
    .toContain("Help me write a prompt for a podcast episode.");
  await expect.element(permissions).toBeVisible();
  expect(
    dispatchedCommands().some(
      ({ type }) => type === "thread.runtime-mode.set" || type === "message.dispatch",
    ),
  ).toBe(false);
});

it("writes an editable podcast script while narration is off", async () => {
  await page.viewport(1440, 1000);
  const thread = threadWithHistory("podcast-review-chat", 1);
  using _environment = installFakeEnvironment([thread]);
  const write = vi
    .fn()
    .mockReturnValueOnce({
      reply:
        "TITLE: A sample experiment\nPLAN: Setup and result\nThe sample used a simple soil test.",
    })
    .mockReturnValueOnce({ reply: "The soil moisture reading was 12 percent." });
  const narrate = vi.fn((_input: ProjectPodcastJobInput) => null);
  using _writer = answerRpc(WS_METHODS.projectsPodcastText, () => Effect.succeed(write()));
  using _narrator = answerRpc(WS_METHODS.projectsPodcastJob, (input: ProjectPodcastJobInput) =>
    Effect.succeed(narrate(input)),
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    podcastNarrationEngine: "off",
    onboardingCompletedAt: "2026-11-25T00:00:00.000Z",
  });
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  using _panel = {
    [Symbol.dispose]: () => useRightPanelStore.getState().closeSurface(ref, "scient:podcast"),
  };
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, {
    // AppRoot brings its own router.
    router: false,
  });
  await expect.element(page.getByText("Answer 0 for podcast-review-chat.")).toBeVisible();
  await act(() => openThreadPodcast(ref, { prompt: "Explain a sample experiment." }));
  await page.getByRole("button", { name: "Write script" }).click();

  const editor = page.getByRole("textbox", { name: "Edit script" });
  await expect
    .element(editor)
    .toHaveValue(
      "The sample used a simple soil test.\n\nThe soil moisture reading was 12 percent.",
    );
  await editor.fill("The synthetic soil moisture reading was 12 percent.");
  await expect.element(editor).toHaveValue("The synthetic soil moisture reading was 12 percent.");
  await expect.element(page.getByRole("button", { name: "Generate audio" })).toBeDisabled();
  expect(write).toHaveBeenCalledTimes(2);
  expect(narrate.mock.calls.every(([input]) => input.action === "status")).toBe(true);
});
