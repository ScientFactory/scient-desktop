import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  NodeId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
} from "@t3tools/contracts/baseSchemas";
import type { BrowserCitation } from "@t3tools/contracts/fileCitations";
import type { PreviewSessionSnapshot } from "@t3tools/contracts/preview";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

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
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { runningThreadKeepAliveAtom } from "~/state/threads";
import {
  ENVIRONMENT_ID,
  emitThreadEvent,
  installFakeEnvironment,
  missThreadEvent,
  publishThreadShells,
  requestedThreadSubscriptions,
  resumeThreadsFromCursor,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { openApp } from "../../test/openApp";
import { act, render } from "../../test/render";
import { readComposerDraftPrompt } from "~/composerDraftStore";
import { formatCitationForComposer } from "~/composer-logic";
import { useRightPanelStore } from "~/rightPanelStore";
import { useCiteInSideChat } from "~/scient/chat/sideChatCitation";
// Hover and hit tests need the real stylesheet.
import "../index.css";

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

async function openReplyThread(thread: FakeThread) {
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    fontSizeInterface: 15,
    fontSizePrompt: 16,
    toolCallVisibility: "showAll",
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  return render(<AppRoot router={router} />, { router: false });
}

const actions = ["Copy message", "Fork conversation from this response", "Reply to this response"];
function expectReachable(row: Element) {
  expect(row.matches(":hover")).toBe(true);
  for (const label of actions) {
    const button = row.querySelector(`button[aria-label="${label}"]`);
    expect(button, label).toBeTruthy();
    const rect = button!.getBoundingClientRect();
    expect(
      document
        .elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)
        ?.closest("button"),
    ).toBe(button);
    expect(getComputedStyle(button!.closest(".transition-opacity")!).opacity).toBe("1");
  }
}

