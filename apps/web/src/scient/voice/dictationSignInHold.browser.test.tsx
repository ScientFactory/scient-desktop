import type { PreparedVoiceTranscription } from "@t3tools/client-runtime/voice-input";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type IssueRef } from "@t3tools/contracts/issue";
import { type PullRequestDetailView } from "@t3tools/contracts/pullRequest";
import { type ServerProvider } from "@t3tools/contracts/server";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { SourceControlProviderKind } from "@t3tools/contracts/sourceControl";
import { serializeAssistantCitation } from "@t3tools/shared/assistantCitations";
import { useRouterState } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { createRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "../../index.css";
import { act, render } from "../../../test/render";
import { AppRouteModal } from "../../components/AppRouteModal";
import {
  ComposerPromptEditorTiptap,
  type ComposerPromptEditorHandle,
} from "../../components/ComposerPromptEditorTiptap";
import { HiddenThreadContext } from "../../components/chat/backgroundThread";
import { GlobalVoiceInputIndicator } from "../../components/chat/GlobalVoiceInputIndicator";
import { IssueCommentComposer } from "../../components/issue/IssueCommentComposer";
import { PullRequestComposer } from "../../components/pullRequest/PullRequestComposer";
import { findAssistantCitationSourceAnchor } from "../../lib/assistantTextSelection";
import { usePendingSurfaceNavigationBlocker } from "../fileSurfaces/usePendingSurfaceDeparture";
import { chooseAudioDestination } from "../../speech/voiceConsent";

const PRIMARY = EnvironmentId.make("primary-env");

const mocks = vi.hoisted(() => ({
  /** The ChatGPT recording, which a test feeds audio. */
  streaming: null as { readonly feed: (pcm: Float32Array) => void } | null,
  /** The connection each dictated piece was sent to. */
  dictated: [] as unknown[],
  /** What the next dictated piece transcribes to. */
  transcript: "dictated",
  /** Until it settles, a dictated piece is still being transcribed. */
  transcribing: Promise.resolve() as Promise<void>,
  providers: new Map<string, unknown[]>() as ReadonlyMap<string, unknown[]>,
  providerListeners: new Set<() => void>(),
}));

// The ChatGPT recording, without a real microphone.
vi.mock("../../speech/browserPcmCapture", () => ({
  createBrowserPcmCapture: (
    _input: unknown,
    prepare: (
      options: { readonly signal: AbortSignal },
      canStream: () => boolean,
      recording: Promise<void>,
    ) => Promise<
      PreparedVoiceTranscription & {
        readonly streaming?: { readonly feed: (pcm: Float32Array) => void };
      }
    >,
  ) => ({
    recorder: {
      uri: null,
      prepareToRecordAsync: async () => {},
      record: () => {},
      stop: async () => {},
    },
    cancelRecording: () => {},
    deleteRecording: () => {},
    transcriber: {
      prepare: async (options: { readonly signal: AbortSignal }) => {
        const prepared = await prepare(options, () => true, Promise.resolve());
        mocks.streaming = prepared.streaming ?? null;
        return prepared;
      },
    },
  }),
}));
vi.mock("@t3tools/client-runtime/state/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@t3tools/client-runtime/state/runtime")>()),
  runAtomCommand: async (_registry: unknown, _command: unknown, target: { input?: unknown }) => {
    const selection = (target.input as { readonly selection?: unknown } | undefined)?.selection;
    if (selection !== undefined) {
      mocks.dictated.push(selection);
      const text = mocks.transcript;
      await mocks.transcribing;
      return AsyncResult.success({ text });
    }
    return AsyncResult.success([]);
  },
}));
vi.mock("./microphoneAccess", () => ({
  requestDesktopMicrophonePermission: async () => ({ granted: true, canAskAgain: true }),
}));
vi.mock("./dictationSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./dictationSession")>()),
  readDictationVocabulary: async () => ({
    applySpelling: (text: string) => text,
    speechHints: [],
    hints: [],
  }),
  DictationAnalytics: class {
    begin() {}
    observe() {}
    corrected() {}
    draftCommitted() {}
    keptReport() {
      return () => {};
    }
  },
}));
vi.mock("../../state/session", async (importOriginal) => {
  const prepared = new Map<string, unknown>();
  return {
    ...(await importOriginal<typeof import("../../state/session")>()),
    useEnvironmentScope: () => true,
    usePreparedConnection: (environmentId: string | null) => {
      if (!environmentId) return Option.none();
      if (!prepared.has(environmentId))
        prepared.set(environmentId, { environmentId, label: environmentId });
      return Option.some(prepared.get(environmentId));
    },
  };
});
// This computer runs the primary environment, which dictates through ChatGPT.
vi.mock("../../state/environments", async (importOriginal) => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (listener: () => void) => {
    mocks.providerListeners.add(listener);
    return () => mocks.providerListeners.delete(listener);
  };
  return {
    ...(await importOriginal<typeof import("../../state/environments")>()),
    usePrimaryEnvironmentId: () => "primary-env",
    useEnvironmentProviders: () => useSyncExternalStore(subscribe, () => mocks.providers),
    readEnvironmentProviders: (environmentId: string) => mocks.providers.get(environmentId),
  };
});
vi.mock("../../state/clientHostEnvironment", async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    clientHostEnvironmentAtom: Atom.family((environmentId: string | null) =>
      Atom.make(environmentId === "primary-env"),
    ),
  };
});
vi.mock("../../state/presentation", async (importOriginal) => {
  const { Atom } = await import("effect/reactivity");
  const actual = await importOriginal<typeof import("../../state/presentation")>();
  return {
    ...actual,
    environmentPresentations: {
      ...actual.environmentPresentations,
      presentationAtom: Atom.family((environmentId: string) =>
        Atom.make(
          environmentId === "primary-env"
            ? {
                entry: { target: { label: "This computer" } },
                serverConfig: {
                  environment: {
                    capabilities: {
                      voiceTranscription: true,
                      cloudVoiceTranscription: false,
                      catalogDictation: {},
                    },
                  },
                },
              }
            : null,
        ),
      ),
    },
  };
});
vi.mock("../../hooks/useSettings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useSettings")>()),
  getClientSettings: () => DEFAULT_CLIENT_SETTINGS,
  isClientSettingsHydrated: () => true,
  useClientSettingsHydrated: () => true,
  useClientSettings: (selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    selector ? selector(DEFAULT_CLIENT_SETTINGS) : DEFAULT_CLIENT_SETTINGS,
}));
vi.mock("../../components/sidebar/mainAppLocation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../components/sidebar/mainAppLocation")>()),
  useCloseAppModal: () => () => Promise.resolve(),
}));

