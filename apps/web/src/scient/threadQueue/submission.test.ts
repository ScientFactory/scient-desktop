import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { CommandId } from "@t3tools/contracts/baseSchemas";
import { OrchestrationV2DispatchCommandError } from "@t3tools/contracts/orchestrationV2";
import {
  acknowledgeQueueSubmission,
  queueSubmissionId,
  rememberUploadedSubmission,
  uploadSubmissionKey,
  composerSubmissionMatchesDraft,
  retireRejectedQueueSubmission,
} from "./submission";
import { createEmptyThreadDraft } from "../../composerDraftStore";

function createLocalStorageStub(): Storage {
  const store = new Map<string, string>();
  return {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
    key: (index) => [...store.keys()][index] ?? null,
    get length() {
      return store.size;
    },
  };
}

const target = "environment-1:thread-1";
const payload = { text: "hello", attachments: [] };
const globals = globalThis as typeof globalThis & { localStorage?: Storage };
let originalLocalStorage: Storage | undefined;
const originalCrypto = globalThis.crypto;

beforeEach(() => {
  originalLocalStorage = globals.localStorage;
  globals.localStorage = createLocalStorageStub();
});

afterEach(() => {
  if (originalLocalStorage === undefined) delete globals.localStorage;
  else globals.localStorage = originalLocalStorage;
  Object.defineProperty(globalThis, "crypto", {
    value: originalCrypto,
    configurable: true,
    writable: true,
  });
});

/** Drops `crypto.subtle` the way a non-secure context (plain-HTTP remote access) does. */
function withoutWebCrypto() {
  Object.defineProperty(globalThis, "crypto", {
    value: { getRandomValues: originalCrypto.getRandomValues.bind(originalCrypto) },
    configurable: true,
    writable: true,
  });
}

describe("queueSubmissionId", () => {
  it("never replaces a restored identity when the payload changes or another window confirms it", async () => {
    const id = await queueSubmissionId(target, payload);
    expect(await queueSubmissionId(target, payload, id)).toBe(id);
    await expect(queueSubmissionId(target, { ...payload, model: "other" }, id)).rejects.toThrow();
    acknowledgeQueueSubmission(target, id);
    await expect(queueSubmissionId(target, payload, id)).rejects.toThrow();
    expect(localStorage.length).toBe(0);
    expect(await queueSubmissionId(target, payload)).not.toBe(id);
  });

  it("allows only an unchanged uploaded file retry in its original outstanding thread", async () => {
    const messageId = await queueSubmissionId(target, payload);
    const key = uploadSubmissionKey("saved", ["file"]);
    rememberUploadedSubmission(target, messageId, key);
    const restore = (thread: string, upload: string) =>
      queueSubmissionId(thread, { persisted: upload }, messageId, undefined, upload);
    expect(await restore(target, key)).toBe(messageId);
    await expect(restore(target, uploadSubmissionKey("changed", ["file"]))).rejects.toThrow();
    await expect(restore(target, uploadSubmissionKey("saved", ["other"]))).rejects.toThrow();
    await expect(restore("other", key)).rejects.toThrow();
    acknowledgeQueueSubmission(target, messageId);
    rememberUploadedSubmission(target, messageId, key);
    await expect(restore(target, key)).rejects.toThrow();
    expect(localStorage.length).toBe(0);
  });

  it("releases both file identities when an identical later send sees the first admission", async () => {
    const original = await queueSubmissionId(target, payload);
    const key = uploadSubmissionKey("saved", ["file"]);
    rememberUploadedSubmission(target, original, key);
    const next = await queueSubmissionId(
      target,
      { persisted: key },
      undefined,
      (id) => id === original,
      key,
    );
    expect(next).not.toBe(original);
    acknowledgeQueueSubmission(target, next);
    expect(localStorage.length).toBe(0);
  });

  it("gives a newly composed message a fresh identity when a dismissed send is visible", async () => {
    const first = await queueSubmissionId(target, payload);
    const admitted = (id: string) => id === first;
    expect(await queueSubmissionId(target, payload, first, admitted)).toBe(first);
    expect(await queueSubmissionId(target, payload, undefined, admitted)).not.toBe(first);
  });

  it("issues a new identity once the payload changes", async () => {
    const first = await queueSubmissionId(target, payload);
    expect(await queueSubmissionId(target, { ...payload, text: "hello again" })).not.toBe(first);
  });

  it("issues a new identity after the previous submission is acknowledged", async () => {
    const first = await queueSubmissionId(target, payload);
    acknowledgeQueueSubmission(target, first);
    expect(await queueSubmissionId(target, payload)).not.toBe(first);
  });

  it("scopes retries to the owning thread and environment", async () => {
    const first = await queueSubmissionId(target, payload);
    expect(await queueSubmissionId("environment-1:thread-2", payload)).not.toBe(first);
    expect(await queueSubmissionId("environment-2:thread-1", payload)).not.toBe(first);
    expect(await queueSubmissionId(target, payload)).toBe(first);
  });

  it("keeps working without Web Crypto, as on plain-HTTP remote access", async () => {
    withoutWebCrypto();
    const first = await queueSubmissionId(target, payload);
    expect(first).toMatch(/^qitem_/);
    expect(await queueSubmissionId(target, payload)).toBe(first);
    expect(await queueSubmissionId(target, { ...payload, text: "changed" })).not.toBe(first);
  });

  it("retains an earlier ambiguous submission while a different draft is submitted", async () => {
    const first = await queueSubmissionId(target, payload);
    const secondPayload = { ...payload, text: "new draft" };
    const second = await queueSubmissionId(target, secondPayload);
    expect(second).not.toBe(first);
    expect(await queueSubmissionId(target, payload)).toBe(first);
    acknowledgeQueueSubmission(target, second);
    expect(await queueSubmissionId(target, payload)).toBe(first);
    expect(await queueSubmissionId(target, secondPayload)).not.toBe(second);
  });
});

