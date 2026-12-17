import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { PreviewSessionSnapshot } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  readThreadPreviewState,
  resetPreviewStateForTests,
  updatePreviewServerSnapshot,
} from "~/previewStateStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

const chatView = vi.hoisted(() => ({ renders: 0 }));

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});
// ChatView alone calls this hook, once per render.
vi.mock(import("~/components/preview/useProjectScriptAutoPreview"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    useProjectScriptAutoPreview: ((input) => {
      chatView.renders += 1;
      return actual.useProjectScriptAutoPreview(input);
    }) as typeof actual.useProjectScriptAutoPreview,
  };
});

it("does not render the chat again when a browser tab of its thread loads a page", async () => {
  resetPreviewStateForTests();
  using _environment = installFakeEnvironment([threadWithHistory("thread-preview", 1)]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/thread-preview`] }),
  );
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText("Answer 0 for thread-preview.")).toBeVisible();

  const threadRef = scopeThreadRef(ENVIRONMENT_ID, "thread-preview" as never);
  const load = (title: string, updatedAt: string) =>
    updatePreviewServerSnapshot(threadRef, {
      threadId: threadRef.threadId,
      tabId: "tab-1",
      navStatus: { _tag: "Success", url: "https://example.test/", title },
      canGoBack: false,
      canGoForward: false,
      updatedAt,
    } satisfies PreviewSessionSnapshot);
  // Flushes whatever the app still had queued, so the count below covers the updates alone.
  flushSync(() => load("First", "2026-12-17T00:00:00.000Z"));

  const before = chatView.renders;
  expect(before).toBeGreaterThan(0);
  flushSync(() => load("Second", "2026-12-17T00:00:01.000Z"));
  flushSync(() => load("Third", "2026-12-17T00:00:02.000Z"));
  expect(readThreadPreviewState(threadRef).sessions["tab-1"]?.navStatus).toMatchObject({
    title: "Third",
  });
  expect(chatView.renders - before).toBe(0);
  resetPreviewStateForTests();
});