/**
 * Lays the editor out as the chat layout does. Settings is a modal route: while it is open the
 * thread behind it is hidden, a page with no thread is not rendered, and the window's indicator
 * gives way to the one Settings shows.
 */
function ChatLayout({ children }: { children: (settingsOpen: boolean) => ReactNode }) {
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const settingsOpen = pathname.startsWith("/settings");
  return (
    <>
      <HiddenThreadContext value={settingsOpen}>{children(settingsOpen)}</HiddenThreadContext>
      <GlobalVoiceInputIndicator hidden={settingsOpen} />
      {settingsOpen ? (
        <AppRouteModal label="Settings">
          <p>Providers</p>
        </AppRouteModal>
      ) : null}
    </>
  );
}

function codex(auth: ServerProvider["auth"]["status"]): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make("codex"),
    driver: "codex",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: auth === "authenticated" ? { status: auth, type: "chatgpt" } : { status: auth },
    checkedAt: "2026-12-18T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
  } as unknown as ServerProvider;
}

function setProviders(providers: readonly ServerProvider[]) {
  mocks.providers = new Map([["primary-env", [...providers]]]);
  for (const listener of mocks.providerListeners) listener();
}

/** ChatGPT is chosen; its sign-in is still being checked when the person starts dictating. */
function chooseChatGpt() {
  mocks.streaming = null;
  mocks.dictated = [];
  mocks.transcript = "dictated";
  mocks.transcribing = Promise.resolve();
  setProviders([codex("unknown")]);
  chooseAudioDestination({ kind: "chatgpt", environmentId: PRIMARY });
}

