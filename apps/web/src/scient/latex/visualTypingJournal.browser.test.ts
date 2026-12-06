import { Schema } from "@tiptap/pm/model";
import { describe, expect, it, vi } from "vite-plus/test";
import { indexedDbDocumentInputs } from "../markdownEditor/persistence/documentInputCheckpoint";
import { createVisualTypingJournal, prepareVisualTypingRecovery } from "./visualTypingJournal";
import { typingDraftIdentity } from "./visualTyping";

const schema = new Schema({
  nodes: { doc: { content: "paragraph*" }, paragraph: { content: "text*" }, text: {} },
});
const paragraph = (text: string) => schema.node("paragraph", null, schema.text(text));
let sequence = 0;
async function _cleanupFixture0(_fixture: _Fixture) {
  vi.restoreAllMocks();
  localStorage.clear();
}

describe("incremental unconverted writing recovery", () => {
  it("imports durable writing before retiring its journal and preserves a different legacy copy", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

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
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

    const key = `journal-test:${++sequence}`;
    const journal = createVisualTypingJournal(key);
    const doc = schema.node("doc", null, [paragraph("Saved")]);
    await journal.checkpoint("Saved", doc);
    await journal.confirm();
    await prepareVisualTypingRecovery(key);
    expect(typingDraftIdentity(key)).toBeNull();
    expect(await indexedDbDocumentInputs.read(`latex-visual:${key}`)).toBeUndefined();
  });
  it("releases clean data on close while retaining unconverted writing", async () => {
    await using _fixture = _createFixture();
    _fixture.cleanup.defer(() => _cleanupFixture0(_fixture));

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

function _createFixture() {
  const stack = new AsyncDisposableStack();
  const cleanup = new AsyncDisposableStack();
  return {
    stack,
    cleanup,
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
