// oxlint-disable effecttsgo/node-builtin-import -- tests construct host-native OS file-open arguments before the Effect runtime exists.
import * as NodeOS from "node:os";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({ review: vi.fn() }));
vi.mock("./reviewOpenedConversation.ts", () => ({ reviewOpenedConversation: mocks.review }));
vi.mock("electron", async () => {
  const NodeEvents = await import("node:events");
  return {
    app: Object.assign(new NodeEvents.EventEmitter(), { whenReady: async () => {} }),
    dialog: { showErrorBox: vi.fn() },
  };
});

beforeEach(async () => {
  const { app } = await import("electron");
  app.removeAllListeners();
  vi.resetModules();
  mocks.review.mockReset();
  mocks.review.mockResolvedValue(null);
});

describe("file-only startup boundary", () => {
  it("defers managed startup until all pending previews finish", async () => {
    const { app } = await import("electron");
    const module = await import("./openedConversationFiles.ts");
    module.captureConversationFileOpens();
    app.emit("open-file", { preventDefault() {} }, "/tmp/first.scic");
    app.emit("open-file", { preventDefault() {} }, "/tmp/second.scic");
    const identity = { dev: "1", ino: "2", size: "3", mtimeNs: "4" };
    let cancel!: () => void;
    mocks.review.mockResolvedValueOnce(identity).mockReturnValueOnce(
      new Promise((resolve) => {
        cancel = () => resolve(null);
      }),
    );
    const onAccepted = vi.fn();
    let started = false;
    const startup = module
      .prepareConversationFileOpening({ deferStartupUntilReviewed: true, onAccepted })
      .then((value) => {
        started = value;
        return value;
      });
    await vi.waitFor(() => expect(mocks.review).toHaveBeenCalledTimes(2));
    expect(started).toBe(false);
    expect(onAccepted).toHaveBeenCalledWith("/tmp/first.scic", identity, false);
    cancel();
    expect(await startup).toBe(true);
  });
  it("a file accepted at a cold launch holds off the install at launch", async () => {
    const { app } = await import("electron");
    const module = await import("./openedConversationFiles.ts");
    const activation = await import("../automaticUpdates/launchActivation.ts");
    expect(activation.hasExternalActivation()).toBe(false);
    module.captureConversationFileOpens();
    app.emit("open-file", { preventDefault() {} }, "/tmp/accepted.scic");
    mocks.review.mockResolvedValue({ dev: "1", ino: "2", size: "3", mtimeNs: "4" });
    expect(await module.prepareConversationFileOpening()).toBe(true);
    // Queued in memory for the renderer, which a restart would lose.
    expect(activation.hasExternalActivation()).toBe(true);
  });
  it("rechecks handed-off file identity without a duplicate review", async () => {
    const directory = await NodeFSP.mkdtemp(
      NodePath.join(NodeOS.tmpdir(), "scient-approved-handoff-"),
    );
    try {
      const path = NodePath.join(directory, "conversation.scic");
      await NodeFSP.writeFile(path, "synthetic fixture");
      const stat = await NodeFSP.lstat(path, { bigint: true });
      const file = {
        path,
        readOnly: false as const,
        identity: {
          dev: String(stat.dev),
          ino: String(stat.ino),
          size: String(stat.size),
          mtimeNs: String(stat.mtimeNs),
        },
      };
      const module = await import("./openedConversationFiles.ts");
      module.captureConversationFileOpens();
      await module.installApprovedConversationFileHandoff([file]);
      expect(await module.prepareConversationFileOpening()).toBe(true);
      expect(mocks.review).not.toHaveBeenCalled();
      await NodeFSP.writeFile(path, "changed fixture contents");
      await expect(module.installApprovedConversationFileHandoff([file])).rejects.toThrow(
        "changed during development startup",
      );
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });
  it("cold cancellation refuses workspace startup and stages nothing", async () => {
    const { app } = await import("electron");
    const module = await import("./openedConversationFiles.ts");
    module.captureConversationFileOpens();
    app.emit("open-file", { preventDefault() {} }, "/tmp/example.scic");
    mocks.review.mockResolvedValue(null);
    expect(await module.prepareConversationFileOpening()).toBe(false);
    expect(module.takeOpenedConversationFileList()).toEqual([]);
    expect(mocks.review).toHaveBeenCalledWith("/tmp/example.scic", false);
  });
  it("captures an early second-instance request and preserves read-only mode", async () => {
    const { app } = await import("electron");
    const module = await import("./openedConversationFiles.ts");
    module.captureConversationFileOpens();
    const directory = NodeOS.tmpdir();
    const path = NodePath.join(directory, "hello world.scic");
    app.emit(
      "second-instance",
      {},
      ["scient", "--preview-conversation", NodeURL.pathToFileURL(path).href],
      directory,
    );
    mocks.review.mockResolvedValue(null);
    expect(await module.prepareConversationFileOpening()).toBe(false);
    expect(mocks.review).toHaveBeenCalledWith(path, true);
  });
  it("warm opens still pass through local review", async () => {
    const { app } = await import("electron");
    const module = await import("./openedConversationFiles.ts");
    module.captureConversationFileOpens();
    expect(await module.prepareConversationFileOpening()).toBe(true);
    mocks.review.mockResolvedValue(null);
    app.emit("open-file", { preventDefault() {} }, "/tmp/later.scic");
    await vi.waitFor(() => expect(mocks.review).toHaveBeenCalledWith("/tmp/later.scic", false));
    expect(module.takeOpenedConversationFileList()).toEqual([]);
  });
});