/** Dictates in the editor on screen, and the ChatGPT sign-in turns out signed out at stop. */
async function dictateSignedOut() {
  await page.getByRole("button", { name: "Start voice input" }).click();
  await vi.waitFor(() => expect(mocks.streaming).not.toBeNull());
  mocks.streaming?.feed(new Float32Array(16_000).fill(0.1));
  await act(() => setProviders([codex("unauthenticated")]));
  await page.getByRole("button", { name: "Stop voice input" }).click();
  await expect.element(page.getByText("Transcription failed")).toBeVisible();
}

/** Presses the failure's Sign in, which opens Settings › Providers over the window. */
async function signIn(router: { state: { location: { pathname: string } } } | undefined) {
  await page.getByRole("button", { name: "Sign in to ChatGPT" }).click();
  await vi.waitFor(() => expect(router?.state.location.pathname).toBe("/settings/providers"));
  await expect.element(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
}

/** A control in Settings, which the app's styles lay out as in the app. */
function inSettings(name: string) {
  return page.getByRole("dialog", { name: "Settings" }).getByRole("button", { name });
}

/** Nothing covers the control, such as the modal's backdrop: a pointer at its centre hits it. */
async function expectReachable(control: ReturnType<typeof inSettings>) {
  await expect.element(control).toBeVisible();
  const element = control.element();
  const { x, y, width, height } = element.getBoundingClientRect();
  const hit = document.elementFromPoint(x + width / 2, y + height / 2);
  expect(hit !== null && element.contains(hit), `${hit?.outerHTML.slice(0, 120)} covers it`).toBe(
    true,
  );
}

/** Presses a control in Settings with a real pointer, which reaches it only if nothing covers it. */
async function pressInSettings(name: string) {
  await expectReachable(inSettings(name));
  await inSettings(name).click();
}

const citation = {
  version: 1 as const,
  environmentId: PRIMARY,
  threadId: ThreadId.make("thread"),
  messageId: MessageId.make("source"),
  text: "hello",
  start: 0,
  end: 5,
  prefix: "",
  suffix: "",
};

/** A chat composer that quotes an assistant message, which opens its comment editor. */
function CitingComposer({
  editorRef,
}: {
  editorRef: React.RefObject<ComposerPromptEditorHandle | null>;
}) {
  const [prompt, setPrompt] = useState("");
  const [cursor, setCursor] = useState(0);
  const cite = () => {
    const value = `${serializeAssistantCitation(citation)} `;
    const sourceAnchor = findAssistantCitationSourceAnchor(document, citation);
    if (!sourceAnchor) throw new Error("Citation source did not resolve");
    editorRef.current?.requestCitationComment({
      previousValue: prompt,
      value,
      citationStart: 0,
      sourceAnchor,
      insertedSpaces: { before: false, after: true },
    });
    setPrompt(value);
    setCursor(value.length);
  };
  return (
    <>
      <div data-assistant-citation-viewport="">
        <p
          data-assistant-citation-source={citation.messageId}
          data-assistant-citation-environment={citation.environmentId}
          data-assistant-citation-thread={citation.threadId}
        >
          hello world
        </p>
      </div>
      <button type="button" onClick={cite}>
        Cite
      </button>
      <ComposerPromptEditorTiptap
        editorRef={editorRef}
        value={prompt}
        cursor={cursor}
        contextRecords={new Map()}
        skills={[]}
        disabled={false}
        placeholder=""
        onChange={(next, nextCursor) => {
          setPrompt(next);
          setCursor(nextCursor);
        }}
        onPaste={() => {}}
      />
    </>
  );
}

it("keeps a quote comment's recording when Settings hides its thread and closes the comment, then copies its Retry", async () => {
  chooseChatGpt();
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  const editorRef = createRef<ComposerPromptEditorHandle>();
  await using screen = await render(
    <ChatLayout>{() => <CitingComposer editorRef={editorRef} />}</ChatLayout>,
  );
  await page.getByRole("button", { name: "Cite" }).click();
  await expect.element(page.getByLabelText("Comment on selected text")).toBeVisible();
  await dictateSignedOut();

  await signIn(screen.router);
  // The thread went to the background, which saved and closed the comment editor.
  await expect.element(page.getByLabelText("Comment on selected text")).not.toBeInTheDocument();
  // Settings shows the kept recording at the top.
  await expect.element(page.getByText("Transcription failed")).toBeVisible();

  await act(() => setProviders([codex("authenticated")]));
  await pressInSettings("Retry transcription");

  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("dictated"));
  await expect.element(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  expect(mocks.dictated).toEqual([{ kind: "chatgpt", instanceId: "codex" }]);
  await expect
    .element(page.getByText("This draft is no longer available."))
    .not.toBeInTheDocument();
  writeText.mockRestore();
});

const pullRequest = {
  provider: SourceControlProviderKind.make("github"),
  projectId: ProjectId.make("project"),
  projectTitle: "Project",
  workspaceRoot: "/workspace",
  repository: "owner/repo",
  number: 1,
  title: "Test pull request",
  body: "",
  url: "https://github.com/owner/repo/pull/1",
  author: { login: "author", name: null, avatarUrl: null },
  viewer: "reader",
  state: "open",
  isDraft: false,
  mergeability: "mergeable",
  additions: 1,
  deletions: 0,
  changedFiles: 1,
  headBranch: "feature",
  baseBranch: "main",
  createdAt: "2026-09-01T00:00:00Z",
  updatedAt: "2026-09-01T00:00:00Z",
  mergedAt: null,
  closedAt: null,
  reviewers: [],
  labels: [],
  checks: [],
  comments: [],
  commentCount: 0,
  commentsTruncated: false,
  reviewThreads: [],
  commits: [],
  mergeCapabilities: { merge: false, squash: false, rebase: false },
  capabilities: {
    diff: true,
    comment: true,
    search: true,
    actions: [],
    mergeMethods: [],
    review: { inlineComment: false, reply: false, resolve: false, verdicts: [] },
    reviewers: { request: false, listCandidates: false },
    edit: { changeRequest: false, comment: false },
  },
  viewerPermissions: {
    actions: [],
    comment: true,
    resolve: false,
    verdicts: [],
    requestReviewers: false,
  },
} as unknown as PullRequestDetailView;

function PrComposer({ detail = pullRequest }: { detail?: PullRequestDetailView }) {
  return (
    <PullRequestComposer
      environmentId={PRIMARY}
      reference={detail}
      detail={detail}
      shownHeadSha={undefined}
      actionPending={false}
      onCommentAction={async () => ({ commentPosted: false })}
      onCommented={() => {}}
      onReviewSubmitted={() => {}}
    />
  );
}

it("keeps a pull request comment's recording when Settings closes its composer popup, and retries it there", async () => {
  chooseChatGpt();
  await using screen = await render(<ChatLayout>{() => <PrComposer />}</ChatLayout>);
  const composer = page.getByRole("button", { name: "Comment on pull request" });
  await composer.click();
  await dictateSignedOut();

  await signIn(screen.router);
  // Settings closed every open popup, the comment composer among them.
  const comment = page.getByLabelText("Comment on this pull request");
  await expect.element(comment).toBeInTheDocument();
  await expect.element(comment).not.toBeVisible();

  await act(() => setProviders([codex("authenticated")]));
  await act(() => screen.router?.navigate({ to: "/" }));
  await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
  await composer.click();
  await expect.element(page.getByText("Transcription failed")).toBeVisible();
  await page.getByRole("button", { name: "Retry transcription" }).first().click();

  await expect.element(comment).toHaveValue("dictated");
  expect(mocks.dictated).toEqual([{ kind: "chatgpt", instanceId: "codex" }]);
});

const issue: IssueRef = {
  projectId: ProjectId.make("project"),
  tracker: "github" as IssueRef["tracker"],
  scope: "owner/repo",
  key: "1",
};

function IssueComposer({ reference = issue }: { reference?: IssueRef }) {
  return (
    <IssueCommentComposer
      environmentId={PRIMARY}
      reference={reference}
      issueUrl={`https://github.com/owner/repo/issues/${reference.key}`}
      blocked={null}
      audiences={false}
    />
  );
}

it("keeps an issue comment's recording when Settings replaces the Issues page, then copies its Retry", async () => {
  chooseChatGpt();
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using screen = await render(
    <ChatLayout>
      {(settingsOpen) =>
        // With no thread shown, Settings takes the page's place.
        settingsOpen ? null : <IssueComposer />
      }
    </ChatLayout>,
  );
  await dictateSignedOut();

  await signIn(screen.router);
  await expect.element(page.getByText("Transcription failed")).toBeVisible();

  await act(() => setProviders([codex("authenticated")]));
  await pressInSettings("Retry transcription");

  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("dictated"));
  await expect.element(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  await expect
    .element(page.getByText("This draft is no longer available."))
    .not.toBeInTheDocument();
  writeText.mockRestore();
});

it("shows a closed pull request composer's recording in Settings, whose Retry copies the text the composer cannot take", async () => {
  chooseChatGpt();
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using screen = await render(<ChatLayout>{() => <PrComposer />}</ChatLayout>);
  await page.getByRole("button", { name: "Comment on pull request" }).click();
  await dictateSignedOut();

  await signIn(screen.router);
  // The composer popup closed, so its field no longer shows the failure; Settings does.
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings.getByText("Transcription failed")).toBeVisible();
  await expectReachable(inSettings("Retry transcription"));
  await expectReachable(inSettings("Dismiss voice input error"));

  await act(() => setProviders([codex("authenticated")]));
  await pressInSettings("Retry transcription");
  // The closed composer's field is disabled and would drop the text, so it goes to the clipboard.
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("dictated"));
  await expect.element(settings.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  expect(mocks.dictated).toEqual([{ kind: "chatgpt", instanceId: "codex" }]);
  writeText.mockRestore();
});

