import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const writeTextToClipboard = vi.fn();
const exportConversation = vi.fn();
const addToast = vi.fn();

vi.mock("../../hooks/useCopyToClipboard", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../hooks/useCopyToClipboard")>()),
  writeTextToClipboard,
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: addToast } }));
vi.mock("./client", () => ({ exportConversation }));

const { copyConversationMarkdown } = await import("./exportActions");

const threadRef = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("t1") };

beforeEach(() => {
  writeTextToClipboard.mockReset();
  exportConversation.mockReset();
  addToast.mockReset();
});

describe("conversation export delivery", () => {
  it("reports a copy that fails", async () => {
    exportConversation.mockRejectedValue(new Error("The conversation is too long to copy."));
    await copyConversationMarkdown(threadRef);
    expect(writeTextToClipboard).not.toHaveBeenCalled();
    expect(addToast).toHaveBeenCalledWith({
      type: "error",
      title: "Could not copy the conversation",
      description: "The conversation is too long to copy.",
    });

    exportConversation.mockResolvedValue({ file: null, text: "", warnings: [] });
    writeTextToClipboard.mockResolvedValue(false);
    await copyConversationMarkdown(threadRef);
    expect(addToast).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: "error", title: "Could not copy the conversation" }),
    );
  });
});
