import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { ORCHESTRATION_V2_WS_METHODS } from "@t3tools/contracts/orchestrationV2";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { DraftId, readComposerDraftPrompt, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act, render } from "../../test/render";
import type { PastedKey } from "./chat/PastedSecretChips";
import { clearPendingKeysWhere, usePendingKeys } from "./chat/pendingKeys";

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

class LaunchRefused extends Schema.TaggedError<LaunchRefused>()("LaunchRefused", {}) {}

type UpdateKeys = (change: (current: readonly PastedKey[]) => readonly PastedKey[]) => void;

function PendingKeysOwner(props: { owner: string; ready: (update: UpdateKeys) => void }) {
  const [, update] = usePendingKeys(props.owner, props.owner);
  props.ready(update);
  return null;
}

// Scient routes Send through its own room, steer and model-setup branches; an unsecured pasted
// key must still hold the send there, never go out as text or be dropped with the draft.
it("holds Send while a pasted key waits to be secured, then sends once it is removed", async () => {
  using _environment = installFakeEnvironment([]);
  const launches: unknown[] = [];
  using _launch = answerRpc(ORCHESTRATION_V2_WS_METHODS.launchThread, (input: never) => {
    launches.push(input);
    return Effect.fail(new LaunchRefused());
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const draftId = DraftId.make("draft-pending-keys");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make("thread-pending-keys"),
    });
  using _keys = { [Symbol.dispose]: () => clearPendingKeysWhere(() => true) };
  let updateKeys!: UpdateKeys;
  const router = getRouter(createMemoryHistory({ initialEntries: [`/draft/${draftId}`] }));
  await router.load();
  await using _app = await render(
    <>
      <AppRoot router={router} />
      <PendingKeysOwner
        owner={draftId}
        ready={(update) => {
          updateKeys = update;
        }}
      />
    </>,
    { router: false },
  );
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  await expect.element(page.getByText("render", { exact: true }).first()).toBeVisible();

  await userEvent.click(editor);
  await cdp().send("Input.insertText", { text: "use my token" });
  await act(() =>
    updateKeys(() => [{ id: 1, name: "GITHUB_TOKEN", value: "ghp_secret", text: "ghp_secret" }]),
  );
  await expect.element(page.getByRole("button", { name: "GITHUB_TOKEN" })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Secure key", exact: true })).toBeVisible();

  const sendButton = () =>
    editor.element().closest("form")!.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  expect(sendButton().disabled).toBe(true);
  await userEvent.keyboard("{Enter}");
  // The draft and its pending key stay where they were.
  expect(readComposerDraftPrompt(draftId)).toBe("use my token");
  await expect.element(page.getByRole("button", { name: "GITHUB_TOKEN" })).toBeVisible();

  await act(() => updateKeys(() => []));
  await vi.waitFor(() => expect(sendButton().disabled).toBe(false));
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(launches.length).toBeGreaterThan(0));
  // Only the second Enter launched.
  expect(launches).toHaveLength(1);
});

it("never reveals a second thread's key when navigating with the first key open", async () => {
  const first = threadWithHistory("first-key", 1);
  const second = threadWithHistory("second-key", 1);
  using _environment = installFakeEnvironment([first, second]);
  using _keys = { [Symbol.dispose]: () => clearPendingKeysWhere(() => true) };
  await using app = await openApp(`/${ENVIRONMENT_ID}/${first.id}`);
  for (const thread of [first, second]) {
    const owner = scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
    let setKeys!: UpdateKeys;
    await using _owner = await render(
      <PendingKeysOwner
        owner={owner}
        ready={(update) => {
          setKeys = update;
        }}
      />,
      { router: false },
    );
    const value = `synthetic-${thread.id}`;
    await act(() => setKeys(() => [{ id: 1, name: "TEST_KEY", value, text: value }]));
  }

  const chip = page.getByRole("button", { name: "TEST_KEY", exact: true });
  const reveal = page.getByRole("button", { name: "Show TEST_KEY" });
  await chip.click();
  await reveal.click();
  await expect.element(page.getByText("synthetic-first-key", { exact: true })).toBeVisible();

  // Navigating without an outside click can leave the popover open during the switch.
  let exposed = false;
  const observer = new MutationObserver(() => {
    exposed ||= document.body.textContent?.includes("synthetic-second-key") === true;
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  try {
    await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${second.id}` });
    await expect.element(page.getByText("Answer 0 for second-key.")).toBeVisible();
    expect(exposed).toBe(false);
    await chip.click();
    await expect.element(reveal).toHaveAttribute("aria-pressed", "false");
  } finally {
    observer.disconnect();
  }
});