it("dismisses a closed pull request composer's recording from Settings", async () => {
  chooseChatGpt();
  await using screen = await render(<ChatLayout>{() => <PrComposer />}</ChatLayout>);
  const composer = page.getByRole("button", { name: "Comment on pull request" });
  await composer.click();
  await dictateSignedOut();

  await signIn(screen.router);
  await pressInSettings("Dismiss voice input error");
  await expect
    .element(page.getByRole("dialog", { name: "Settings" }).getByText("Transcription failed"))
    .not.toBeInTheDocument();

  await act(() => screen.router?.navigate({ to: "/" }));
  await composer.click();
  await expect.element(page.getByLabelText("Comment on this pull request")).toBeVisible();
  await expect.element(page.getByText("Transcription failed")).not.toBeInTheDocument();
});

const FAILED_FILE: ReadonlySet<string> = new Set(["file"]);

/** A file whose save failed, which cancels leaving the page as the file surfaces do. */
function FailedFileSave({ onCancelled }: { onCancelled: () => void }) {
  usePendingSurfaceNavigationBlocker(FAILED_FILE, {
    attentionSurfaceIds: FAILED_FILE,
    onAttention: onCancelled,
  });
  return null;
}

it("lets the editor's × dismiss a sign-in failure when a failed file save keeps Settings from opening", async () => {
  chooseChatGpt();
  const cancelled = vi.fn();
  await using screen = await render(
    <ChatLayout>
      {() => (
        <>
          <FailedFileSave onCancelled={cancelled} />
          <IssueComposer />
        </>
      )}
    </ChatLayout>,
  );
  await dictateSignedOut();

  await page.getByRole("button", { name: "Sign in to ChatGPT" }).click();
  await vi.waitFor(() => expect(cancelled).toHaveBeenCalledOnce());
  expect(screen.router?.state.location.pathname).toBe("/");
  await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();

  await page.getByRole("button", { name: "Dismiss voice input error" }).click();
  await expect.element(page.getByText("Transcription failed")).not.toBeInTheDocument();
});

