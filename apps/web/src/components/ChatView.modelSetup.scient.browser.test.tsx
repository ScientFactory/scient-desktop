import "~/index.css";
import { WS_METHODS } from "@t3tools/contracts/rpc";
import { EnvironmentRpcUnavailableError } from "@t3tools/client-runtime/rpc";

import { createMemoryHistory } from "@tanstack/react-router";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import {
  ORCHESTRATION_V2_WS_METHODS,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import {
  RoomParticipantId,
  ThreadRoomId,
  type ThreadRoom,
} from "@t3tools/contracts/scient/threadRoom";
import { ProviderTurnId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import * as uploads from "~/lib/attachmentUploadQueue";
import { AppRoot } from "~/AppRoot";
import { draftSendState } from "./chat/chatViewSend";
import {
  COMPOSER_DRAFT_STORAGE_KEY,
  flushComposerDraftPersistence,
  DraftId,
  composerTargetKey,
  readComposerDraftPrompt,
  useComposerDraftStore,
} from "~/composerDraftStore";
import type * as ChatComposerModule from "~/components/chat/ChatComposer";
// Loaded here so its slow first transform stays out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { askAgentMessage } from "~/scient/overleaf/overleafModel";
import { readThreadProjection } from "~/state/entities";
import { environmentSession, readEnvironmentScope } from "~/state/session";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  rejectPendingCommand,
  threadWithHistory,
  updateProviders,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";
import {
  readPendingWorkspaceDefault,
  trackPendingDraftCheckout,
} from "~/lib/draftWorkspaceDefaults";

vi.mock("~/lib/attachmentUploadQueue", { spy: true });

function syntheticUploads() {
  const start = vi.mocked(uploads.startAttachmentUpload).mockImplementation(() => {});
  const refresh = vi
    .mocked(uploads.refreshExpiredAttachmentUploads)
    .mockResolvedValue(undefined as never);
  const get = vi.mocked(uploads.getUploadedAttachments).mockImplementation(
    ({ images }) =>
      images.map(({ type, id, name, mimeType, sizeBytes }) => ({
        type,
        id,
        name,
        mimeType,
        sizeBytes,
      })) as never,
  );
  return {
    [Symbol.dispose]: () => {
      for (const spy of [start, refresh, get]) spy.mockRestore();
    },
  };
}

const signedOut = (driver: string, displayName: string, method: string, model: string) => ({
  ...CODEX_PROVIDER,
  instanceId: driver,
  driver,
  displayName,
  status: "error",
  auth: { status: "unauthenticated", required: true },
  message: `${displayName} is signed out.`,
  models: [{ slug: model, name: model, isCustom: false, capabilities: null }],
  connection: { methods: [method], canDisconnect: false, operation: null },
});

const SIGNED_OUT_ANTIGRAVITY = signedOut(
  "antigravity",
  "Antigravity",
  "antigravity_google",
  "gemini-pro",
);

// The socket is the only fake layer.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// The mounted composer's handle, which Overleaf's "Ask the agent" calls.
const composer = vi.hoisted(() => ({
  ref: null as { readonly current: ChatComposerModule.ChatComposerHandle | null } | null,
}));
vi.mock("./chat/ChatComposer", async (importOriginal) => {
  const actual = await importOriginal<typeof ChatComposerModule>();
  const Composer = actual.ChatComposer;
  return {
    ...actual,
    ChatComposer: (props: React.ComponentProps<typeof Composer>) => {
      composer.ref = props.composerRef;
      return <Composer {...props} />;
    },
  };
});

const EMPTY_SCIENT = {
  ...CODEX_PROVIDER,
  instanceId: "scient",
  driver: "scient",
  displayName: "Scient",
  status: "warning",
  auth: { status: "unknown", required: false },
  message: "Scient Agent has no models yet.",
  models: [],
  connection: {
    methods: ["scient_agent_account"],
    canDisconnect: false,
    operation: null,
    accounts: [
      {
        id: "openai",
        name: "OpenAI",
        kind: "account",
        connected: false,
        canDisconnect: false,
      },
    ],
  },
};

const SIGNED_OUT_CODEX = signedOut("codex", "Codex", "codex_browser", "gpt-5.4");

const note = page.getByText("Connect a model to send your message.");
const editor = page.getByTestId("composer-editor");
const sentMessages = () =>
  dispatchedCommands().filter((command) => command.type === "message.dispatch");
const postedRoomMessages = () =>
  dispatchedCommands().filter(
    (command) => command.type === "thread.room" && command.action.type === "post",
  );
const ACTIVE_ROOM: ThreadRoom = {
  id: ThreadRoomId.make("room-setup"),
  host: "env.scient.test",
  createdAt: "2026-11-01T00:00:00.000Z",
  participants: [
    {
      id: RoomParticipantId.make("ann"),
      name: "Ann",
      role: "discuss",
      invitedAt: "2026-11-01T00:00:00.000Z",
      expiresAt: "2099-01-01T00:00:00.000Z",
      joinedAt: "2026-11-01T00:00:00.000Z",
    },
  ],
};

/** The whole app on a thread that uses `instanceId`. */
async function openThread(
  name: string,
  instanceId: string,
  model: string,
  providers: ReadonlyArray<unknown>,
  options: {
    readonly running?: boolean;
    readonly room?: ThreadRoom;
    readonly followUpBehavior?: "queue" | "steer";
    /** Commands the server leaves unanswered until `rejectPendingCommand`. */
    readonly holdCommand?: (command: OrchestrationV2Command) => boolean;
    /** The running turn is compacting the thread, so a follow-up can only queue. */
    readonly compacting?: boolean;
    /** The thread's messages never finish loading. */
    readonly holdThreadLoad?: boolean;
    /** Server settings, such as the default model a new chat starts on. */
    readonly settings?: Record<string, unknown>;
  } = {},
) {
  const asked = threadWithHistory(name, 1);
  // A running `/compact` turn: a follow-up can only queue behind it.
  const history: FakeThread = options.compacting
    ? {
        ...asked,
        items: asked.items.map((item) =>
          item.type === "user_message" ? { ...item, text: "/compact" } : item,
        ),
      }
    : asked;
  const thread = {
    ...history,
    modelSelection: { instanceId: ProviderInstanceId.make(instanceId), model },
    ...(options.room === undefined ? {} : { room: options.room }),
    runs: options.running
      ? [{ ...history.runs[0]!, status: "running" as const, completedAt: null }]
      : history.runs,
  };
  await page.viewport(1280, 800);
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment([thread], {
      acceptCommands: true,
      providers,
      ...(options.holdCommand ? { holdCommand: options.holdCommand } : {}),
      ...(options.settings ? { settings: options.settings } : {}),
    }),
  );
  if (options.holdThreadLoad) {
    stack.use(answerRpc(ORCHESTRATION_V2_WS_METHODS.subscribeThread, () => Stream.never));
  }
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    ...(options.followUpBehavior ? { followUpBehavior: options.followUpBehavior } : {}),
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  if (options.holdThreadLoad) {
    await expect.element(page.getByRole("button", { name: "Messages loading" })).toBeVisible();
  } else {
    await expect.element(page.getByText(`Answer 0 for ${name}.`)).toBeVisible();
  }
  // The app keeps its config subscription between tests, so each test reports its own providers.
  await updateProviders(providers);
  return Object.assign(stack.move(), { router });
}

it("keeps a message that nothing can answer, until it is cleared", async () => {
  await using _app = await openThread("setup-enter", "scient", "", [EMPTY_SCIENT, CODEX_PROVIDER]);
  // Nothing is shown until a message needs it.
  await expect.element(page.getByText("Scient Agent has no models yet.")).not.toBeInTheDocument();
  await expect.element(note).not.toBeInTheDocument();

  await editor.fill("Plan the assay");
  await userEvent.keyboard("{Enter}");
  await expect.element(note).toBeVisible();
  await expect.element(editor).toHaveTextContent("Plan the assay");
  await expect.element(page.getByRole("button", { name: "Connect models" })).toBeVisible();

  // It belongs to that message: a new one starts without it.
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await expect.element(editor).not.toHaveTextContent("Plan the assay");
  await expect.element(note).not.toBeInTheDocument();
  await userEvent.keyboard("Another");
  await expect.element(editor).toHaveTextContent("Another");
  await expect.element(note).not.toBeInTheDocument();
  expect(sentMessages()).toEqual([]);
});

it("keeps the sign-in card open while it signs in, then lets the message send", async () => {
  await using _app = await openThread("setup-codex", "codex", "gpt-5.4", [SIGNED_OUT_CODEX]);
  await editor.fill("Run it");
  await userEvent.keyboard("{Enter}");
  await expect.element(note).toBeVisible();
  await page.getByRole("button", { name: "Sign in to Codex" }).click();
  const card = page.getByRole("dialog");
  await expect.element(card).toBeVisible();

  await updateProviders([
    {
      ...SIGNED_OUT_CODEX,
      connection: {
        ...SIGNED_OUT_CODEX.connection,
        operation: {
          operationId: "sign-in",
          method: "codex_browser",
          status: "waiting_for_browser",
          startedAt: "2026-03-17T19:12:28.000Z",
          finishedAt: null,
          message: "Finish signing in.",
        },
      },
    },
  ]);
  const signingIn = card.getByText("Finish signing in", { exact: true });
  await expect.element(signingIn).toBeVisible();

  await updateProviders([
    {
      ...CODEX_PROVIDER,
      displayName: "Codex",
      connection: { methods: ["codex_browser"], canDisconnect: true, operation: null },
    },
  ]);
  await expect.element(signingIn).not.toBeInTheDocument();
  await expect.element(card).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(card).not.toBeInTheDocument();
  await expect.element(note).not.toBeInTheDocument();

  // Focus is back in the message, ready to send.
  await expect.element(editor).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Run it");
  expect(sentMessages()).toEqual([]);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
});

it("keeps the draft while Codex asks to reconnect after its sign-in expired", async () => {
  const ready = {
    ...CODEX_PROVIDER,
    displayName: "Codex",
    connection: { methods: ["codex_browser"], canDisconnect: true, operation: null },
  };
  await using _app = await openThread("reconnect-codex", "codex", "gpt-5.4", [ready]);
  await editor.fill("Summarize the results");

  // A turn proved the sign-in expired: the server marks Codex signed out until it is verified.
  await updateProviders([
    {
      ...ready,
      status: "warning",
      auth: { status: "unauthenticated", required: true },
      message: "Codex sign-in expired. Sign in again.",
      connection: { ...ready.connection, canDisconnect: false },
    },
  ]);
  const reconnect = page.getByRole("button", { name: "Reconnect Codex" });
  await expect.element(reconnect).toBeVisible();
  await expect.element(editor).toHaveTextContent("Summarize the results");

  // Signing in again brings the controls back with the same draft, ready to send.
  await updateProviders([ready]);
  await expect.element(reconnect).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Summarize the results");
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
});

it("does not stop a message to a thread that is running", async () => {
  // Its provider is answering, whatever the last sign-in check said.
  const providers = [SIGNED_OUT_CODEX];
  await using _app = await openThread("setup-running", "codex", "gpt-5.4", providers, {
    running: true,
  });
  await editor.fill("Also check the controls");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  await expect.element(note).not.toBeInTheDocument();
});

it("still posts to people in a shared thread, and asks for a model when sent to the agent", async () => {
  await using _app = await openThread("setup-room", "scient", "", [], {
    room: ACTIVE_ROOM,
  });
  await editor.fill("Check lane 2 before running");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(postedRoomMessages()).toHaveLength(1));
  await expect.element(note).not.toBeInTheDocument();
  expect(sentMessages()).toEqual([]);

  // Turning on "Send straight to the agent" routes the message to a model, so setup appears.
  const straightToAgent = page.getByRole("button", { name: "Send straight to the agent" });
  await straightToAgent.click();
  await editor.fill("Plan the assay");
  await userEvent.keyboard("{Enter}");
  await expect.element(note).toBeVisible();
  await expect.element(editor).toHaveTextContent("Plan the assay");
  expect(postedRoomMessages()).toHaveLength(1);
  expect(sentMessages()).toEqual([]);

  // Switching back to people clears the setup note and posts the kept draft to the room.
  await straightToAgent.click();
  await expect.element(note).not.toBeInTheDocument();
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(postedRoomMessages()).toHaveLength(2));
  expect(sentMessages()).toEqual([]);
});

