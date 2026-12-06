import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../lib/runtime", () => ({ runtime: { runPromise: vi.fn() } }));
vi.mock("../../state/session", () => ({ readPreparedConnection: () => null }));

const { uploadConversationFile } = await import("./client");

class FakeUpload extends EventTarget {}

class FakeXhr extends EventTarget {
  static last: FakeXhr | null = null;
  readonly upload = new FakeUpload();
  readonly headers = new Map<string, string>();
  aborted = false;
  constructor() {
    super();
    FakeXhr.last = this;
  }
  open() {}
  setRequestHeader(name: string, value: string) {
    this.headers.set(name, value);
  }
  send() {}
  abort() {
    this.aborted = true;
    this.dispatchEvent(new Event("abort"));
  }
}

beforeEach(() => {
  FakeXhr.last = null;
  vi.stubGlobal("XMLHttpRequest", FakeXhr);
});

afterEach(() => vi.unstubAllGlobals());

const url = "http://127.0.0.1/api/scient/conversation-import/v1/upload/token";

describe("uploadConversationFile", () => {
  it("stops the transfer when cancelled", async () => {
    const controller = new AbortController();
    const done = uploadConversationFile(url, new File(["# Notes"], "notes.md"), {
      signal: controller.signal,
      onProgress: () => {},
    });
    expect(FakeXhr.last!.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    controller.abort();
    expect(FakeXhr.last!.aborted).toBe(true);
    await expect(done).rejects.toMatchObject({ name: "AbortError" });
  });
});