describe("retireRejectedQueueSubmission", () => {
  const refusal = (commandId: string, rejected: boolean) =>
    new OrchestrationV2DispatchCommandError({
      commandId: CommandId.make(commandId),
      commandType: "message.dispatch",
      message: "The thread refused this message.",
      ...(rejected ? { commandDisposition: "rejected" as const } : {}),
    });

  it("gives the same draft a new identity after a durable rejection", async () => {
    const first = await queueSubmissionId(target, payload);
    retireRejectedQueueSubmission(
      target,
      first,
      `composer-submission:${first}`,
      refusal(`composer-submission:${first}`, true),
    );
    expect(await queueSubmissionId(target, payload)).not.toBe(first);
  });

  it("keeps the identity when the failure may have followed a commit", async () => {
    const first = await queueSubmissionId(target, payload);
    const commandId = `composer-submission:${first}`;
    retireRejectedQueueSubmission(target, first, commandId, refusal(commandId, false));
    retireRejectedQueueSubmission(target, first, commandId, new Error("Lost acknowledgement"));
    // A rejection of some other command proves nothing about this one.
    retireRejectedQueueSubmission(target, first, commandId, refusal("another-command", true));
    expect(await queueSubmissionId(target, payload)).toBe(first);
  });
});

describe("accepted submission draft ownership", () => {
  it("ignores upload receipt metadata but never clears later typing or attachment changes", () => {
    const file = new File(["notes"], "notes.txt", { type: "text/plain" });
    const submitted = {
      ...createEmptyThreadDraft(),
      prompt: "inspect",
      files: [
        {
          type: "file" as const,
          id: "notes",
          name: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          file,
        },
      ],
    };
    const uploaded = {
      ...submitted,
      files: [{ ...submitted.files[0]!, uploadedAttachmentId: "upload-finished" }],
    };
    expect(composerSubmissionMatchesDraft(submitted, uploaded)).toBe(true);
    expect(
      composerSubmissionMatchesDraft(submitted, { ...uploaded, prompt: "late transcript" }),
    ).toBe(false);
    expect(composerSubmissionMatchesDraft(submitted, { ...uploaded, files: [] })).toBe(false);
    expect(
      composerSubmissionMatchesDraft(submitted, {
        ...uploaded,
        files: [
          { ...uploaded.files[0]!, file: new File(["different"], file.name, { type: file.type }) },
        ],
      }),
    ).toBe(false);
  });
});

it("preserves later settings and thread context while accepted content is cleaned up", () => {
  const submitted = createEmptyThreadDraft();
  expect(
    composerSubmissionMatchesDraft(submitted, { ...submitted, runtimeMode: "full-access" }),
  ).toBe(false);
  expect(composerSubmissionMatchesDraft(submitted, { ...submitted, interactionMode: "plan" })).toBe(
    false,
  );
});