it.each([
  "explicit final",
  "provider completed",
  "lost completion",
  "lost interruption",
  "completion behind the cursor",
])("makes the finished reply actionable without further input (%s)", async (mode) => {
  await page.viewport(1280, 840);
  const done = threadWithHistory("reply-" + mode.replaceAll(" ", "-"), 12);
  const run = done.runs.at(-1)!,
    answer = done.items.at(-1)!;
  if (answer.type !== "assistant_message") throw new Error("Expected a reply");
  const attemptId = RunAttemptId.make("reply-attempt");
  const providerTurnId = ProviderTurnId.make("reply-provider-turn");
  const thread: FakeThread = {
    ...done,
    runs: [
      ...done.runs.slice(0, -1),
      { ...run, activeAttemptId: attemptId, status: "running", completedAt: null },
    ],
    items: [
      ...done.items.slice(0, -1),
      { ...answer, text: "Answer", status: "running", streaming: true, completedAt: null },
    ],
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _resume = resumeThreadsFromCursor();
  using _keepAlive = { [Symbol.dispose]: appAtomRegistry.mount(runningThreadKeepAliveAtom) };
  await using _app = await openReplyThread(thread);
  const row = () => document.querySelector(`[data-message-id="${answer.messageId}"]`)!;
  await expect.element(page.getByText("Answer", { exact: true })).toBeVisible();
  expect(row().querySelector("button")).toBeNull();
  await emitThreadEvent(thread.id, {
    type: "turn-item.updated",
    payload:
      mode === "explicit final"
        ? { ...answer, phase: "final_answer" }
        : { ...answer, providerTurnId },
  });
  await vi.waitFor(() => expect(row()?.textContent).toContain("no longer jumps"));
  await vi.waitFor(() =>
    expect(document.querySelector("[data-timeline-opening-cover]")).toBeNull(),
  );
  const s = document.querySelector(".messages-timeline-scroll")!;
  await vi.waitFor(async () => {
    s.scrollTop = s.scrollHeight;
    const box = row().querySelector(".chat-markdown")!.getBoundingClientRect();
    await cdp().send("Input.dispatchMouseEvent", {
      type: "mouseMoved",
      x: box.x + 60,
      y: box.bottom - 50,
    });
    expect(row().matches(":hover")).toBe(true);
    expect(s.scrollHeight - s.clientHeight - s.scrollTop).toBe(0);
  });
  if (mode !== "explicit final") expect(row().querySelector("button")).toBeNull();
  if (mode === "provider completed") {
    await emitThreadEvent(thread.id, {
      type: "provider-turn.updated",
      payload: {
        id: providerTurnId,
        providerThreadId: ProviderThreadId.make("reply-provider"),
        nodeId: NodeId.make("reply-node"),
        runAttemptId: attemptId,
        nativeTurnRef: null,
        ordinal: 1,
        status: "completed",
        startedAt: run.startedAt,
        completedAt: run.completedAt,
      },
    });
  }
  const passed = mode === "completion behind the cursor";
  const lost = passed || mode.startsWith("lost");
  if (lost) {
    const ended = { ...run, activeAttemptId: attemptId };
    if (mode === "lost interruption") ended.status = "interrupted";
    // An ending behind the cursor is one no resume replays.
    if (!passed) missThreadEvent(thread.id, { type: "run.updated", payload: ended });
    publishThreadShells([{ ...done, runs: [...done.runs.slice(0, -1), ended] }]);
    if (passed)
      await emitThreadEvent(thread.id, {
        type: "turn-item.updated",
        payload: { ...answer, providerTurnId },
      });
  }
  if (mode === "lost interruption") {
    await vi.waitFor(
      () => expect(document.querySelector('[aria-label="Stop generation"]')).toBeNull(),
      { timeout: 8000 },
    );
    expect(row().querySelector('[aria-label="Fork conversation from this response"]')).toBeNull();
  } else {
    await vi.waitFor(() => expectReachable(row()), { timeout: 8000 });
  }
  expect(requestedThreadSubscriptions().filter((id) => id === thread.id)).toHaveLength(
    passed ? 3 : lost ? 2 : 1,
  );
  expect(!!document.querySelector('[aria-label="Stop generation"]')).toBe(!lost);
});

it("recovers again when a retry reuses the run and its ending is missed too", async () => {
  const done = threadWithHistory("reply-retried", 2);
  const run = done.runs.at(-1)!;
  const withRun = (status: typeof run.status): FakeThread => ({
    ...done,
    runs: [
      ...done.runs.slice(0, -1),
      { ...run, status, completedAt: status === "running" ? null : run.completedAt },
    ],
  });
  const thread = withRun("running");
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _resume = resumeThreadsFromCursor();
  using _keepAlive = { [Symbol.dispose]: appAtomRegistry.mount(runningThreadKeepAliveAtom) };
  await using _app = await openReplyThread(thread);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const stop = () => document.querySelector('[aria-label="Stop generation"]');
  await vi.waitFor(() => expect(stop()).toBeTruthy());
  for (const status of ["failed", "completed"] as const) {
    const ended = withRun(status);
    missThreadEvent(thread.id, { type: "run.updated", payload: ended.runs.at(-1)! });
    publishThreadShells([ended]);
    await vi.waitFor(() => expect(stop()).toBeNull(), { timeout: 8000 });
    if (status === "completed") break;
    await emitThreadEvent(thread.id, { type: "run.updated", payload: thread.runs.at(-1)! });
    publishThreadShells([thread]);
    await vi.waitFor(() => expect(stop()).toBeTruthy());
  }
  expect(requestedThreadSubscriptions().filter((id) => id === thread.id)).toHaveLength(3);
});

it("recovers a run whose missed ending shows only once a later run has ended", async () => {
  const done = threadWithHistory("reply-then-queued", 3);
  const later = done.runs.at(-1)!;
  // The chat never learned that the first run ended before the queued one started.
  const thread: FakeThread = {
    ...done,
    runs: done.runs.map((run, index) =>
      index === 0 ? run : { ...run, status: "running", completedAt: null },
    ),
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _resume = resumeThreadsFromCursor();
  using _keepAlive = { [Symbol.dispose]: appAtomRegistry.mount(runningThreadKeepAliveAtom) };
  await using _app = await openReplyThread(thread);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const stop = () => document.querySelector('[aria-label="Stop generation"]');
  await vi.waitFor(() => expect(stop()).toBeTruthy());
  publishThreadShells([done]);
  await emitThreadEvent(thread.id, { type: "run.updated", payload: later });
  await vi.waitFor(() => expect(stop()).toBeNull(), { timeout: 8000 });
  expect(requestedThreadSubscriptions().filter((id) => id === thread.id)).toHaveLength(3);
});

it("recovers when a held message ran after the run whose ending was missed", async () => {
  const done = threadWithHistory("held-then-run", 3);
  const [first, held, sent] = done.runs;
  // The held message started after the later one, so the server moved it behind that run.
  const ended: FakeThread = { ...done, runs: [first!, sent!, { ...held!, ordinal: 4 }] };
  const thread: FakeThread = {
    ...done,
    runs: [
      first!,
      { ...held!, status: "queued", queueHeld: true, startedAt: null, completedAt: null },
      { ...sent!, status: "running", completedAt: null },
    ],
  };
  using _environment = installFakeEnvironment([thread], { acceptCommands: true });
  using _resume = resumeThreadsFromCursor();
  using _keepAlive = { [Symbol.dispose]: appAtomRegistry.mount(runningThreadKeepAliveAtom) };
  await using _app = await openReplyThread(thread);
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  const stop = () => document.querySelector('[aria-label="Stop generation"]');
  await vi.waitFor(() => expect(stop()).toBeTruthy());
  publishThreadShells([ended]);
  await vi.waitFor(() => expect(stop()).toBeNull(), { timeout: 8000 });
  expect(requestedThreadSubscriptions().filter((id) => id === thread.id)).toHaveLength(3);
});

it("offers Scroll to end for covered actions without moving the reader", async () => {
  await page.viewport(1360, 876);
  const thread = threadWithHistory("covered-actions", 9);
  using _environment = installFakeEnvironment([thread]);
  await using _app = await openReplyThread(thread);
  const answer = thread.items.at(-1)!;
  if (answer.type !== "assistant_message") throw new Error("Expected a reply");
  const row = () => document.querySelector(`[data-message-id="${answer.messageId}"]`)!;
  const pill = () => document.querySelector<HTMLButtonElement>("[data-scroll-to-end]");
  await vi.waitFor(() => expect(row()?.querySelector('[aria-label="Copy message"]')).toBeTruthy());
  await vi.waitFor(() =>
    expect(document.querySelector("[data-timeline-opening-cover]")).toBeNull(),
  );
  const viewport = document.querySelector(".messages-timeline-scroll")!;
  const bottom = () => viewport.scrollHeight - viewport.clientHeight;
  await vi.waitFor(() => expect(viewport.scrollTop).toBeCloseTo(bottom(), 0));
  const before = bottom() - 64;
  viewport.scrollTop = before;
  await vi.waitFor(() => expect(pill()).toBeTruthy(), { timeout: 2000 });
  expect(viewport.scrollTop).toBeCloseTo(before, 0);
  // The control stays while the reader scrolls on up, out of the end's allowance.
  let vanished = false;
  const watch = new MutationObserver(() => {
    vanished ||= pill() === null;
  });
  watch.observe(document.body, { childList: true, subtree: true });
  document.addEventListener("pointerdown", () => watch.disconnect(), { capture: true, once: true });
  viewport.scrollTop = before - 240;
  await userEvent.click(pill()!);
  expect(vanished).toBe(false);
  await vi.waitFor(() => expect(pill()).toBeNull());
  const box = row().querySelector(".chat-markdown")!.getBoundingClientRect();
  await cdp().send("Input.dispatchMouseEvent", {
    type: "mouseMoved",
    x: box.x + 50,
    y: box.bottom - 15,
  });
  await vi.waitFor(() => expectReachable(row()));
});

it("inserts waiting quotes together and leaves the next keystroke for the question", async () => {
  await page.viewport(1400, 900);
  const main = threadWithHistory("parent-quote", 1);
  const chat = { ...threadWithHistory("side-quote", 1), sideChatOf: main.id };
  const parent = scopeThreadRef(ENVIRONMENT_ID, main.id);
  const side = scopeThreadRef(ENVIRONMENT_ID, chat.id);
  using _env = installFakeEnvironment([main, chat], { acceptCommands: true });
  await using _app = await openApp(`/${ENVIRONMENT_ID}/${main.id}`);
  await expect.element(page.getByText(`Answer 0 for ${main.id}.`)).toBeVisible();
  const quote: BrowserCitation = {
    ...parent,
    kind: "browser",
    version: 1,
    source: "https://example.org/",
    tabId: "tab",
    title: "Example",
    text: "First passage",
  };
  const second = { ...quote, text: "Second passage", comment: "Check this" };
  function Sender() {
    const send = useCiteInSideChat(parent, async () => {
      await Promise.resolve();
      useRightPanelStore.getState().openThread(parent, side.threadId);
      return true;
    });
    return <button onClick={() => void Promise.all([send(quote), send(second)])}>Quote</button>;
  }
  await using sender = await render(<Sender />, { router: false });
  await act(async () => sender.container.querySelector("button")!.click());
  const editor = page.getByTestId("side-thread-pane").getByTestId("composer-editor");
  const expected =
    formatCitationForComposer(quote) + formatCitationForComposer(second, second.comment);
  await expect.element(editor).toBeVisible();
  await expect.poll(() => readComposerDraftPrompt(side)).toBe(expected);
  await expect.element(editor).toHaveFocus();
  await cdp().send("Input.insertText", { text: "Why?" });
  await expect.poll(() => readComposerDraftPrompt(side)).toBe(expected + "Why?");
});