/** The clipboard's `execCommand` fallback refuses too, so a rejected `writeText` is a refusal. */
function refuseCopyFallback(): Disposable {
  const execCommand = vi.spyOn(document, "execCommand").mockReturnValue(false);
  return { [Symbol.dispose]: () => execCommand.mockRestore() };
}

it("keeps a transcript the clipboard refused when the next recording starts", async () => {
  chooseChatGpt();
  const writeText = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValue(new Error("Clipboard refused"));
  using _copyFallback = refuseCopyFallback();
  await using screen = await render(
    <ChatLayout>{(settingsOpen) => (settingsOpen ? null : <IssueComposer />)}</ChatLayout>,
  );
  await dictateSignedOut();
  await signIn(screen.router);
  await act(() => setProviders([codex("authenticated")]));
  await pressInSettings("Retry transcription");
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("dictated"));
  await expect.element(inSettings("Copy")).toBeVisible();

  await act(() => screen.router?.navigate({ to: "/" }));
  await page.getByRole("button", { name: "Start voice input" }).click();
  await expect.element(page.getByRole("button", { name: "Stop voice input" })).toBeVisible();
  const copy = page.getByRole("button", { name: "Copy" });
  await expect.element(copy).toBeVisible();

  writeText.mockResolvedValue(undefined);
  await copy.click();
  await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith("dictated"));
  await expect.element(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  writeText.mockRestore();
});

