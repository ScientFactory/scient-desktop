import "~/index.css";

import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  ProviderInstanceId,
  RoomParticipantId,
  ThreadId,
  ThreadRoomId,
  type OrchestrationV2Command,
  type ThreadRoom,
} from "@t3tools/contracts";
import type { Editor } from "@tiptap/core";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import type * as ChatComposerModule from "~/components/chat/ChatComposer";
// Loaded here so its slow first transform stays out of the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import {
  readPendingWorkspaceDefault,
  trackPendingDraftCheckout,
} from "~/lib/draftWorkspaceDefaults";
import { getRouter } from "~/router";
import { askAgentMessage } from "~/scient/overleaf/overleafModel";
import { readThreadProjection } from "~/state/entities";
import {
  CODEX_PROVIDER,
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  emitThreadEvent,
  installFakeEnvironment,
  rejectPendingCommand,
  threadWithHistory,
  threadWithQuestion,
  updateProviders,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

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
const SIGNED_OUT_CODEX = signedOut("codex", "Codex", "codex_browser", "gpt-5.4");
const SIGNED_OUT_ANTIGRAVITY = signedOut(
  "antigravity",
  "Antigravity",
  "antigravity_google",
  "gemini-pro",
);

const note = page.getByText("Connect a model to send your message.");
const editor = page.getByTestId("composer-editor");
const sendButton = page.getByRole("button", { name: "Submit message" });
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

/** A question that takes a typed answer, where `/side` can be written. */
function customAnswerQuestion(thread: FakeThread): FakeThread {
  return {
    ...thread,
    items: thread.items.map((item) =>
      item.type === "user_input_request"
        ? {
            ...item,
            questions: item.questions.map((question) => ({
              ...question,
              allowCustomAnswer: true,
            })),
          }
        : item,
    ),
  };
}

/** The whole app on a thread that uses `instanceId`. */
async function openThread(
  name: string,
  instanceId: string,
  model: string,
  providers: ReadonlyArray<unknown>,
  options: {
    readonly running?: boolean;
    readonly phone?: boolean;
    readonly room?: ThreadRoom;
    readonly followUpBehavior?: "queue" | "steer";
    /** Another thread to switch to. */
    readonly otherThread?: string;
    /** An open question, which takes a typed answer. */
    readonly question?: string;
    /** Commands the server leaves unanswered until `rejectPendingCommand`. */
    readonly holdCommand?: (command: OrchestrationV2Command) => boolean;
    /** The running turn is compacting the thread, so a follow-up can only queue. */
    readonly compacting?: boolean;
  } = {},
) {
  const asked =
    options.question === undefined
      ? threadWithHistory(name, 1)
      : customAnswerQuestion(threadWithQuestion(name, options.question));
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
  await (options.phone ? page.viewport(390, 844) : page.viewport(1280, 800));
  await using stack = new AsyncDisposableStack();
  stack.use(
    installFakeEnvironment(
      options.otherThread === undefined
        ? [thread]
        : [thread, threadWithHistory(options.otherThread, 1)],
      {
        acceptCommands: true,
        providers,
        ...(options.holdCommand ? { holdCommand: options.holdCommand } : {}),
      },
    ),
  );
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
  await expect.element(page.getByText(`Answer 0 for ${name}.`)).toBeVisible();
  // The app keeps its config subscription between tests, so each test reports its own providers.
  await updateProviders(providers);
  return Object.assign(stack.move(), { router });
}

it("keeps a message that nothing can answer, until it is cleared", async () => {
  await using _app = await openThread("setup-enter", "scient", "", [EMPTY_SCIENT, CODEX_PROVIDER]);
  // Nothing is shown until a message needs it.
  await expect.element(page.getByText("Scient Agent has no models yet.")).not.toBeInTheDocument();
  await expect.element(note).not.toBeInTheDocument();

  await userEvent.click(editor);
  await userEvent.keyboard("Plan the assay{Enter}");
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

it("offers model setup from the Send button", async () => {
  await using _app = await openThread("setup-button", "scient", "", [EMPTY_SCIENT, CODEX_PROVIDER]);
  await userEvent.click(editor);
  await userEvent.keyboard("Plan the assay");
  await sendButton.click();
  await expect.element(note).toBeVisible();
  await sendButton.click();
  expect(note.all()).toHaveLength(1);

  // Sign in opens the card Manage opens. Closing it changes nothing, and focus comes back.
  const signIn = page.getByRole("button", { name: "Sign in to Scient" });
  await signIn.click();
  const card = page.getByRole("dialog");
  await expect.element(card.getByText("OpenAI")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(card).not.toBeInTheDocument();
  await expect.element(signIn).toHaveFocus();
  await expect.element(editor).toHaveTextContent("Plan the assay");
  expect(sentMessages()).toEqual([]);
});

it("offers model setup from the closed phone composer", async () => {
  const providers = [EMPTY_SCIENT, CODEX_PROVIDER];
  await using _app = await openThread("setup-phone", "scient", "", providers, { phone: true });
  const expand = page.getByRole("button", { name: "Expand composer" });
  await expand.click();
  await expect.element(editor).toHaveFocus();
  await userEvent.keyboard("Plan the assay");
  (editor.element() as HTMLElement).blur();
  await page.getByRole("button", { name: "Send message" }).click();
  await expect.element(note).toBeVisible();

  // With the composer open again, pressing Sign in closes it without losing the press.
  await expand.click();
  await expect.element(editor).toHaveFocus();
  await page.getByRole("button", { name: "Sign in to Scient" }).click();
  await expect.element(page.getByRole("dialog").getByText("OpenAI")).toBeVisible();
  expect(sentMessages()).toEqual([]);
});

it("offers model setup for text sent before the screen updates", async () => {
  await using _app = await openThread("setup-sync", "scient", "", [EMPTY_SCIENT, CODEX_PROVIDER]);
  await userEvent.click(editor);
  // Dictation and Ask the agent also add their text and send it in one step.
  const element = editor.element() as HTMLElement & { readonly editor: Editor };
  element.editor.commands.insertContent("Plan the assay");
  element.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
  await expect.element(note).toBeVisible();
  await expect.element(editor).toHaveTextContent("Plan the assay");
  expect(sentMessages()).toEqual([]);
});

it("keeps the sign-in card open while it signs in, then lets the message send", async () => {
  await using _app = await openThread("setup-codex", "codex", "gpt-5.4", [SIGNED_OUT_CODEX]);
  await userEvent.click(editor);
  await userEvent.keyboard("Run it{Enter}");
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

it("offers Antigravity sign-in too", async () => {
  await using _app = await openThread("setup-antigravity", "antigravity", "gemini-pro", [
    SIGNED_OUT_ANTIGRAVITY,
  ]);
  await userEvent.click(editor);
  await userEvent.keyboard("Run it");
  await sendButton.click();
  await expect.element(note).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Sign in to Antigravity" })).toBeVisible();
  expect(sentMessages()).toEqual([]);
});

it("offers the provider choice when there is no provider", async () => {
  await using _app = await openThread("setup-none", "codex", "gpt-5.4", []);
  await userEvent.click(editor);
  await userEvent.keyboard("Run it{Enter}");
  await expect.element(note).toBeVisible();
  await page.getByRole("button", { name: "Choose your AI" }).click();
  await expect.element(page.getByLabelText("AI providers")).toBeVisible();
  expect(sentMessages()).toEqual([]);
});

it("still runs a command that needs no model", async () => {
  await using _app = await openThread("setup-command", "scient", "", [
    EMPTY_SCIENT,
    CODEX_PROVIDER,
  ]);
  await userEvent.click(editor);
  await userEvent.keyboard("/clear ");
  await userEvent.keyboard("{Enter}");
  await expect.element(editor).not.toHaveTextContent("/clear");
  await expect.element(note).not.toBeInTheDocument();
  expect(sentMessages()).toEqual([]);
});

it("keeps a command with an image, which goes to a model", async () => {
  const providers = [EMPTY_SCIENT, CODEX_PROVIDER];
  await using _app = await openThread("setup-image", "scient", "", providers);
  const target = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("setup-image"));
  const file = new File(["gel"], "gel.png", { type: "image/png" });
  useComposerDraftStore.getState().addImages(target, [
    {
      type: "image",
      id: "gel",
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      previewUrl: "data:image/png;base64,",
      file,
    },
  ]);
  await userEvent.click(editor);
  await userEvent.keyboard("/clear ");
  await userEvent.keyboard("{Enter}");
  await expect.element(note).toBeVisible();
  await expect.element(editor).toHaveTextContent("/clear");
  expect(sentMessages()).toEqual([]);
});

it("does not carry over to a message written while its card is open", async () => {
  const providers = [EMPTY_SCIENT, CODEX_PROVIDER];
  await using _app = await openThread("setup-replaced", "scient", "", providers);
  await userEvent.click(editor);
  await userEvent.keyboard("Plan the assay{Enter}");
  const signIn = page.getByRole("button", { name: "Sign in to Scient" });
  await signIn.click();
  const card = page.getByRole("dialog");
  await expect.element(card.getByText("OpenAI")).toBeVisible();

  // The card blocks typing, but dictation can still add text.
  const element = editor.element() as HTMLElement & { readonly editor: Editor };
  element.editor.commands.clearContent(true);
  await expect.element(element).not.toHaveTextContent("Plan the assay");
  element.editor.commands.insertContent("Another message");
  await expect.element(element).toHaveTextContent("Another message");
  await expect.element(card).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(card).not.toBeInTheDocument();
  await expect.element(note).not.toBeInTheDocument();
});

it("does not stop a message to a thread that is running", async () => {
  // Its provider is answering, whatever the last sign-in check said.
  const providers = [SIGNED_OUT_CODEX];
  await using _app = await openThread("setup-running", "codex", "gpt-5.4", providers, {
    running: true,
  });
  await userEvent.click(editor);
  await userEvent.keyboard("Also check the controls{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  await expect.element(note).not.toBeInTheDocument();
});

it("sends as before with a provider that can answer", async () => {
  await using _app = await openThread("setup-ready", "codex", "gpt-5.4", [
    EMPTY_SCIENT,
    CODEX_PROVIDER,
  ]);
  await userEvent.click(editor);
  await userEvent.keyboard("Run it{Enter}");
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  await expect.element(note).not.toBeInTheDocument();
});

it("still posts to people in a shared thread, and asks for a model when sent to the agent", async () => {
  await using _app = await openThread("setup-room", "scient", "", [], {
    room: ACTIVE_ROOM,
  });
  await userEvent.click(editor);
  await userEvent.keyboard("Check lane 2 before running{Enter}");
  await vi.waitFor(() => expect(postedRoomMessages()).toHaveLength(1));
  await expect.element(note).not.toBeInTheDocument();
  expect(sentMessages()).toEqual([]);

  // Turning on "Send straight to the agent" routes the message to a model, so setup appears.
  const straightToAgent = page.getByRole("button", { name: "Send straight to the agent" });
  await straightToAgent.click();
  await userEvent.click(editor);
  await userEvent.keyboard("Plan the assay{Enter}");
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

it("keeps Ask the agent's recipient after leaving the thread and coming back", async () => {
  const name = "setup-ask-return";
  const app = await openThread(name, "codex", "gpt-5.4", [SIGNED_OUT_CODEX], {
    room: ACTIVE_ROOM,
    otherThread: "setup-ask-elsewhere",
  });
  await using _app = app;
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(name));
  // People are in the room; Ask the agent still asks the agent, and keeps its draft for setup.
  expect(composer.ref?.current?.sendMessageIfIdle?.(threadRef, askAgentMessage(["main.tex"]))).toBe(
    true,
  );
  await expect.element(note).toBeVisible();
  await vi.waitFor(() => expect(editor.element().textContent).toContain("main.tex"));

  // Away to another thread while signing in, then back.
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/setup-ask-elsewhere` });
  await expect.element(page.getByText("Answer 0 for setup-ask-elsewhere.")).toBeVisible();
  await updateProviders([CODEX_PROVIDER]);
  await app.router.navigate({ to: `/${ENVIRONMENT_ID}/${name}` });
  await expect.element(page.getByText(`Answer 0 for ${name}.`)).toBeVisible();
  await vi.waitFor(() => expect(editor.element().textContent).toContain("main.tex"));

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages().length + postedRoomMessages().length).toBe(1));
  expect({ sent: sentMessages().length, posted: postedRoomMessages().length }).toEqual({
    sent: 1,
    posted: 0,
  });
});

it("keeps Ask the agent's recipient when the server rejects its send", async () => {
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
  await rejectPendingCommand("The provider is busy.");
  await vi.waitFor(() => expect(editor.element().textContent).toContain("private.tex"));
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages().length + postedRoomMessages().length).toBe(2));
  expect({ sent: sentMessages().length, posted: postedRoomMessages().length }).toEqual({
    sent: 2,
    posted: 0,
  });
});

it("keeps Ask the agent's recipient through a stash and restore", async () => {
  const name = "setup-ask-stash";
  await using _app = await openThread(name, "codex", "gpt-5.4", [SIGNED_OUT_CODEX], {
    room: ACTIVE_ROOM,
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(name));
  expect(
    composer.ref?.current?.sendMessageIfIdle?.(threadRef, askAgentMessage(["private.tex"])),
  ).toBe(true);
  await expect.element(note).toBeVisible();
  await vi.waitFor(() => expect(editor.element().textContent).toContain("private.tex"));

  // Stashed while setup waits, then brought back once a model is connected.
  await userEvent.click(editor);
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await vi.waitFor(() => expect(editor.element().textContent).not.toContain("private.tex"));
  await updateProviders([CODEX_PROVIDER]);
  await userEvent.click(page.getByRole("button", { name: /^Stashed prompts/ }));
  await userEvent.click(page.getByRole("button", { name: /^Restore stashed prompt/ }));
  await vi.waitFor(() => expect(editor.element().textContent).toContain("private.tex"));

  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages().length + postedRoomMessages().length).toBe(1));
  expect({ sent: sentMessages().length, posted: postedRoomMessages().length }).toEqual({
    sent: 1,
    posted: 0,
  });
});

it("keeps a running shared thread's click and Enter aligned on Steer vs room post", async () => {
  await using _app = await openThread("setup-room-steer", "codex", "gpt-5.4", [CODEX_PROVIDER], {
    running: true,
    room: ACTIVE_ROOM,
    followUpBehavior: "steer",
  });
  await userEvent.click(editor);
  await userEvent.keyboard("Steer by button");
  await page.getByRole("button", { name: "Steer message" }).click();
  await vi.waitFor(() => expect(sentMessages()).toHaveLength(1));
  expect(postedRoomMessages()).toEqual([]);
});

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
  await userEvent.click(editor);
  await userEvent.keyboard("Follow up on compaction");
  // The button names the agent's queue, not the room.
  await expect.element(page.getByRole("button", { name: "Queue message" })).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages().length + postedRoomMessages().length).toBe(1));
  expect(postedRoomMessages()).toEqual([]);
  expect(sentMessages()[0]?.dispatchMode.type).toBe("queue_after_active");
});

it("names the agent on Send while the modifier is held in a running shared thread", async () => {
  await using _app = await openThread("setup-room-modifier", "codex", "gpt-5.4", [CODEX_PROVIDER], {
    running: true,
    room: ACTIVE_ROOM,
    followUpBehavior: "queue",
  });
  await userEvent.click(editor);
  await userEvent.keyboard("For the agent");
  await expect.element(page.getByRole("button", { name: "Send to room" })).toBeVisible();
  await userEvent.keyboard("{ControlOrMeta>}");
  await expect.element(page.getByRole("button", { name: "Steer message" })).toBeVisible();
  await userEvent.keyboard("{/ControlOrMeta}");
  await expect.element(page.getByRole("button", { name: "Send to room" })).toBeVisible();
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
  await userEvent.click(editor);
  await userEvent.keyboard("Room note while running");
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

it("sends a request the composer took as the agent's to the agent, past the room", async () => {
  const name = "setup-agent-insert";
  await using _app = await openThread(name, "codex", "gpt-5.4", [CODEX_PROVIDER], {
    room: ACTIVE_ROOM,
  });
  const threadRef = scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(name));
  await userEvent.click(editor);
  await userEvent.keyboard("Room note");
  // Overleaf's deferred Ask the agent: appended to an occupied draft, for the agent.
  expect(
    composer.ref?.current?.insertTextAtEnd(askAgentMessage(["main.tex"]), {
      ensureLeadingBoundary: true,
      agentRequest: true,
    }),
  ).toBe(true);
  await vi.waitFor(() =>
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.agentOnly).toBe(true),
  );
  await userEvent.click(editor);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(sentMessages().length + postedRoomMessages().length).toBe(1));
  expect({ sent: sentMessages().length, posted: postedRoomMessages().length }).toEqual({
    sent: 1,
    posted: 0,
  });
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

it("asks for model setup for `/side <prompt>` typed into an open question", async () => {
  await using _app = await openThread(
    "setup-side-question",
    "codex",
    "gpt-5.4",
    [SIGNED_OUT_CODEX],
    {
      question: "Which file should change?",
    },
  );
  await expect.element(page.getByText("Which file should change?")).toBeVisible();
  await userEvent.click(editor);
  await userEvent.keyboard("/side why?{Enter}");
  await expect.element(note).toBeVisible();
  await expect.element(editor).toHaveTextContent("/side why?");
  expect(sentMessages()).toEqual([]);
  expect(dispatchedCommands().filter((command) => command.type === "thread.fork")).toEqual([]);
});

it("offers setup instead of dispatching a blank model when every Scient model is hidden", async () => {
  const hiddenOnlyScient = {
    ...EMPTY_SCIENT,
    status: "ready",
    message: null,
    models: [
      { slug: "anthropic/claude-opus-4-5", name: "Opus 4.5", isCustom: false, capabilities: null },
    ],
  };
  await using _app = await openThread("setup-hidden", "scient", "", [hiddenOnlyScient]);
  await userEvent.click(editor);
  await userEvent.keyboard("Plan the assay{Enter}");
  await expect.element(note).toBeVisible();
  await expect.element(editor).toHaveTextContent("Plan the assay");
  expect(sentMessages()).toEqual([]);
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
  await userEvent.click(editor);
  await userEvent.keyboard("Check the controls");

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
