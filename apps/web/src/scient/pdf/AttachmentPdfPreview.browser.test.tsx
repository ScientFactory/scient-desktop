import type {
  PdfSourceActions,
  PdfSourceDescriptor,
  PdfSourceResolution,
  PdfSourceResolver,
} from "@scientfactory/document-artifacts";
import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { render } from "../../../test/render";

const { assetUrlState } = vi.hoisted(() => ({
  assetUrlState: vi.fn((_environmentId: unknown, resource: unknown) =>
    resource === null
      ? { _tag: "Loading" as const, refresh: () => undefined }
      : {
          _tag: "Success" as const,
          url: "https://environment.test/attachment.pdf",
          expiresAt: 1,
          refresh: () => undefined,
        },
  ),
}));
const seen: {
  resolution?: PdfSourceResolution;
  source?: PdfSourceDescriptor;
  actions?: PdfSourceActions;
  mounts: number;
} = { mounts: 0 };

vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlState: assetUrlState as never,
}));
vi.mock(import("./ScientPdfReader"), async () => {
  const { useEffect } = await import("react");
  return {
    ScientPdfReader: ((props: {
      source: PdfSourceDescriptor;
      resolver: PdfSourceResolver;
      actions: PdfSourceActions;
    }) => {
      seen.resolution = props.resolver.useResolve(props.source);
      seen.source = props.source;
      seen.actions = props.actions;
      useEffect(() => {
        seen.mounts += 1;
      }, []);
      return null;
    }) as never,
  };
});

import { AttachmentPdfPreview } from "./AttachmentPdfPreview";

const environmentId = EnvironmentId.make("environment-1");

function setup() {
  assetUrlState.mockClear();
  delete seen.resolution;
  delete seen.source;
  delete seen.actions;
  seen.mounts = 0;
}

describe("attachment PDF preview", () => {
  it("keeps the same document while the caller rebuilds an equal locator", async () => {
    setup();
    const sent = { _tag: "sent" as const, threadId: "thread-1", attachmentId: "a-1" };
    await using screen = await render(
      <AttachmentPdfPreview environmentId={environmentId} fileName="paper.pdf" locator={sent} />,
    );
    const first = seen.source;
    await screen.rerender(
      <AttachmentPdfPreview
        environmentId={environmentId}
        fileName="paper.pdf"
        locator={{ ...sent }}
      />,
    );
    expect(seen.source).toBe(first);
    await screen.rerender(
      <AttachmentPdfPreview
        environmentId={environmentId}
        fileName="paper.pdf"
        locator={{ ...sent, attachmentId: "a-2" }}
      />,
    );
    expect(seen.source).not.toBe(first);
    expect(seen.source?.logicalDocumentKey).toBe("attachment:a-2");
  });
});