it("copies each Retry's text on its own, and keeps text the clipboard refused on its own pill", async () => {
  chooseChatGpt();
  const writeText = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValue(new Error("Clipboard refused"));
  using _copyFallback = refuseCopyFallback();
  let shown = issue;
  await using screen = await render(
    <ChatLayout>
      {(settingsOpen) =>
        settingsOpen ? null : <IssueComposer key={shown.key} reference={shown} />
      }
    </ChatLayout>,
  );
  mocks.transcript = "for the first issue";
  await dictateSignedOut();
  await signIn(screen.router);
  await act(() => setProviders([codex("authenticated")]));
  await pressInSettings("Retry transcription");
  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("for the first issue"));
  await expect.element(inSettings("Copy")).toBeVisible();

  // Another issue's comment fails the same way, and its Retry goes to the clipboard too.
  shown = { ...issue, key: "2" };
  writeText.mockResolvedValue(undefined);
  await act(() => screen.router?.navigate({ to: "/" }));
  mocks.transcript = "for the second issue";
  await act(() => setProviders([codex("unknown")]));
  await dictateSignedOut();
  await signIn(screen.router);
  await act(() => setProviders([codex("authenticated")]));
  await pressInSettings("Retry transcription");

  // The clipboard holds the second Retry's text alone; the first keeps its own Copy.
  await vi.waitFor(() =>
    expect(writeText.mock.calls.map(([text]) => text)).toEqual([
      "for the first issue",
      "for the second issue",
    ]),
  );
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  await pressInSettings("Copy");
  await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith("for the first issue"));
  writeText.mockRestore();
});

/** Another window's document, which the app draws a popped-out thread into. */
function popoutWindow() {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const popout = frame.contentDocument;
  if (!popout) throw new Error("The pop-out window has no document");
  return { document: popout, [Symbol.dispose]: () => frame.remove() };
}

/**
 * Presses a button in the pop-out window. The main window's Settings cannot cover another window,
 * but this one sits in the main document under the modal's backdrop, so the press is the DOM's.
 */
async function pressInPopout(popout: Document, name: string) {
  const button = () => popout.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
  await vi.waitFor(() => expect(button()).not.toBeNull());
  await act(() => button()?.click());
}

it("lets a pop-out window's × dismiss its sign-in failure while Settings is open in the main window", async () => {
  chooseChatGpt();
  using popout = popoutWindow();
  await using screen = await render(
    <ChatLayout>{() => createPortal(<IssueComposer />, popout.document.body)}</ChatLayout>,
  );
  await pressInPopout(popout.document, "Start voice input");
  await vi.waitFor(() => expect(mocks.streaming).not.toBeNull());
  mocks.streaming?.feed(new Float32Array(16_000).fill(0.1));
  await act(() => setProviders([codex("unauthenticated")]));
  await pressInPopout(popout.document, "Stop voice input");
  await vi.waitFor(() =>
    expect(popout.document.body.textContent).toContain("Transcription failed"),
  );

  await act(() => screen.router?.navigate({ to: "/settings/providers" }));
  await expect.element(page.getByRole("dialog", { name: "Settings" })).toBeVisible();
  await pressInPopout(popout.document, "Dismiss voice input error");
  await vi.waitFor(() =>
    expect(popout.document.body.textContent).not.toContain("Transcription failed"),
  );
});

