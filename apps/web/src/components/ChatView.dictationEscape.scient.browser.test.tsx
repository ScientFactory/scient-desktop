import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openThreadFind, useThreadFindStore } from "./chat/threadFindStore";
import { render } from "../../test/render";

const speech = vi.hoisted(() => ({ cancel: vi.fn() }));

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// The fake server does not offer thread find; this chat offers it as a server that does.
vi.mock("./chat/threadFindStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./chat/threadFindStore")>();
  return {
    ...actual,
    useThreadFindOpen: (thread: Parameters<typeof actual.useThreadFindOpen>[0]) =>
      actual.useThreadFindOpen(thread, true),
  };
});

// The composer's dictation has just failed; Dismiss is what is watched.
vi.mock("../speech/useEnvironmentSpeechInput", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../speech/useEnvironmentSpeechInput")>();
  return {
    ...actual,
    useEnvironmentSpeechInput: (input: Parameters<typeof actual.useEnvironmentSpeechInput>[0]) => ({
      ...actual.useEnvironmentSpeechInput(input),
      state: {
        phase: "error",
        error: "Could not transcribe this recording.",
        errorAction: "retry",
        errorCode: "transcription-failed",
      },
      cancel: speech.cancel,
    }),
  };
});

async function composerWithFailedDictation(route?: string) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-dictation-escape");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-dictation-escape"),
    });
  const router = getRouter(createMemoryHistory({ initialEntries: [route ?? `/draft/${draftId}`] }));
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Retry transcription" })).toBeVisible();
  speech.cancel.mockClear();
  return { app, editor };
}

it("dismisses a failed dictation on Esc in the composer, as the pill's × does", async () => {
  using _environment = installFakeEnvironment([]);
  const { app, editor } = await composerWithFailedDictation();
  await using _app = app;

  await userEvent.click(editor);
  await userEvent.keyboard("{Escape}");

  expect(speech.cancel).toHaveBeenCalledOnce();
});

it("leaves Esc to an open composer menu first", async () => {
  using _environment = installFakeEnvironment([]);
  const { app, editor } = await composerWithFailedDictation();
  await using _app = app;

  await userEvent.click(editor);
  await userEvent.keyboard("/");
  await expect.element(page.getByRole("listbox")).toBeVisible();
  await userEvent.keyboard("{Escape}");

  expect(speech.cancel).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  expect(speech.cancel).toHaveBeenCalledOnce();
});

it("leaves Esc to the thread's open find first", async () => {
  using _environment = installFakeEnvironment([threadWithHistory("dictation-find", 1)]);
  const { app, editor } = await composerWithFailedDictation(`/${ENVIRONMENT_ID}/dictation-find`);
  await using _app = app;
  const threadKey = scopedThreadKey(
    scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("dictation-find")),
  );
  openThreadFind(threadKey);
  await expect.element(page.getByRole("search")).toBeVisible();

  await userEvent.click(editor);
  await userEvent.keyboard("{Escape}");

  expect(useThreadFindStore.getState().threadKey).toBeNull();
  expect(speech.cancel).not.toHaveBeenCalled();
  await userEvent.keyboard("{Escape}");
  expect(speech.cancel).toHaveBeenCalledOnce();
});
