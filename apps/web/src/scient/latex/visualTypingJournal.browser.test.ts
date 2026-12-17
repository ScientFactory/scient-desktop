import { Schema } from "@tiptap/pm/model";
import { describe, expect, it, vi } from "vite-plus/test";
import { indexedDbDocumentInputs } from "../markdownEditor/persistence/documentInputCheckpoint";
import { createVisualTypingJournal, prepareVisualTypingRecovery } from "./visualTypingJournal";
import {
  parseTypingDraft,
  readTypingDraft,
  retainTypingDraft,
  typingDraftIdentity,
} from "./visualTyping";

const schema = new Schema({
  nodes: { doc: { content: "paragraph*" }, paragraph: { content: "text*" }, text: {} },
});
const paragraph = (text: string) => schema.node("paragraph", null, schema.text(text));
let sequence = 0;
function clearTestState() {
  vi.restoreAllMocks();
  localStorage.clear();
}

describe("incremental unconverted writing recovery", () => {
  it("recovers a book larger than the synchronous storage quota after a restart", async () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const key = `journal-test:${++sequence}`;
    const base = "A chapter. ".repeat(100_000);
    const text = "Text 🌊 and an equation. ".repeat(180_000);
    const doc = schema.node("doc", null, [paragraph(text)]);
    const journal = createVisualTypingJournal(key);
    expect(await journal.checkpoint(base, doc)).toBe(true);
    await journal.release();
    await prepareVisualTypingRecovery(key);
    expect(readTypingDraft(key)).toEqual({ baseSource: base, content: doc.toJSON() });
    expect(await indexedDbDocumentInputs.read(`latex-visual:${key}`)).toBeUndefined();
    const identity = typingDraftIdentity(key)!;
    expect(identity.length).toBeLessThan(text.length);
    expect(parseTypingDraft(identity.slice(0, -10))).toBeNull();
    expect(parseTypingDraft("deflate-v1:9999999999:")).toBeNull();
    expect(retainTypingDraft(key, base, doc)).toBe(identity);
    expect(retainTypingDraft(key, "other", doc)).toBeNull();
    expect(typingDraftIdentity(key)).toBe(identity);
  });

  it("keeps the journal if startup storage cannot retain the copy", async () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const key = `journal-test:${++sequence}`;
    const journal = createVisualTypingJournal(key);
    const doc = schema.node("doc", null, [paragraph("My work")]);
    expect(await journal.checkpoint("Base", doc)).toBe(true);
    vi.spyOn(Storage.prototype, "setItem").mockImplementationOnce(() => {});
    const offer = await prepareVisualTypingRecovery(key);
    expect(offer?.recovery).toMatchObject({ text: "My work", parked: false, source: null });
    const newer = schema.node("doc", null, [paragraph("Later")]);
    expect(await journal.checkpoint("Base", newer)).toBe(true);
    expect(await offer?.discard()).toBe(false);
    await prepareVisualTypingRecovery(key);
    expect(readTypingDraft(key)?.content).toEqual(newer.toJSON());
  });

  it("imports durable writing before retiring its journal and preserves a different legacy copy", async () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const key = `journal-test:${++sequence}`;
    const journal = createVisualTypingJournal(key);
    const doc = schema.node("doc", null, [paragraph("Retained writing")]);
    expect(await journal.checkpoint("Baseline", doc)).toBe(true);
    const original = await indexedDbDocumentInputs.read(`latex-visual:${key}`);
    const foreign = JSON.stringify({
      baseSource: "Foreign baseline",
      content: schema.node("doc", null, [paragraph("Other window")]).toJSON(),
    });
    localStorage.setItem(`scient:latex-visual-draft:typing:${key}`, foreign);
    await prepareVisualTypingRecovery(key);
    expect(typingDraftIdentity(key)).toBe(foreign);
    expect(localStorage.getItem(`scient:latex-visual-draft:recovered:${key}`)).toContain(
      "Retained writing",
    );
    expect(await indexedDbDocumentInputs.read(`latex-visual:${key}`)).toBeUndefined();
    // The old live writer has lost its token and cannot overwrite a new opener.
    expect(
      await journal.checkpoint("Baseline", schema.node("doc", null, [paragraph("Later")])),
    ).toBe(false);
    expect(original?.checkpoint.pending).toBe(true);
  });
  it("does not reopen accepted input as unsaved work", async () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const key = `journal-test:${++sequence}`;
    const journal = createVisualTypingJournal(key);
    const doc = schema.node("doc", null, [paragraph("Saved")]);
    await journal.checkpoint("Saved", doc);
    await journal.confirm();
    await prepareVisualTypingRecovery(key);
    expect(typingDraftIdentity(key)).toBeNull();
    expect(await indexedDbDocumentInputs.read(`latex-visual:${key}`)).toBeUndefined();
  });
  it("lets a closing editor finish before the next opening reads its writing", async () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const key = `journal-test:${++sequence}`;
    const closing = createVisualTypingJournal(key);
    await closing.checkpoint("Base", schema.node("doc", null, [paragraph("Saved")]));
    const steps: string[] = [];
    const { read, replace } = indexedDbDocumentInputs;
    vi.spyOn(indexedDbDocumentInputs, "read").mockImplementation((input) => {
      steps.push("read");
      return read(input);
    });
    vi.spyOn(indexedDbDocumentInputs, "replace").mockImplementationOnce(async (...update) => {
      const accepted = await replace(...update);
      steps.push("accepted");
      return accepted;
    });
    const accepted = closing.confirm();
    await prepareVisualTypingRecovery(key);
    expect(await accepted).toBe(true);
    expect(steps).toEqual(["accepted", "read"]);
    expect(typingDraftIdentity(key)).toBeNull();
  });
  it("keeps what a still open editor writes while another view opens the document", async () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const key = `journal-test:${++sequence}`;
    const open = createVisualTypingJournal(key);
    await open.checkpoint("Base", schema.node("doc", null, [paragraph("First")]));
    const { read } = indexedDbDocumentInputs;
    const newer = schema.node("doc", null, [paragraph("First and second")]);
    let stored: boolean | undefined;
    vi.spyOn(indexedDbDocumentInputs, "read").mockImplementationOnce(async (input) => {
      const found = await read(input);
      stored = await open.checkpoint("Base", newer);
      return found;
    });
    await prepareVisualTypingRecovery(key);
    expect(stored).toBe(true);
    const kept = await indexedDbDocumentInputs.read(`latex-visual:${key}`);
    expect(parseTypingDraft(kept!.snapshot)?.content).toEqual(newer.toJSON());
  });
  it("releases clean data on close while retaining unconverted writing", async () => {
    using _cleanup = { [Symbol.dispose]: clearTestState };
    const key = `journal-test:${++sequence}`;
    const journal = createVisualTypingJournal(key);
    const doc = schema.node("doc", null, [paragraph("Pending")]);
    await journal.checkpoint("Baseline", doc);
    await journal.release();
    expect((await indexedDbDocumentInputs.read(`latex-visual:${key}`))?.checkpoint.pending).toBe(
      true,
    );
    await journal.confirm();
    await journal.release();
    expect(await indexedDbDocumentInputs.read(`latex-visual:${key}`)).toBeUndefined();
  });
});
