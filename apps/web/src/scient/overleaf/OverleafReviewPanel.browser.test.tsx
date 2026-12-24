import { render } from "../../../test/render";
import "../../index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ScientOverleafReview,
  ScientOverleafSyncResult,
} from "@t3tools/contracts/scientOverleaf";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vitest/browser";

import type { ChatComposerHandle } from "~/components/chat/ChatComposer";
import type { ComposerThreadTarget } from "~/composerDraftStore";
import { ComposerHandleContext } from "~/composerHandleContext";

const client = vi.hoisted(() => ({
  readOverleafRemoteState: vi.fn(),
  readOverleafToken: vi.fn(),
  saveOverleafToken: vi.fn(),
  removeOverleafToken: vi.fn(),
  connectOverleaf: vi.fn(),
  syncOverleaf: vi.fn(),
  previewOverleaf: vi.fn(),
  readOverleafDiff: vi.fn(),
  listOverleafConnections: vi.fn(),
  readOverleafStatus: vi.fn(),
  listOverleafKeptCopies: vi.fn(),
  restoreOverleafKeptCopy: vi.fn(),
  disconnectOverleaf: vi.fn(),
  cancelOverleafSync: vi.fn(),
  listOverleafUndoableSends: vi.fn(),
  undoOverleafSend: vi.fn(),
}));
vi.mock("./client", () => ({ ...client, overleafRequestId: () => "request-1" }));
const toasts = vi.hoisted(() => ({ add: vi.fn(() => "toast"), close: vi.fn() }));
vi.mock("~/components/ui/toast", () => ({ toastManager: toasts }));

// The thread the window shows when the sync finishes.
const shown = vi.hoisted(() => ({ thread: null as unknown }));
vi.mock("./overleafThreadTarget", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./overleafThreadTarget")>()),
  useReadShownThread: () => () => shown.thread,
}));

const { useComposerDraftStore } = await import("~/composerDraftStore");
const { sendPreparedComposerMessage } = await import("~/scient/chat/sendPreparedComposerMessage");
const { OverleafReviewPanel } = await import("./OverleafReviewPanel");
const { recordOverleafSync, resetOverleafStoreForTests } = await import("./overleafStore");

const environmentId = EnvironmentId.make("local");
const threadRef = { environmentId, threadId: ThreadId.make("thread-1") };
const ID = "0123456789abcdef01234567";

const connection = {
  connectionId: "c1",
  checkoutRoot: "/work/project",
  folder: "paper",
  projectId: ID,
  branch: "master" as const,
  state: "active" as const,
  completedSyncCount: 2,
  createdAt: "2026-10-24T10:00:00.000Z",
  updatedAt: "2026-10-24T10:00:00.000Z",
  linkedHere: true,
};

function review(overrides: Partial<ScientOverleafReview> = {}): ScientOverleafReview {
  return {
    reviewId: "r1",
    digest: "d1",
    remoteTree: "a".repeat(40),
    upToDate: false,
    needsDecision: true,
    incoming: [{ kind: "modified", path: "refs.bib" }],
    outgoing: [{ kind: "added", path: "figures/plot.pdf" }],
    conflicts: [
      {
        key: "k-main",
        paths: ["main.tex"],
        allowed: ["mine", "theirs", "markers"],
        chosen: null,
      },
      {
        key: "k-intro",
        paths: ["intro.tex"],
        allowed: ["mine", "theirs", "markers"],
        chosen: null,
      },
      // A conflict across several files keeps the engine's two whole-group choices.
      { key: "k-group", paths: ["old.tex", "new.tex"], allowed: ["mine", "theirs"], chosen: null },
    ],
    warnings: [],
    unresolvedMarkers: [],
    heldWithMarked: [],
    released: [],
    collisions: [],
    selectedAdditions: [],
    additions: [],
    localOnly: [],
    ...overrides,
  };
}

const decision: ScientOverleafSyncResult = {
  _tag: "needs-decision",
  retried: false,
  settled: null,
  review: review(),
  activity: [],
  linkedElsewhere: false,
};

const applied: ScientOverleafSyncResult = {
  _tag: "synced",
  settled: null,
  review: review({ needsDecision: false, conflicts: [] }),
  outcome: "attention",
  interrupted: 0,
  markerPaths: ["main.tex", "intro.tex"],
  publication: { _tag: "blocked", reason: "markers" },
  retried: false,
  activity: [],
  linkedElsewhere: false,
};