it("keeps Ask the agent's recipient when someone joins the room before the retry", async () => {
  const name = "setup-ask-join";
  await using _app = await openThread(name, "codex", "gpt-5.4", [SIGNED_OUT_CODEX]);
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(name));
  const request = askAgentMessage(["main.tex"]);
  // Nobody is in the room: Ask the agent keeps its draft for setup.
  expect(composer.ref?.current?.sendMessageIfIdle?.(threadRef, request)).toBe(true);
  await expect.element(note).toBeVisible();
  await vi.waitFor(() => expect(editor.element().textContent).toContain("main.tex"));

  // A collaborator joins while the draft waits.
  const thread = readThreadProjection(threadRef)!.projection.thread;
  await emitThreadEvent(thread.id, {
    type: "thread.metadata-updated",
    payload: { ...thread, room: ACTIVE_ROOM },
  });
  await expect
    .element(page.getByRole("button", { name: "Send straight to the agent" }))
    .toBeVisible();
  await expect.element(note).toBeVisible();

  // A model connects, and the ordinary retry still goes to the agent only.
  await updateProviders([CODEX_PROVIDER]);
  await expect.element(note).not.toBeInTheDocument();
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages().length + postedRoomMessages().length).toBe(1));
  expect({ sent: sentMessages().length, posted: postedRoomMessages().length }).toEqual({
    sent: 1,
    posted: 0,
  });
});