it("keeps a standalone pull request page's recording through Settings, so reopening its composer retries it there", async () => {
  chooseChatGpt();
  // Its own pull request, whose comment draft no other test has written.
  const standalone = { ...pullRequest, number: 2 } as PullRequestDetailView;
  await using screen = await render(
    <ChatLayout>
      {(settingsOpen) =>
        // With no thread shown, Settings takes the page's place; back from it, the page mounts
        // again with its composer popup closed.
        settingsOpen ? null : <PrComposer detail={standalone} />
      }
    </ChatLayout>,
  );
  const composer = page.getByRole("button", { name: "Comment on pull request" });
  await composer.click();
  await dictateSignedOut();

  await signIn(screen.router);
  await act(() => setProviders([codex("authenticated")]));
  await act(() => screen.router?.navigate({ to: "/" }));
  await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
  await composer.click();
  await expect.element(page.getByText("Transcription failed")).toBeVisible();
  await page.getByRole("button", { name: "Retry transcription" }).first().click();

  await expect.element(page.getByLabelText("Comment on this pull request")).toHaveValue("dictated");
  expect(mocks.dictated).toEqual([{ kind: "chatgpt", instanceId: "codex" }]);
});

/** Copies outlive their sessions, so each test that makes some dismisses them before the next. */
async function dismissCopies() {
  const dismiss = page.getByRole("button", { name: "Dismiss", exact: true });
  for (const button of dismiss.elements()) (button as HTMLButtonElement).click();
  await expect.element(dismiss.first()).not.toBeInTheDocument();
}