/** `insertTarget` is the draft the composer edits: the thread's, or a queued edit's. */
function composerStub(insertTarget: ComposerThreadTarget = threadRef) {
  const state = { ready: true, answering: false };
  const sent: string[] = [];
  // Like the composer: the draft that takes an agent request goes to the agent.
  const insertTextAtEnd = vi.fn<ChatComposerHandle["insertTextAtEnd"]>((message, options) => {
    const store = useComposerDraftStore.getState();
    const prompt = store.getComposerDraft(insertTarget)?.prompt ?? "";
    store.setPrompt(insertTarget, prompt ? `${prompt}\n\n${message}` : message);
    if (options?.agentRequest) store.setAgentOnly(insertTarget, true);
    return true;
  });
  const focusAtEnd = vi.fn();
  const sendMessageIfIdle = vi.fn<NonNullable<ChatComposerHandle["sendMessageIfIdle"]>>(
    (target, message) =>
      sendPreparedComposerMessage({
        threadRef: target,
        composerTarget: threadRef,
        ready: state.ready,
        prompt: useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "",
        message,
        insert: insertTextAtEnd,
        submit: () => {
          sent.push(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "");
          useComposerDraftStore.getState().setPrompt(threadRef, "");
        },
      }),
  );
  const ref = {
    current: {
      insertTextAtEnd,
      focusAtEnd,
      sendMessageIfIdle,
      getSendContext: () => ({ answeringPendingUserInput: state.answering }),
    } as unknown as ChatComposerHandle,
  };
  return { ref, insertTextAtEnd, focusAtEnd, sendMessageIfIdle, sent, state };
}

function reset() {
  resetOverleafStoreForTests();
  shown.thread = threadRef;
  useComposerDraftStore.getState().setPrompt(threadRef, "");
  for (const mock of Object.values(client)) mock.mockReset();
  toasts.add.mockClear();
  client.listOverleafConnections.mockResolvedValue({ connections: [connection] });
  client.readOverleafStatus.mockRejectedValue(new Error("not needed"));
  client.syncOverleaf.mockResolvedValue(applied);
}

const panel = (onOpenFile: (path: string) => void = () => {}) => (
  <OverleafReviewPanel
    environmentId={environmentId}
    cwd="/work/project"
    connectionId="c1"
    threadRef={threadRef}
    onOpenFile={onOpenFile}
  />
);

describe("OverleafReviewPanel", () => {
  it("offers four choices per file conflict and two for a group, then syncs again with them", async () => {
    reset();
    recordOverleafSync(environmentId, "c1", decision);
    const composer = composerStub();
    await using _screen = await render(
      <ComposerHandleContext value={composer.ref}>{panel()}</ComposerHandleContext>,
    );
    const main = page.getByRole("group", { name: "Settle main.tex" });
    await expect.element(main).toBeVisible();
    for (const label of ["Keep mine", "Use Overleaf's", "Merge myself", "Ask the agent"]) {
      await expect.element(main.getByRole("button", { name: label })).toBeVisible();
    }
    const group = page.getByRole("group", { name: "Settle old.tex" });
    await expect.element(group.getByRole("button", { name: "Keep mine" })).toBeVisible();
    await expect
      .element(group.getByRole("button", { name: "Merge myself" }))
      .not.toBeInTheDocument();

    const syncAgain = page.getByRole("button", { name: "Sync again" });
    await expect.element(syncAgain).toBeDisabled();
    await main.getByRole("button", { name: "Ask the agent" }).click();
    await page
      .getByRole("group", { name: "Settle intro.tex" })
      .getByRole("button", { name: "Merge myself" })
      .click();
    await expect.element(syncAgain).toBeDisabled();
    await group.getByRole("button", { name: "Use Overleaf's" }).click();
    await syncAgain.click();

    await expect.poll(() => client.syncOverleaf.mock.calls.length).toBe(1);
    // "Ask the agent" writes the marks, like "Merge myself".
    expect(client.syncOverleaf).toHaveBeenCalledWith(environmentId, {
      workspaceRoot: "/work/project",
      connectionId: "c1",
      requestId: "request-1",
      choices: [
        { key: "k-main", choice: "markers" },
        { key: "k-intro", choice: "markers" },
        { key: "k-group", choice: "theirs" },
      ],
      // The choices answer these conflicts as they stood against this Overleaf tree.
      reviewedRemote: "a".repeat(40),
    });
    // The request is sent after the marks are written, without a third Send click.
    await expect.poll(() => composer.sent.length).toBe(1);
    expect(composer.sent[0]).toContain("- paper/main.tex");
    expect(composer.sent[0]).not.toContain("intro.tex");
    expect(composer.sendMessageIfIdle.mock.calls[0]?.[0]).toEqual(threadRef);
    expect(composer.focusAtEnd).not.toHaveBeenCalled();
    // The result replaces the conflicts: marks hold the send back, and says so.
    await expect
      .element(
        page.getByText(
          "Nothing was sent: 2 files still have conflict marks. Settle them and sync again.",
        ),
      )
      .toBeVisible();
  });
});
