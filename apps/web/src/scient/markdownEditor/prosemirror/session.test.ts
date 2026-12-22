import { beginMarkdownSave, type MarkdownSaveIntent } from "@scientfactory/scient-markdown";
import { splitBlock } from "prosemirror-commands";
import { TextSelection } from "prosemirror-state";
import { describe, expect, it, vi } from "vite-plus/test";

import { scientMarkdownSchema } from "./schema";
import { ScientProseMirrorSession } from "./session";

describe("ScientProseMirrorSession", () => {
  it("preserves a leading BOM and CRLF through a first-heading edit and reopen", () => {
    const source = "\uFEFF# Title\r\n\r\nBody\r\n";
    const onUserSourceChange = vi.fn();
    const session = new ScientProseMirrorSession({
      source,
      revision: "sha256:before",
      onUserSourceChange,
    });

    expect(session.session.draftSource).toBe(source);
    expect(session.createSaveIntent()).toBeNull();
    expect(onUserSourceChange).not.toHaveBeenCalled();
    expect(session.state.doc.firstChild?.textContent).toBe("Title");
    session.applyTransaction(session.state.tr.insertText("Updated ", 1), "user");

    const expected = "\uFEFF# Updated Title\r\n\r\nBody\r\n";
    expect(session.session.draftSource).toBe(expected);
    expect(session.createSaveIntent()?.source).toBe(expected);
    const reopened = new ScientProseMirrorSession({ source: expected, revision: "sha256:after" });
    expect(reopened.state.doc.firstChild?.type.name).toBe("heading");
    expect(reopened.state.doc.firstChild?.textContent).toBe("Updated Title");
    expect(reopened.session.draftSource).toBe(expected);
    expect(reopened.createSaveIntent()).toBeNull();
  });

  it("projects a restored draft while retaining the authoritative CAS baseline", () => {
    const session = new ScientProseMirrorSession({
      source: "Local draft\n",
      authoritativeSource: "Disk\n",
      revision: "sha256:disk",
    });

    expect(session.state.doc.textContent).toBe("Local draft");
    expect(session.createSaveIntent()).toMatchObject({
      source: "Local draft\n",
      expectedRevision: "sha256:disk",
      editVersion: 1,
    });
  });

  it("ignores non-user document transactions for save intent", () => {
    const onUserSourceChange = vi.fn();
    const session = new ScientProseMirrorSession({
      source: "Paragraph\n",
      revision: "sha256:before",
      onUserSourceChange,
    });
    session.applyTransaction(session.state.tr.insertText("system ", 1, 1), "system");

    expect(onUserSourceChange).not.toHaveBeenCalled();
    expect(session.session.editVersion).toBe(0);
  });

  it("emits a revision-bound intent for a user-authored transaction", () => {
    const onUserSourceChange = vi.fn();
    const session = new ScientProseMirrorSession({
      source: "Paragraph\n",
      revision: "sha256:before",
      onUserSourceChange,
    });
    session.applyTransaction(session.state.tr.insertText("Edited ", 1, 1), "user");

    expect(onUserSourceChange).toHaveBeenCalledOnce();
    expect(onUserSourceChange).toHaveBeenCalledWith(
      "Edited Paragraph\n",
      expect.objectContaining({
        source: "Edited Paragraph\n",
        expectedRevision: "sha256:before",
        editVersion: 1,
      }),
      {
        basedOnSource: "Paragraph\n",
        patches: [{ start: 0, end: 0, replacement: "Edited " }],
        historyIntent: null,
        addToHistory: true,
      },
    );
  });

  it("adopts a clean external update without emitting user save intent", () => {
    const onUserSourceChange = vi.fn();
    const session = new ScientProseMirrorSession({
      source: "Before\n",
      revision: "sha256:before",
      onUserSourceChange,
    });

    expect(session.receiveExternalSource({ source: "After\n", revision: "sha256:after" })).toBe(
      "adopted",
    );
    expect(session.state.doc.textContent).toBe("After");
    expect(onUserSourceChange).not.toHaveBeenCalled();
  });

  it("retains a dirty local document when an external agent edit conflicts", () => {
    const session = new ScientProseMirrorSession({
      source: "Before\n",
      revision: "sha256:before",
    });
    session.applyTransaction(session.state.tr.insertText("Local ", 1, 1), "user");

    expect(session.receiveExternalSource({ source: "Agent\n", revision: "sha256:agent" })).toBe(
      "conflict",
    );
    expect(session.state.doc.textContent).toBe("Local Before");
    expect(session.session.conflict).toEqual({
      externalSource: "Agent\n",
      externalRevision: "sha256:agent",
    });
  });

  it("resolves an external conflict explicitly with disk or local source", () => {
    const disk = new ScientProseMirrorSession({ source: "Before\n", revision: "r0" });
    disk.applyTransaction(disk.state.tr.insertText("Local ", 1, 1), "user");
    disk.receiveExternalSource({ source: "Agent\n", revision: "r-agent" });
    disk.resolveExternalConflict("disk");
    expect(disk.state.doc.textContent).toBe("Agent");
    expect(disk.session.draftSource).toBe("Agent\n");
    expect(disk.session.baselineRevision).toBe("r-agent");

    const local = new ScientProseMirrorSession({ source: "Before\n", revision: "r0" });
    local.applyTransaction(local.state.tr.insertText("Local ", 1, 1), "user");
    local.receiveExternalSource({ source: "Agent\n", revision: "r-agent" });
    local.resolveExternalConflict("local");
    expect(local.state.doc.textContent).toBe("Local Before");
    expect(local.session.draftSource).toBe("Local Before\n");
    expect(local.session.baselineRevision).toBe("r-agent");
  });

  it("assigns distinct source identities when a user splits one source block", () => {
    const session = new ScientProseMirrorSession({
      source: "Beforeafter\n",
      revision: "sha256:before",
    });
    const selected = session.state.apply(
      session.state.tr.setSelection(TextSelection.create(session.state.doc, "Before".length + 1)),
    );
    let splitTransaction = selected.tr;
    expect(
      splitBlock(selected, (transaction) => {
        splitTransaction = transaction;
      }),
    ).toBe(true);
    session.applyTransaction(splitTransaction, "user");

    const identities: string[] = [];
    session.state.doc.forEach((node) => identities.push(String(node.attrs.sourceId)));
    expect(new Set(identities).size).toBe(2);
    expect(identities[0]).toMatch(/^source-/u);
    expect(identities[1]).toMatch(/^local-/u);
    expect(session.session.draftSource).toBe("Before\n\nafter\n");
  });

  it("projects an explicit source-mode edit and confirms it without another user callback", () => {
    const onUserSourceChange = vi.fn();
    const session = new ScientProseMirrorSession({
      source: "Before\n",
      revision: "r0",
      onUserSourceChange,
    });
    session.replaceUserSource("# After\n");
    const intent = onUserSourceChange.mock.calls[0]?.[1];
    expect(intent).toMatchObject({ source: "# After\n", expectedRevision: "r0", editVersion: 1 });
    expect(session.state.doc.firstChild?.type.name).toBe("heading");

    session.confirmSave(intent!, "r1");
    expect(session.session.baselineSource).toBe("# After\n");
    expect(session.session.baselineRevision).toBe("r1");
    expect(session.session.draftSource).toBe("# After\n");
    expect(onUserSourceChange).toHaveBeenCalledOnce();
  });

  it("rebases newer typing after an older save confirmation", () => {
    const intents: MarkdownSaveIntent[] = [];
    const session = new ScientProseMirrorSession({
      source: "zero\n",
      revision: "r0",
      onUserSourceChange: (_source, nextIntent) => {
        if (nextIntent) intents.push(nextIntent);
      },
    });
    session.applyTransaction(session.state.tr.insertText("one ", 1, 1), "user");
    session.applyTransaction(session.state.tr.insertText("two ", 1, 1), "user");
    session.confirmSave(intents[0]!, "r1");

    expect(beginMarkdownSave(session.session)).toMatchObject({
      source: "two one zero\n",
      expectedRevision: "r1",
      editVersion: 2,
    });
  });

  it("maps rich blocks to their current source ranges after preceding edits", () => {
    const session = new ScientProseMirrorSession({
      source: "# First\n\n## Second\n",
      revision: "r0",
      mode: "write",
    });
    session.applyTransaction(session.state.tr.insertText("Expanded ", 1, 1), "user");
    let secondHeadingPosition = -1;
    session.state.doc.descendants((node, position) => {
      if (node.type.name === "heading" && node.textContent === "Second") {
        secondHeadingPosition = position;
        return false;
      }
      return true;
    });

    const expectedSourceOffset = session.session.draftSource.indexOf("## Second");
    expect(session.sourceOffsetForDocumentPosition(secondHeadingPosition + 1)).toBe(
      expectedSourceOffset,
    );
    const mappedDocumentPosition = session.documentPositionForSourceOffset(
      expectedSourceOffset + 3,
    );
    expect(mappedDocumentPosition).toBe(secondHeadingPosition);
    expect(session.state.doc.nodeAt(mappedDocumentPosition!)?.textContent).toBe("Second");
  });

  it("maps selections exactly across hidden inline syntax", () => {
    const source = "Plain **bold** and [link](https://example.com) end\n";
    const session = new ScientProseMirrorSession({ source, revision: "r0", mode: "write" });
    const paragraphText = session.state.doc.child(0).textContent;
    expect(paragraphText).toBe("Plain bold and link end");
    const textPosition = (text: string) => 1 + paragraphText.indexOf(text);
    const bold = { anchor: textPosition("bold"), head: textPosition(" and") };
    const sourceBold = session.sourceSelectionForDocumentSelection(bold.anchor, bold.head);
    expect(sourceBold).toEqual({ anchor: source.indexOf("bold"), head: source.indexOf("**", 8) });
    expect(
      session.documentSelectionForSourceSelection(sourceBold!.anchor, sourceBold!.head),
    ).toEqual(bold);
    // Inside text, collapsed.
    const caret = session.sourceSelectionForDocumentSelection(
      textPosition("old"),
      textPosition("old"),
    );
    expect(caret).toEqual({ anchor: source.indexOf("old"), head: source.indexOf("old") });
    // Navigation offsets stay block-granular.
    expect(session.sourceOffsetForDocumentPosition(textPosition("old"))).toBe(0);
    // After a rich edit the mapping follows the current draft.
    session.applyTransaction(session.state.tr.insertText("Very ", 1, 1), "user");
    const edited = session.session.draftSource;
    const at = 1 + "Very Plain bold".indexOf("old");
    expect(session.sourceSelectionForDocumentSelection(at, at)).toEqual({
      anchor: edited.indexOf("old"),
      head: edited.indexOf("old"),
    });
  });

  it.each([false, true])("maps an exact block start to its owner (preceding edit: %s)", (edit) => {
    const session = new ScientProseMirrorSession({
      source: "![Plot][figure]\n\n[figure]: plot.png\n",
      revision: "r0",
    });
    if (edit) session.applyTransaction(session.state.tr.insertText("Before ", 1), "user");
    // Text inserted before a figure now occupies its own paragraph. The
    // definition remains the last block regardless of those preceding splits.
    const definitionPosition =
      session.state.doc.content.size - session.state.doc.lastChild!.nodeSize;
    expect(
      session.documentPositionForSourceOffset(session.session.draftSource.indexOf("[figure]:")),
    ).toBe(definitionPosition);
    expect(session.documentPositionForSourceOffset(session.session.draftSource.length)).toBe(
      definitionPosition,
    );
  });

  it("keeps current block ranges when an older save is confirmed", () => {
    const intents: MarkdownSaveIntent[] = [];
    const session = new ScientProseMirrorSession({
      source: "First\n\nSecond\n",
      revision: "r0",
      mode: "write",
      onUserSourceChange: (_source, intent) => {
        if (intent) intents.push(intent);
      },
    });
    session.applyTransaction(session.state.tr.insertText("One ", 1, 1), "user");
    session.applyTransaction(session.state.tr.insertText("Two ", 1, 1), "user");
    session.confirmSave(intents[0]!, "r1");
    let secondParagraphPosition = -1;
    session.state.doc.descendants((node, position) => {
      if (node.type.name === "paragraph" && node.textContent === "Second") {
        secondParagraphPosition = position;
        return false;
      }
      return true;
    });

    expect(session.sourceOffsetForDocumentPosition(secondParagraphPosition + 1)).toBe(
      session.session.draftSource.indexOf("Second"),
    );
  });

  it("keeps its earlier state when applying an edit throws", () => {
    const source = "Result \\(x\n+y\\).\n\nFollowing paragraph.\n";
    const published: string[] = [];
    let failNextRefusal = true;
    const onWritebackRefusal = vi.fn((pending: unknown) => {
      if (pending !== null && failNextRefusal) {
        failNextRefusal = false;
        throw new Error("listener failed");
      }
    });
    const session = new ScientProseMirrorSession({
      source,
      revision: "r0",
      onWritebackRefusal,
      onUserSourceChange: (next) => published.push(next),
    });
    const accepted = session.state;
    const heading = scientMarkdownSchema.nodes.heading!;
    // This edit is refused; recording the refusal throws part-way through the transaction.
    expect(() =>
      session.applyTransaction(
        session.state.tr.setBlockType(0, session.state.doc.firstChild!.nodeSize, heading, {
          level: 2,
        }),
        "user",
      ),
    ).toThrow("listener failed");
    expect(session.state).toBe(accepted);
    expect(session.pendingWriteback).toBeNull();
    expect(onWritebackRefusal).toHaveBeenLastCalledWith(null);
    expect(session.session.draftSource).toBe(source);
    expect(published).toEqual([]);
    // The next edit is built from, and applies to, the state the session kept.
    const position = session.state.doc.child(0).nodeSize + 1;
    session.applyTransaction(session.state.tr.insertText("New ", position), "user");
    expect(published).toEqual(["Result \\(x\n+y\\).\n\nNew Following paragraph.\n"]);
  });

  it("takes back held refused edits and shows the accepted text again", () => {
    const source = "Result \\(x\n+y\\).\n\nFollowing paragraph.\n";
    const onWritebackRefusal = vi.fn();
    const session = new ScientProseMirrorSession({ source, revision: "r0", onWritebackRefusal });
    const accepted = session.state;
    expect(session.revertRefusedEdit()).toBe(false);
    const heading = scientMarkdownSchema.nodes.heading!;
    session.applyTransaction(
      session.state.tr.setBlockType(0, session.state.doc.firstChild!.nodeSize, heading, {
        level: 2,
      }),
      "user",
    );
    expect(session.pendingWriteback).not.toBeNull();
    // A second edit while held still returns to the state before the first.
    session.applyTransaction(session.state.tr.insertText("!", 1), "user");
    expect(session.revertRefusedEdit()).toBe(true);
    expect(session.pendingWriteback).toBeNull();
    expect(onWritebackRefusal).toHaveBeenLastCalledWith(null);
    expect(session.state).toBe(accepted);
    expect(session.session.draftSource).toBe(source);
    expect(session.sourceOffsetForDocumentPosition(1)).toBe(0);
  });
});
