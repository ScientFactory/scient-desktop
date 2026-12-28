import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScientDocumentPdfPublished } from "@t3tools/contracts/scientDocumentExport";
import { mSource } from "gt-react";
import { describe, expect, it, vi } from "vite-plus/test";

import { useRightPanelStore } from "~/rightPanelStore";

import { documentPdfSavedNotice } from "./documentPdfDelivery";

const published = {
  title: "Report",
  warnings: [],
  source: {
    _tag: "generated-pdf",
    authority: "local",
    fileName: "internal-revision-name.pdf",
    artifactId: "artifact-1",
    revisionId: "revision-1",
  },
} as unknown as ScientDocumentPdfPublished;

describe("document PDF delivery", () => {
  it("opens the PDF in the thread that owns the editor, after switching threads", () => {
    const owner = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("owner") };
    const openScient = vi.spyOn(useRightPanelStore.getState(), "openScient");
    const navigate = vi.fn(async (_target: unknown) => undefined);
    const notice = documentPdfSavedNotice({
      delivery: { _tag: "delivered", title: "Export saved", description: "/tmp/Report.pdf" },
      published,
      threadRef: owner,
      navigate: navigate as never,
      m: mSource,
    });
    expect(notice).toMatchObject({
      type: "success",
      title: "Export saved",
      description: "/tmp/Report.pdf",
      actionProps: { children: "Open" },
    });
    // The user moves to another thread before choosing Open.
    void navigate({ to: "/$environmentId/$threadId", params: { threadId: "other" } });
    notice.actionProps.onClick();
    expect(openScient).toHaveBeenCalledWith(owner, expect.anything());
    expect(navigate).toHaveBeenLastCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: owner.environmentId, threadId: owner.threadId },
    });
    openScient.mockRestore();
  });
});