it.each(["rejected", undefined] as const)(
  "keeps Ask the agent's recipient when the server refuses its send (%s)",
  async (disposition) => {
    const name = "setup-ask-rejected";
    let held = 0;
    await using _app = await openThread(name, "codex", "gpt-5.4", [SIGNED_OUT_CODEX], {
      room: ACTIVE_ROOM,
      holdCommand: (command) => command.type === "message.dispatch" && held++ === 0,
    });
    const threadRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(name));
    expect(
      composer.ref?.current?.sendMessageIfIdle?.(threadRef, askAgentMessage(["private.tex"])),
    ).toBe(true);
    await expect.element(note).toBeVisible();
    await updateProviders([CODEX_PROVIDER]);
    await expect.element(note).not.toBeInTheDocument();
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));

    // The server refuses it; the request comes back to the composer, still for the agent.
    await rejectPendingCommand("The provider is busy.", disposition);
    await vi.waitFor(() => expect(document.body.textContent).toContain("The provider is busy."));
    await vi.waitFor(() => expect(editor.element().textContent).toContain("private.tex"));
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sentMessages().length + postedRoomMessages().length).toBe(2));
    expect(sentMessages()[1]!.commandId === sentMessages()[0]!.commandId).toBe(!disposition);
    expect({ sent: sentMessages().length, posted: postedRoomMessages().length }).toEqual({
      sent: 2,
      posted: 0,
    });
  },
);

function loseFirstReceipt(failRetry = false) {
  const retryReply = Promise.withResolvers<void>();
  const commands: OrchestrationV2Command[] = [];
  const reply = Promise.withResolvers<void>();
  const transport = answerRpc(
    ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
    (command: OrchestrationV2Command) => {
      if (command.type !== "message.dispatch") return Effect.succeed({ sequence: 1 });
      commands.push(command);
      if (failRetry && commands.length === 2)
        return Effect.promise(() => retryReply.promise).pipe(
          Effect.andThen(
            Effect.fail(
              new EnvironmentRpcUnavailableError({
                environmentId: ENVIRONMENT_ID,
                message: "Retry could not connect.",
              }),
            ),
          ),
        );
      if (commands.length > 1) return Effect.succeed({ sequence: 2 });
      return Effect.promise(() => reply.promise).pipe(
        Effect.andThen(
          Effect.fail(
            new EnvironmentRpcUnavailableError({
              environmentId: ENVIRONMENT_ID,
              outcomeUnknown: true,
              message: "The host did not confirm the message within 60 seconds.",
            }),
          ),
        ),
      );
    },
  );
  return { commands, reply, retryReply, [Symbol.dispose]: () => transport[Symbol.dispose]() };
}

