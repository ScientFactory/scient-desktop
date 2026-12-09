import {
  render as _fixtureRender,
  type Screen,
  stubGlobal as _fixtureStubGlobal,
  act,
} from "../../../test/render";

import {
  EnvironmentId,
  MessageId,
  ThreadId,
  type ConversationExportFormat,
  type ScientConversationExportPreparation,
} from "@t3tools/contracts";

import { describe, expect, it, vi } from "vite-plus/test";

const prepareConversationExport = vi.fn();
const exportConversation = vi.fn();
const prepareConversationWordDiagrams = vi.fn();
vi.mock("./client", async (original) => ({
  ...(await original<typeof import("./client")>()),
  prepareConversationExport,
  exportConversation,
  prepareConversationWordDiagrams,
}));
const readPandocTool = vi.fn();
const installPandocTool = vi.fn();
vi.mock("../wordExport/client", async (original) => ({
  ...(await original<typeof import("../wordExport/client")>()),
  readPandocTool,
  installPandocTool,
}));

const { ConversationExportDialogHost, requestConversationExport } =
  await import("./ConversationExportDialog");
const { handleConversationExportMenuAction } = await import("./menu");
const { buildThreadActionMenuItems } = await import("../../components/threadActionMenu.logic");
const { toastManager } = await import("../../components/ui/toast");

const threadRef = {
  environmentId: EnvironmentId.make("local"),
  threadId: ThreadId.make("thread-1"),
};
const everyFormat = (["markdown", "pdf", "docx", "scic"] as const).map((format) => ({
  format,
  available: true,
  unavailableReason: null,
}));
const preparation: ScientConversationExportPreparation = {
  threadId: ThreadId.make("thread-1"),
  title: "Study",
  formats: [{ format: "markdown", available: true, unavailableReason: null }],
  messageCount: 2,
  attachmentCount: 0,
  workLogEntryCount: 2,
  reasoningCount: 1,
  runningTurnOmitted: false,
  messages: [
    {
      messageId: MessageId.make("m1"),
      n: 1,
      role: "user",
      createdAt: "2026-09-27T10:00:00.000Z",
      excerpt: "Hi",
    },
    {
      messageId: MessageId.make("m2"),
      n: 2,
      role: "assistant",
      createdAt: "2026-09-27T10:01:00.000Z",
      excerpt: "Hello",
    },
  ],
};

function pandocStatus(installed = false) {
  return {
    version: "3.11",
    installed,
    canInstall: true,
    unavailableReason: null,
    downloadBytes: 41_832_712,
    install: {
      state: installed ? "ready" : "idle",
      bytesReceived: null,
      totalBytes: null,
      failureReason: null,
      updatedAtEpochMs: 1,
    },
  };
}

async function _setupFixture0(_fixture: _Fixture) {
  prepareConversationExport.mockReset();
  exportConversation.mockReset();
  prepareConversationWordDiagrams
    .mockReset()
    .mockResolvedValue({ sourceDigest: `sha256:${"a".repeat(64)}`, diagrams: [] });
  readPandocTool.mockReset();
  readPandocTool.mockResolvedValue(pandocStatus());
  installPandocTool.mockReset();
  _fixture.container = document.createElement("div");
  document.body.append(_fixture.container);
  _fixture.root0 = _fixture.stack.use(
    await _fixtureRender(null, { container: _fixture.container, router: false }),
  );
}

async function _cleanupFixture1(_fixture: _Fixture) {
  await act(async () => await _fixture.root0.unmount());
  _fixture.container.remove();
  vi.unstubAllGlobals();
}

async function flush() {
  await act(async () => {
    await Promise.resolve();
  });
}

async function renderHost(_fixture: _Fixture) {
  await act(async () => await _fixture.root0.rerender(<ConversationExportDialogHost />));
}

async function open(format: ConversationExportFormat = "markdown") {
  await act(async () => requestConversationExport(threadRef, format));
  await flush();
}

function dialog() {
  return document.querySelector<HTMLElement>('[role="dialog"]');
}

function switches() {
  return [...document.querySelectorAll<HTMLElement>('[role="switch"]')];
}

function button(name: string) {
  return [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (candidate) => candidate.textContent === name || candidate.getAttribute("aria-label") === name,
  );
}

async function click(target: HTMLElement) {
  await act(async () => target.click());
  await flush();
}