it("copies a Retry started in Settings for a standalone pull request page, though the page comes back before it finishes", async () => {
  chooseChatGpt();
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  // Its own pull request, whose comment draft no other test has written.
  const standalone = { ...pullRequest, number: 3 } as PullRequestDetailView;
  await using screen = await render(
    <ChatLayout>
      {(settingsOpen) => (settingsOpen ? null : <PrComposer detail={standalone} />)}
    </ChatLayout>,
  );
  await page.getByRole("button", { name: "Comment on pull request" }).click();
  await dictateSignedOut();
  await signIn(screen.router);
  await act(() => setProviders([codex("authenticated")]));

  // The Retry is still transcribing when the person goes back, and the page mounts again with
  // its composer closed.
  const finished = Promise.withResolvers<void>();
  mocks.transcribing = finished.promise;
  await pressInSettings("Retry transcription");
  await vi.waitFor(() => expect(mocks.dictated).toHaveLength(1));
  await act(() => screen.router?.navigate({ to: "/" }));
  await expect.element(page.getByRole("dialog", { name: "Settings" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Comment on pull request" })).toBeVisible();
  await act(() => finished.resolve());

  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("dictated"));
  await expect.element(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  await dismissCopies();
  writeText.mockRestore();
});

/** The person picks another destination, as in Settings instead of signing in. */
async function chooseThisComputer() {
  await act(() => chooseAudioDestination({ kind: "environment", environmentId: PRIMARY }));
}

it("keeps a sign-in failure when another destination is chosen, with × only, and × dismisses it", async () => {
  chooseChatGpt();
  await using _screen = await render(<ChatLayout>{() => <IssueComposer />}</ChatLayout>);
  await dictateSignedOut();

  await chooseThisComputer();
  // Its audio was meant for ChatGPT, which is no longer chosen: no Retry, no Sign in.
  await expect.element(page.getByText("Voice input failed")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Retry transcription" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("button", { name: "Sign in to ChatGPT" }))
    .not.toBeInTheDocument();
  await page.getByRole("button", { name: "Dismiss voice input error" }).click();
  await expect.element(page.getByText("Voice input failed")).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Start voice input" })).toBeVisible();
});

it("keeps a closed field's sign-in failure when another destination is chosen in Settings, and copies what it heard", async () => {
  chooseChatGpt();
  const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await using screen = await render(
    <ChatLayout>{(settingsOpen) => (settingsOpen ? null : <IssueComposer />)}</ChatLayout>,
  );
  // Signed in while the first ten seconds and a pause are heard, so that piece is transcribed.
  await act(() => setProviders([codex("authenticated")]));
  mocks.transcript = "heard before the sign-out";
  await page.getByRole("button", { name: "Start voice input" }).click();
  await vi.waitFor(() => expect(mocks.streaming).not.toBeNull());
  mocks.streaming?.feed(new Float32Array(16_000 * 11).fill(0.1));
  mocks.streaming?.feed(new Float32Array(16_000));
  await vi.waitFor(() => expect(mocks.dictated).toHaveLength(1));
  // Signed out before the rest is sent.
  await act(() => setProviders([codex("unauthenticated")]));
  mocks.streaming?.feed(new Float32Array(16_000).fill(0.1));
  await page.getByRole("button", { name: "Stop voice input" }).click();
  await expect.element(page.getByText("Transcription failed")).toBeVisible();
  await signIn(screen.router);

  await chooseThisComputer();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect.element(settings.getByText("Voice input failed")).toBeVisible();
  await expect.element(inSettings("Retry transcription")).not.toBeInTheDocument();
  await expectReachable(inSettings("Dismiss voice input error"));
  await pressInSettings("Copy");

  await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("heard before the sign-out"));
  await expect.element(settings.getByText("Voice input failed")).not.toBeInTheDocument();
  await expect.element(settings.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  await dismissCopies();
  writeText.mockRestore();
});

it("keeps text the clipboard refused when another destination is chosen", async () => {
  chooseChatGpt();
  const writeText = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValue(new Error("Clipboard refused"));
  using _copyFallback = refuseCopyFallback();
  await using screen = await render(
    <ChatLayout>{(settingsOpen) => (settingsOpen ? null : <IssueComposer />)}</ChatLayout>,
  );
  mocks.transcript = "refused by the clipboard";
  await dictateSignedOut();
  await signIn(screen.router);
  await act(() => setProviders([codex("authenticated")]));
  await pressInSettings("Retry transcription");
  await expect.element(inSettings("Copy")).toBeVisible();

  await chooseThisComputer();
  await act(() => screen.router?.navigate({ to: "/" }));
  writeText.mockResolvedValue(undefined);
  await page.getByRole("button", { name: "Copy", exact: true }).click();
  await vi.waitFor(() => expect(writeText).toHaveBeenLastCalledWith("refused by the clipboard"));
  await expect.element(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  await dismissCopies();
  writeText.mockRestore();
});

it("keeps many refused copies within the top of the window, where they scroll and none is dropped", async () => {
  chooseChatGpt();
  const writeText = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockRejectedValue(new Error("Clipboard refused"));
  using _copyFallback = refuseCopyFallback();
  let shown = issue;
  await using screen = await render(
    <ChatLayout>
      {(settingsOpen) =>
        settingsOpen ? null : <IssueComposer key={shown.key} reference={shown} />
      }
    </ChatLayout>,
  );
  const count = 6;
  for (let index = 0; index < count; index += 1) {
    shown = { ...issue, key: `stack-${index}` };
    await act(() => screen.router?.navigate({ to: "/" }));
    await act(() => setProviders([codex("unknown")]));
    mocks.transcript = `refused ${index}`;
    await dictateSignedOut();
    await signIn(screen.router);
    await act(() => setProviders([codex("authenticated")]));
    await pressInSettings("Retry transcription");
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(`refused ${index}`));
  }
  await act(() => screen.router?.navigate({ to: "/" }));

  await page.viewport(414, 300);
  const copies = page.getByRole("button", { name: "Copy", exact: true });
  await vi.waitFor(() => expect(copies.elements()).toHaveLength(count));
  // The stack starts 12px from the top and takes at most half of the 300px window.
  const stack = copies.elements()[0]!.closest(".fixed")!;
  expect(stack.getBoundingClientRect().bottom).toBeLessThanOrEqual(12 + 150 + 1);
  // The last one is reached by scrolling the stack.
  const last = copies.elements()[count - 1]!;
  last.scrollIntoView({ block: "nearest" });
  const { x, y, width, height } = last.getBoundingClientRect();
  const hit = document.elementFromPoint(x + width / 2, y + height / 2);
  expect(hit !== null && last.contains(hit)).toBe(true);
  await page.viewport(414, 896);
  await dismissCopies();
  writeText.mockRestore();
});