it("reconciles a send when the thread catches up after the timeout without losing later typing", async () => {
  const name = "Lab notes";
  await using _app = await openThread(name, "codex", "gpt-5.4", [CODEX_PROVIDER]);
  const thread = threadWithHistory(name, 2);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const journal = `scient-queue-submission:${composerTargetKey(ref)}`;
  using transport = loseFirstReceipt();
  const { commands, reply } = transport;
  await editor.fill("Summarize the observations");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(commands).toHaveLength(1));
  const command = commands[0]!;
  if (command.type !== "message.dispatch") throw new Error("Expected a message");
  await editor.fill("Compare the samples next");
  reply.resolve();
  await vi.waitFor(() =>
    expect(draftSendState(scopedThreadKey(ref)).sendInFlight.current).toBe(false),
  );
  const notice = page.getByText("Delivery unconfirmed", { exact: true });
  await expect.element(notice).toBeVisible();
  await expect.element(page.getByText("Message not sent", { exact: true })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Restore draft", exact: true }).click();
  await expect.element(editor).toHaveTextContent("Compare the samples next");
  expect(localStorage.getItem(journal)).toContain(command.messageId);
  await emitThreadEvent(thread.id, {
    type: "run.created",
    payload: {
      ...thread.runs[1]!,
      status: "running",
      completedAt: null,
      userMessageId: command.messageId,
    },
  });
  await vi.waitFor(() => expect(localStorage.getItem(journal)).toBeNull());
  await expect.element(notice).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("Compare the samples next");
  expect(commands).toHaveLength(1);
});

it.each([
  "untouched",
  "edited",
  "retried",
  "dismissed",
  "rehydrated",
  "manual",
  "failed retry",
  "image",
  "file",
  "image retry",
  "file retry",
  "file reloaded retry",
  "file inline reloaded retry",
  "image reloaded retry",
  "newer draft during failed retry",
] as const)("handles a late steer after restoring a draft (%s)", async (state) => {
  const name = `steering-${state}`;
  await using _app = await openThread(name, "codex", "gpt-5.4", [CODEX_PROVIDER], {
    running: true,
    followUpBehavior: "steer",
  });
  const thread = threadWithHistory(name, 2);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const journal = `scient-queue-submission:${composerTargetKey(ref)}`;
  using transport = loseFirstReceipt(state.endsWith("failed retry"));
  const withImage = state.startsWith("image");
  const withFile = state.startsWith("file");
  using _uploads = withImage || withFile ? syntheticUploads() : undefined;
  const { commands, reply } = transport;
  const text = "Check the sample size";
  const send = async () => {
    await editor.click();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(draftSendState(scopedThreadKey(ref)).sendInFlight.current).toBe(false),
    );
  };
  await editor.fill(text);
  if (withImage || withFile) {
    const file = new File(["AAA"], withImage ? "chart.png" : "notes.txt", {
      type: withImage ? "image/png" : "text/plain",
    });
    const attachment = {
      id: "attachment-1",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    };
    const store = useComposerDraftStore.getState();
    if (withImage)
      store.addImage(ref, { ...attachment, type: "image", previewUrl: URL.createObjectURL(file) });
    else
      store.addFiles(ref, [{ ...attachment, type: "file" }], {
        appendReference: state.includes("inline"),
      });
    await vi.waitFor(() =>
      expect(composer.ref?.current?.getSendContext()[withImage ? "images" : "files"]).toHaveLength(
        1,
      ),
    );
  }
  const sending = send();
  await vi.waitFor(() => expect(commands).toHaveLength(1));
  if (state === "manual") await editor.fill("Draft in progress");
  reply.resolve();
  await sending;
  await expect.element(page.getByText("Delivery unconfirmed", { exact: true })).toBeVisible();
  if (state === "manual") {
    await expect.element(editor).toHaveTextContent("Draft in progress");
    await editor.click();
    await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
    await vi.waitFor(() => expect(readComposerDraftPrompt(ref)).toBe(""));
    await page.getByRole("button", { name: "Restore draft", exact: true }).click({ timeout: 5000 });
  }
  await expect
    .element(editor)
    .toHaveTextContent(state.includes("inline") ? `${text} notes.txt` : text);
  expect(commands).toHaveLength(1);
  const first = commands[0]!;
  if (first.type !== "message.dispatch") throw new Error("Expected dispatch");
  expect(first.deliveryIntent).toBe("steer");
  expect(localStorage.getItem(COMPOSER_DRAFT_STORAGE_KEY)).toContain(first.messageId);
  if (state === "dismissed" || state === "rehydrated") {
    await page.getByRole("button", { name: "Dismiss notification" }).click();
    await expect
      .element(page.getByText("Delivery unconfirmed", { exact: true }))
      .not.toBeInTheDocument();
    if (state === "rehydrated") await useComposerDraftStore.persist.rehydrate();
  }
  if (withImage) {
    expect(first.attachments).toHaveLength(1);
    await vi.waitFor(() =>
      expect(
        useComposerDraftStore.getState().getComposerDraft(ref)?.persistedAttachments,
      ).toHaveLength(1),
    );
  }
  if (withFile) {
    expect(first.attachments).toHaveLength(1);
    useComposerDraftStore
      .getState()
      .setFileUpload(ref, "attachment-1", ENVIRONMENT_ID, "attachment-1");
  }
  if (state.includes("reloaded")) {
    flushComposerDraftPersistence();
    await useComposerDraftStore.persist.rehydrate();
    if (withFile)
      await vi.waitFor(() =>
        expect(composer.ref?.current?.getSendContext().files[0]?.file).toBeNull(),
      );
  }
  const retry = state === "retried" || state.endsWith(" retry");
  if (retry) {
    if (state !== "retried") {
      await emitThreadEvent(thread.id, { type: "run.updated", payload: thread.runs[0]! });
      await vi.waitFor(() =>
        expect(readThreadProjection(ref)?.projection.runs[0]?.completedAt).not.toBeNull(),
      );
    }
    const retrying = send();
    if (state === "newer draft during failed retry") {
      await vi.waitFor(() => expect(commands).toHaveLength(2));
      await editor.fill("A different question");
    }
    transport.retryReply.resolve();
    await retrying;
    expect(commands[1]).toMatchObject({
      text: first.text,
      commandId: first.commandId,
      messageId: first.messageId,
      deliveryIntent: "steer",
    });
  }
  if (state === "newer draft during failed retry") {
    await expect
      .element(page.getByText("Message not sent", { exact: true }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText("Delivery unconfirmed", { exact: true })).toBeVisible();
  }
  if (state === "failed retry") {
    await expect.element(editor).toHaveTextContent(text);
    expect(useComposerDraftStore.getState().getComposerDraft(ref)?.unconfirmedSend?.messageId).toBe(
      first.messageId,
    );
  }
  if (state === "edited") await editor.fill("A different question");
  const item = thread.items[2]!;
  if (item.type !== "user_message") throw new Error("Expected user message");
  await emitThreadEvent(thread.id, {
    type: "turn-item.updated",
    payload: {
      ...item,
      runId: thread.runs[0]!.id,
      messageId: first.messageId,
      providerTurnId: ProviderTurnId.make("synthetic-turn"),
      inputIntent: "steer",
      text,
    },
  });
  await vi.waitFor(() => expect(localStorage.getItem(journal)).toBeNull());
  await vi.waitFor(() =>
    expect(editor.element().textContent).toBe(
      state === "edited" || state === "newer draft during failed retry"
        ? "A different question"
        : "",
    ),
  );
  expect(commands).toHaveLength(retry ? 2 : 1);
  if (state === "untouched" || state === "dismissed" || state === "rehydrated") {
    await editor.fill(text);
    await send();
    expect(commands).toHaveLength(2);
    expect(commands[1]?.commandId).not.toBe(first.commandId);
  }
});