describe("ConversationExportDialog", () => {
  it("opens each Export submenu entry as its own dialog, with no format switcher", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    prepareConversationExport.mockResolvedValue({ ...preparation, formats: everyFormat });
    await renderHost(_fixture);
    const titles: string[] = [];
    for (const format of ["markdown", "pdf", "docx", "scic"]) {
      await act(async () => {
        expect(handleConversationExportMenuAction(`export-conversation:${format}`, threadRef)).toBe(
          true,
        );
      });
      await flush();
      titles.push(dialog()?.querySelector('[data-slot="dialog-title"]')?.textContent ?? "");
      expect(dialog()?.querySelector("[aria-pressed]")).toBeNull();
    }
    expect(titles).toEqual([
      "Export as Markdown",
      "Export as PDF",
      "Export as Word",
      "Export as Scient file",
    ]);
    expect(handleConversationExportMenuAction("copy-path", threadRef)).toBe(false);
  });

  it("shows the Pandoc requirement for Word, with no Save, and continues once installed", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    prepareConversationExport.mockResolvedValueOnce(preparation);
    prepareConversationExport.mockResolvedValueOnce({
      ...preparation,
      formats: [
        ...preparation.formats,
        { format: "docx", available: true, unavailableReason: null },
      ],
    });
    installPandocTool.mockResolvedValue(pandocStatus(true));
    await renderHost(_fixture);
    await open("docx");
    await flush();

    expect(document.body.textContent).toContain(
      "Word export needs Pandoc (40 MB, one-time download).",
    );
    expect(switches()).toHaveLength(0);
    expect(button("Save .docx")).toBeUndefined();
    await click(button("Install Pandoc")!);

    expect(installPandocTool).toHaveBeenCalledWith(threadRef.environmentId);
    expect(prepareConversationExport).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain("Pandoc");
    expect(switches()).toHaveLength(2);
    exportConversation.mockResolvedValue({ file: null, text: null, warnings: [] });
    await click(button("Save .docx")!);
    expect(prepareConversationWordDiagrams).toHaveBeenCalledOnce();
    expect(exportConversation.mock.calls[0]?.[1]).toMatchObject({
      format: "docx",
      options: { range: { _tag: "whole" } },
      diagramCapture: { sourceDigest: `sha256:${"a".repeat(64)}`, diagrams: [] },
    });
  });
});

describe("Copy ▸ Conversation as Markdown", () => {
  it("copies the default Markdown from the thread menu and confirms it", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture1(_fixture));
    await _setupFixture0(_fixture);

    const writeText = vi.fn().mockResolvedValue(undefined);
    _fixture.stack.use(_fixtureStubGlobal("navigator", { ...navigator, clipboard: { writeText } }));
    const addToast = vi.spyOn(toastManager, "add");
    await renderHost(_fixture);
    exportConversation.mockResolvedValue({
      file: null,
      text: "# Study\n\nHi",
      warnings: [],
    });
    const items = buildThreadActionMenuItems({
      canOperate: true,
      branch: null,
      projectFilter: null,
      isPinned: false,
      isSettled: false,
      autoSettleEnabled: true,
      isSnoozed: false,
      canSnoozeNow: true,
      isRegeneratingTitle: false,
      isRunning: false,
      hasCompletedRun: true,
      supports: {
        settlement: false,
        autoSettleOptOut: false,
        snooze: false,
        pinning: false,
        titleRegeneration: false,
      },
      snoozePresets: [],
    });
    const entry = items
      .find((item) => item.id === "copy")
      ?.children?.find((child) => child.label === "Conversation as Markdown");
    expect(entry).toBeDefined();

    await act(async () => {
      expect(handleConversationExportMenuAction(entry!.id, threadRef)).toBe(true);
    });
    await flush();

    expect(exportConversation).toHaveBeenCalledOnce();
    expect(exportConversation.mock.calls[0]?.[0]).toBe(threadRef.environmentId);
    expect(exportConversation.mock.calls[0]?.[1]).toMatchObject({
      threadId: threadRef.threadId,
      format: "markdown",
      delivery: "clipboard",
      options: {
        includeWorkLog: false,
        includeReasoning: false,
        range: { _tag: "whole" },
        markdownPackaging: "text",
      },
    });
    expect(writeText).toHaveBeenCalledWith("# Study\n\nHi");
    expect(addToast).toHaveBeenCalledWith({ type: "success", title: "Markdown copied" });
    // Copying opens no dialog.
    expect(dialog()).toBeNull();
    addToast.mockRestore();
  });
});

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    container: undefined! as HTMLDivElement,
    stack,
    cleanup,
    root0: undefined! as Screen,
    async [Symbol.asyncDispose]() {
      try {
        await cleanup.disposeAsync();
      } finally {
        await stack.disposeAsync();
      }
    },
  };
}
type _Fixture = ReturnType<typeof _createFixture>;
