import { DocumentPersistenceCoordinator } from "@scientfactory/scient-document";
import { reconcileMarkdown, type MarkdownSaveIntent } from "@scientfactory/scient-markdown";
import { describe, expect, it, vi } from "vite-plus/test";

import { ScientProseMirrorSession } from "./session";

function harness(persist = vi.fn(async (_intent: MarkdownSaveIntent) => ({ revision: "r1" }))) {
  const read = vi.fn(async () => ({ source: "Original", revision: "r0" }));
  const coordinator = new DocumentPersistenceCoordinator({
    reconcile: reconcileMarkdown,
    source: "Original",
    revision: "r0",
    debounceMs: 60_000,
    write: persist,
    read,
    classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
  });
  const session = new ScientProseMirrorSession({
    source: "Original",
    revision: "r0",
    onUserSourceChange: (source) => coordinator.change(source),
  });
  coordinator.subscribe(() => session.synchronizePersistence(coordinator.getSnapshot()));
  /** Types `text` over the document's one paragraph. */
  const edit = (text: string) =>
    session.applyTransaction(
      session.state.tr.insertText(text, 1, session.state.doc.content.size - 1),
      "user",
    );
  const expectSaved = () =>
    expect(session.session.draftSource).toBe(session.session.baselineSource);
  return { session, coordinator, persist, read, edit, expectSaved };
}

describe("Markdown draft and persistence coherence", () => {
  it("cancels an obsolete debounced edit when undo returns to baseline", async () => {
    const h = harness();
    h.edit("Original!");
    h.edit("Original");
    expect(await h.coordinator.flushNow()).toBe(true);
    expect(h.persist).not.toHaveBeenCalled();
    expect(h.coordinator.getSnapshot().pending).toBe(false);
    h.expectSaved();
  });

  it("compensates an in-flight write after undo", async () => {
    let resolve!: (value: { revision: string }) => void;
    const first = new Promise<{ revision: string }>((complete) => {
      resolve = complete;
    });
    const persist = vi
      .fn(async (_intent: MarkdownSaveIntent) => ({ revision: "r2" }))
      .mockImplementationOnce(() => first);
    const h = harness(persist);
    h.edit("Original!");
    const flushed = h.coordinator.flushNow();
    h.edit("Original");
    resolve({ revision: "r1" });
    expect(await flushed).toBe(true);
    expect(persist.mock.calls.map(([intent]) => [intent.source, intent.expectedRevision])).toEqual([
      ["Original!", "r0"],
      ["Original", "r1"],
    ]);
    h.expectSaved();
  });

  it("keeps editing during conflict and resolves only against a rechecked disk snapshot", async () => {
    const persist = vi
      .fn(async (_intent: MarkdownSaveIntent) => ({ revision: "r2" }))
      .mockRejectedValueOnce("conflict");
    const h = harness(persist);
    h.read.mockResolvedValue({ source: "External", revision: "r-agent" });
    h.edit("Original!");
    expect(await h.coordinator.flushNow()).toBe(false);
    h.edit("Original!new");
    expect(h.session.session.conflict).toEqual({
      externalSource: "External",
      externalRevision: "r-agent",
    });
    expect(h.session.state.doc.textContent).toBe("Original!new");
    expect(await h.coordinator.resolveWithLocal("r-agent")).toBe(true);
    expect(h.persist).toHaveBeenLastCalledWith({
      source: "Original!new",
      mutationId: expect.any(String),
      expectedRevision: "r-agent",
      editVersion: 2,
    });
    h.expectSaved();
    expect(h.session.state.doc.textContent).toBe("Original!new");
    expect(h.session.session).toMatchObject({ baselineRevision: "r2", conflict: null });
    expect(h.read).toHaveBeenCalledTimes(2);
  });

  it("adopts a clean ordered refresh without creating a save loop", async () => {
    const h = harness();
    h.read.mockResolvedValue({ source: "External", revision: "r-agent" });
    await h.coordinator.refresh();
    expect(h.session.state.doc.textContent).toBe("External");
    expect(h.persist).not.toHaveBeenCalled();
    h.session.applyTransaction(h.session.state.tr.insertText("next ", 1), "user");
    await h.coordinator.flushNow();
    expect(h.persist.mock.calls[0]?.[0]).toMatchObject({
      source: "next External",
      expectedRevision: "r-agent",
    });
  });

  it("keeps a discarded draft recoverable after explicitly choosing disk", async () => {
    const persist = vi
      .fn(async (_intent: MarkdownSaveIntent) => ({ revision: "r2" }))
      .mockRejectedValueOnce("conflict");
    const h = harness(persist);
    h.read.mockResolvedValue({ source: "External", revision: "r-agent" });
    h.edit("Mine");
    await h.coordinator.flushNow();
    await h.coordinator.resolveWithDisk();
    expect(h.session.state.doc.textContent).toBe("External");
    expect(h.session.session).toMatchObject({
      draftSource: "External",
      baselineRevision: "r-agent",
      conflict: null,
    });
    expect(h.coordinator.restoreRecovery()).toBe(true);
    expect(h.session.state.doc.textContent).toBe("Mine");
    await h.coordinator.flushNow();
  });

  it("retains editor state while verification rebases unchanged disk bytes", async () => {
    const persist = vi
      .fn(async (_intent: MarkdownSaveIntent) => ({ revision: "r1" }))
      .mockRejectedValueOnce("conflict");
    const h = harness(persist);
    h.read.mockResolvedValue({ source: "Original", revision: "r-refreshed" });
    h.edit("Original!");
    const state = h.session.state;
    await h.coordinator.flushNow();
    expect(h.session.state).toBe(state);
    expect(h.persist.mock.calls[1]?.[0].expectedRevision).toBe("r-refreshed");
  });
});