it.each(["unchanged", "undone", "changed"] as const)(
  "verifies the persisted upload before retrying a reloaded file draft (%s)",
  async (edit) => {
    const name = `file-upload-retry-${edit}`;
    await using _app = await openThread(name, "codex", "gpt-5.4", [CODEX_PROVIDER], {
      running: true,
      followUpBehavior: "steer",
    });
    const ref = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(name));
    using transport = loseFirstReceipt();
    const verified = vi.fn(() =>
      Effect.succeed({
        relativeUrl: "/api/assets/test/notes.txt",
        expiresAt: Date.now() + 60000,
      }),
    );
    using _verify = answerRpc(WS_METHODS.assetsCreateUrl, verified);
    using _remove = answerRpc(WS_METHODS.attachmentsDelete, () => Effect.void);
    const text = "Check the sample size";
    await editor.fill(text);
    const file = new File(["AAA"], "notes.txt", { type: "text/plain" });
    // Start after the bytes have arrived. Use the real queue for the send and reload.
    uploads.useAttachmentUploadStore.setState({
      uploadsByImageId: {
        [name]: { status: "ready", environmentId: ENVIRONMENT_ID, attachmentId: "saved-file" },
      },
    });
    useComposerDraftStore.getState().addFiles(
      ref,
      [
        {
          type: "file",
          id: name,
          name: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          file,
        },
      ],
      { appendReference: true },
    );
    await vi.waitFor(() => expect(composer.ref?.current?.getSendContext().files).toHaveLength(1));
    await editor.click();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(transport.commands).toHaveLength(1));
    transport.reply.resolve();
    await expect.element(page.getByText("Delivery unconfirmed", { exact: true })).toBeVisible();
    const first = transport.commands[0]!;
    if (first.type !== "message.dispatch") throw new Error("Expected dispatch");
    expect(first.attachments?.[0]?.id).toBe("saved-file");
    await vi.waitFor(() =>
      expect(
        useComposerDraftStore.getState().getComposerDraft(ref)?.files[0]?.uploadedAttachmentId,
      ).toBe("saved-file"),
    );
    flushComposerDraftPersistence();
    verified.mockClear();
    uploads.useAttachmentUploadStore.setState({ uploadsByImageId: {} });
    await useComposerDraftStore.persist.rehydrate();
    await vi.waitFor(() =>
      expect(composer.ref?.current?.getSendContext().files[0]?.file).toBeNull(),
    );
    await editor.click();
    const restored = readComposerDraftPrompt(ref);
    await userEvent.keyboard("{Home}");
    if (edit === "changed") await userEvent.keyboard("Please ");
    if (edit === "undone") {
      await userEvent.keyboard("x{Backspace}");
      expect(readComposerDraftPrompt(ref)).toBe(restored);
      expect(
        useComposerDraftStore.getState().getComposerDraft(ref)?.unconfirmedSend,
      ).toBeUndefined();
    }
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(transport.commands).toHaveLength(2));
    expect(verified).toHaveBeenCalled();
    if (edit === "changed") {
      expect(transport.commands[1]?.commandId).not.toBe(first.commandId);
      expect(transport.commands[1]).toMatchObject({
        text: `Please ${first.text}`,
        attachments: first.attachments,
      });
      return;
    }
    expect(transport.commands[1]).toMatchObject({
      text: first.text,
      commandId: first.commandId,
      messageId: first.messageId,
      deliveryIntent: "steer",
      attachments: first.attachments,
    });
  },
);

it("keeps an ordinary retry on plain Enter when a new run now defaults to steer", async () => {
  const name = "ordinary-retry";
  await using _app = await openThread(name, "codex", "gpt-5.4", [CODEX_PROVIDER], {
    followUpBehavior: "steer",
  });
  using transport = loseFirstReceipt();
  const thread = threadWithHistory(name, 2);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  await editor.fill("Check the sample size");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(transport.commands).toHaveLength(1));
  transport.reply.resolve();
  await expect.element(page.getByText("Delivery unconfirmed", { exact: true })).toBeVisible();
  await emitThreadEvent(thread.id, {
    type: "run.created",
    payload: { ...thread.runs[1]!, status: "running", completedAt: null },
  });
  await vi.waitFor(() =>
    expect(readThreadProjection(ref)?.projection.runs.at(-1)?.status).toBe("running"),
  );
  await editor.click();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(draftSendState(scopedThreadKey(ref)).sendInFlight.current).toBe(false),
  );
  const first = transport.commands[0]!;
  if (first.type !== "message.dispatch") throw new Error("Expected dispatch");
  expect(first.deliveryIntent).not.toBe("steer");
  expect(transport.commands[1]).toMatchObject({
    commandId: first.commandId,
    messageId: first.messageId,
    deliveryIntent: first.deliveryIntent,
  });
});

it.each(["running", "ended"] as const)(
  "keeps a retried prompt out of the composer when its %s run arrives but its receipt fails",
  async (state) => {
    const name = `setup-missing-receipt-${state}`;
    await using _app = await openThread(name, "codex", "gpt-5.4", [SIGNED_OUT_CODEX], {
      holdCommand: (command) => command.type === "message.dispatch",
    });
    const thread = threadWithHistory(name, 2);
    const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
    await editor.fill("Review the results");
    await userEvent.keyboard("{Enter}");
    await expect.element(note).toBeVisible();
    await updateProviders([CODEX_PROVIDER]);
    await expect.element(note).not.toBeInTheDocument();
    await userEvent.click(editor);
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
    const userMessageId = sentMessages()[0]!.messageId;
    const run =
      state === "running"
        ? { ...thread.runs[1]!, status: "running" as const, completedAt: null, userMessageId }
        : { ...thread.runs[1]!, userMessageId };
    const journal = `scient-queue-submission:${composerTargetKey(ref)}`;
    expect(localStorage.getItem(journal)).toContain(run.userMessageId);
    await emitThreadEvent(thread.id, { type: "run.created", payload: run });
    await vi.waitFor(() =>
      expect(readThreadProjection(ref)?.projection.runs.at(-1)?.userMessageId).toBe(
        run.userMessageId,
      ),
    );
    const sending = draftSendState(scopedThreadKey(ref)).sendInFlight;
    if (state === "running") {
      expect(sending.current).toBe(true);
    } else {
      // An ended run proves the host took the message, so the send settles before its receipt.
      await vi.waitFor(() => expect(sending.current).toBe(false));
      expect(localStorage.getItem(journal)).toBeNull();
    }
    const error = "The host did not confirm the message.";
    await rejectPendingCommand(error);
    await vi.waitFor(() => expect(sending.current).toBe(false));
    expect(localStorage.getItem(journal)).toBeNull();
    await expect.element(page.getByText(error)).not.toBeInTheDocument();
    expect(readComposerDraftPrompt(ref)).toBe("");
    expect(editor.element().textContent).toBe("");
    expect(sentMessages()).toHaveLength(1);
  },
);

it("queues a Steer follow-up to the agent while the thread compacts, never to the room", async () => {
  await using _app = await openThread(
    "setup-room-compacting",
    "codex",
    "gpt-5.4",
    [CODEX_PROVIDER],
    {
      running: true,
      room: ACTIVE_ROOM,
      followUpBehavior: "steer",
      compacting: true,
    },
  );
  await editor.fill("Follow up on compaction");
  // The button names the agent's queue, not the room.
  await expect.element(page.getByRole("button", { name: "Queue message" })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages().length + postedRoomMessages().length).toBe(1));
  expect(postedRoomMessages()).toEqual([]);
  expect(sentMessages()[0]?.dispatchMode.type).toBe("queue_after_active");
});

it("keeps room Send enabled on a running thread with signed-out Antigravity", async () => {
  await using _app = await openThread(
    "setup-room-antigravity",
    "antigravity",
    "gemini-pro",
    [SIGNED_OUT_ANTIGRAVITY],
    {
      running: true,
      room: ACTIVE_ROOM,
      followUpBehavior: "queue",
    },
  );
  await editor.fill("Room note while running");
  const roomButton = page.getByRole("button", { name: "Send to room" });
  await expect.element(roomButton).toBeEnabled();
  // The modifier sends to the signed-out agent instead, so Send is off and names why.
  await userEvent.keyboard("{ControlOrMeta>}");
  await expect.element(roomButton).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(document.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true),
  );
  await userEvent.keyboard("{/ControlOrMeta}");
  await expect.element(roomButton).toBeEnabled();
  await roomButton.click();
  await vi.waitFor(() => expect(postedRoomMessages()).toHaveLength(1));
  expect(sentMessages()).toEqual([]);
});

it("opens a bare /side without a model, and keeps /side with a prompt for setup", async () => {
  await using _app = await openThread("setup-side", "scient", "", [EMPTY_SCIENT, CODEX_PROVIDER]);
  await userEvent.click(editor);
  await userEvent.keyboard("/side why?{Enter}");
  await expect.element(note).toBeVisible();
  await expect.element(editor).toHaveTextContent("/side why?");
  expect(sentMessages()).toEqual([]);

  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  await expect.element(note).not.toBeInTheDocument();
  await userEvent.keyboard("/side ");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() =>
    expect(
      dispatchedCommands().filter((command) => command.type === "thread.fork" && command.sideChat),
    ).toHaveLength(1),
  );
  await expect.element(note).not.toBeInTheDocument();
});

it("keeps the Goal chip when a pending draft checkout resolves into model setup", async () => {
  const provider = {
    ...SIGNED_OUT_CODEX,
    slashCommands: [{ name: "goal", description: "Set a goal" }],
  };
  await using app = await openThread("checkout-initial", "codex", "gpt-5.4", [provider]);
  const draftId = DraftId.make("goal-checkout-draft");
  const project = scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID);
  const drafts = useComposerDraftStore.getState();
  drafts.setProjectDraftThreadId(project, draftId, { threadId: ThreadId.make("goal-checkout") });
  drafts.setModelSelection(
    draftId,
    { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    { explicit: true },
  );
  await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
  await expect.element(editor).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("/goal");
  await page.getByRole("option", { name: /^\/goal/ }).click();
  const chip = page.getByRole("button", { name: /your next message is sent as a goal/i });
  await expect.element(chip).toBeVisible();
  await editor.fill("Check the controls");

  const checkout = Promise.withResolvers<boolean>();
  trackPendingDraftCheckout(draftId, project, checkout.promise);
  try {
    await userEvent.keyboard("{Enter}");
    expect(readPendingWorkspaceDefault(draftId)).not.toBeNull();
    expect(note.all()).toHaveLength(0);
  } finally {
    checkout.resolve(true);
  }
  await expect.element(note).toBeVisible();
  expect(editor.element().textContent).toBe("Check the controls");
  expect(chip.all()).toHaveLength(1);
  expect(sentMessages()).toEqual([]);
});

/** Sends "Plan the assay" from a new chat that starts on the default model, Codex. */
async function sendFromNewChat(name: string, codex: Record<string, unknown>) {
  const app = await openThread(
    `${name}-initial`,
    "claudeAgent",
    "claude-opus-4-6",
    [codex, CLAUDE_PROVIDER],
    { settings: { defaultModelSelection: { instanceId: "codex", model: "gpt-5.4" } } },
  );
  // A new chat's first message starts its thread; the launch is left unanswered.
  const launches: OrchestrationV2ThreadLaunchInput[] = [];
  app.use(
    answerRpc(
      ORCHESTRATION_V2_WS_METHODS.launchThread,
      (input: OrchestrationV2ThreadLaunchInput) => {
        launches.push(input);
        return Effect.never;
      },
    ),
  );
  const draftId = DraftId.make(`${name}-draft`);
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
      threadId: ThreadId.make(name),
    });
  await app.router.navigate({ to: "/draft/$draftId", params: { draftId } });
  // Codex is not ready, so the composer asks which AI to use instead of naming a model.
  await expect
    .element(page.getByRole("button", { name: "Choose and connect your AI" }))
    .toBeVisible();
  const commandsBefore = dispatchedCommands().length;
  await editor.fill("Plan the assay");
  await userEvent.keyboard("{Enter}");
  return Object.assign(app, { launches, commandsBefore });
}

// A checked Codex whose managed runtime is missing.
const MISSING_CODEX = {
  ...CODEX_PROVIDER,
  displayName: "Codex",
  installed: false,
  version: null,
  status: "warning",
  auth: { status: "unauthenticated" },
  message: "Set up Codex to get started.",
  models: [],
  setup: { canAuthenticate: true, canInstall: true },
  connection: {
    methods: ["codex_browser", "codex_device_code"],
    canDisconnect: false,
    operation: null,
  },
};

// A check that cannot find the executable fails with the sign-in unknown.
const MISSING_CLAUDE = {
  ...CLAUDE_PROVIDER,
  displayName: "Claude",
  installed: false,
  version: null,
  status: "error",
  auth: { status: "unknown" },
  message: "Claude Agent CLI (`claude`) was not found on PATH.",
  connection: {
    methods: ["claude_subscription", "claude_console"],
    canDisconnect: false,
    operation: null,
    checkFailure: "start_failed",
  },
};
const MISSING_SCIENT = {
  ...EMPTY_SCIENT,
  installed: false,
  version: null,
  status: "error",
  auth: { status: "unknown" },
  message: "Scient Agent is not installed or its executable could not be found.",
  connection: { methods: [], canDisconnect: false, operation: null, checkFailure: "start_failed" },
};

it.each([
  ["Claude", "missing-claude", "claudeAgent", "claude-opus-4-6", MISSING_CLAUDE],
  ["Scient Agent", "missing-scient", "scient", "", MISSING_SCIENT],
] as const)(
  "keeps the draft and offers setup when %s's executable is missing",
  async (_agent, name, instanceId, model, provider) => {
    await using _app = await openThread(name, instanceId, model, [provider, CODEX_PROVIDER]);
    await editor.fill("Plan the assay");
    await userEvent.keyboard("{Enter}");
    await expect.element(note).toBeVisible();
    await expect.element(editor).toHaveTextContent("Plan the assay");
    expect(sentMessages()).toEqual([]);

    // Installing comes before any sign-in: the note opens the provider picker.
    await expect.element(page.getByRole("button", { name: /^Sign in/ })).not.toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Connect models" }))
      .not.toBeInTheDocument();
    await page.getByRole("button", { name: "Choose your AI", exact: true }).click();
    await expect.element(page.getByRole("heading", { name: "Choose your provider" })).toBeVisible();
    expect(sentMessages()).toEqual([]);
  },
);

// Until this launch's check finishes, the server reports the last launch's result. The agent may
// have been installed since.
it("still sends to the default agent that an earlier launch found not installed", async () => {
  await using app = await sendFromNewChat("cached-missing-codex", {
    ...MISSING_CODEX,
    statusFromCache: true,
  });
  await vi.waitFor(() => expect(app.launches).toHaveLength(1));
  expect(app.launches[0]?.modelSelection).toMatchObject({ instanceId: "codex", model: "gpt-5.4" });
  await expect.element(note).not.toBeInTheDocument();
});

it("Undo stops at Send and Up Arrow recalls the sent message", async () => {
  const name = "history";
  await using _app = await openThread(name, "codex", "gpt-5.4", [CODEX_PROVIDER]);
  const thread = threadWithHistory(name, 2);
  const ref = scopeThreadRef(ENVIRONMENT_ID, thread.id);
  const text = "Summarize these results";
  const undo = "{ControlOrMeta>}z{/ControlOrMeta}";
  await userEvent.click(editor);
  await userEvent.keyboard(text);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  const messageId = sentMessages()[0]!.messageId;
  const item = thread.items[2]!;
  if (item.type !== "user_message") throw new Error("Expected a user prompt");
  await emitThreadEvent(thread.id, {
    type: "run.created",
    payload: { ...thread.runs[1]!, userMessageId: messageId },
  });
  await emitThreadEvent(thread.id, {
    type: "turn-item.updated",
    payload: { ...item, messageId, text },
  });
  await emitThreadEvent(thread.id, { type: "turn-item.updated", payload: thread.items[3]! });
  await expect.element(page.getByText(`Answer 1 for ${name}.`)).toBeVisible();
  expect(editor.element().textContent).toBe("");
  await userEvent.keyboard(undo);
  expect(readComposerDraftPrompt(ref)).toBe("");
  expect(editor.element().textContent).toBe("");
  await userEvent.keyboard("Next");
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{Backspace}");
  expect(editor.element().textContent).toBe("");
  await userEvent.keyboard(undo);
  expect(editor.element().textContent).toBe("Next");
  await userEvent.keyboard(undo);
  await userEvent.keyboard(undo);
  expect(editor.element().textContent).toBe("");
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}z{/Shift}{/ControlOrMeta}");
  expect(editor.element().textContent).toBe("Next");
  await userEvent.keyboard(undo);
  await userEvent.keyboard("{ArrowUp}");
  expect(editor.element().textContent).toBe(text);
  expect(sentMessages()).toHaveLength(1);
});

const canOperate = () => readEnvironmentScope(ENVIRONMENT_ID, AuthOrchestrationOperateScope);
const rereadSession = () =>
  appAtomRegistry.refresh(environmentSession.sessionStateAtom(ENVIRONMENT_ID));

/** The open notice for a send that could not start, as "title: reason". */
const sendBlockedNotice = () =>
  [...document.querySelectorAll('[data-slot="toast"]')]
    .map(
      (toast) =>
        `${toast.querySelector('[data-slot="toast-title"]')?.textContent ?? ""}: ${
          toast.querySelector('[data-slot="toast-description"]')?.textContent ?? ""
        }`,
    )
    .find((notice) => notice.startsWith("Can't send yet")) ?? null;

/** Answers session re-reads with `respond` during `run`, then reads the granted session again. */
async function withSessionReads(respond: () => Promise<Response>, run: () => Promise<void>) {
  const installedFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    return url.pathname === "/api/auth/session" ? respond() : installedFetch(input, init);
  };
  try {
    rereadSession();
    await run();
  } finally {
    globalThis.fetch = installedFetch;
    // The session atom outlives the test; leave it granted for the next one.
    rereadSession();
    await vi.waitFor(() => expect(canOperate()).toBe(true));
  }
}

it("sends on Enter after a session re-read fails on the network", async () => {
  await using _app = await openThread("enter-session-blip", "claudeAgent", "claude-opus-4-6", [
    CLAUDE_PROVIDER,
  ]);
  await vi.waitFor(() => expect(canOperate()).toBe(true));
  await withSessionReads(
    async () => {
      throw new TypeError("Failed to fetch");
    },
    async () => {
      await vi.waitFor(() =>
        expect(appAtomRegistry.get(environmentSession.sessionStateAtom(ENVIRONMENT_ID))._tag).toBe(
          "Failure",
        ),
      );
      // The host granted operate before the blip; a read that failed is not the host saying no.
      await editor.fill("Summarize the results");
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
    },
  );
});

it("stops sends when the host rejects the session, and says why on Enter", async () => {
  await using _app = await openThread("enter-session-rejected", "claudeAgent", "claude-opus-4-6", [
    CLAUDE_PROVIDER,
  ]);
  await vi.waitFor(() => expect(canOperate()).toBe(true));
  await withSessionReads(
    async () => Response.json({ error: "Unauthorized" }, { status: 401 }),
    async () => {
      await vi.waitFor(() => expect(canOperate()).toBe(false));
      await editor.fill("Summarize the results");
      await userEvent.keyboard("{Enter}");
      await vi.waitFor(() =>
        expect(sendBlockedNotice()).toBe("Can't send yet: This connection cannot change threads."),
      );
      await expect.element(editor).toHaveTextContent("Summarize the results");
      expect(sentMessages()).toEqual([]);
    },
  );
});

it("says why Enter does not send while the thread's messages load, and keeps the draft", async () => {
  await using _app = await openThread(
    "enter-loading",
    "claudeAgent",
    "claude-opus-4-6",
    [CLAUDE_PROVIDER],
    { holdThreadLoad: true },
  );
  await vi.waitFor(() => expect(canOperate()).toBe(true));
  await editor.fill("Summarize the results");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sendBlockedNotice()).toBe("Can't send yet: Messages loading"));
  await expect.element(editor).toHaveTextContent("Summarize the results");
  expect(sentMessages()).toEqual([]);
});
