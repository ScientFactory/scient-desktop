import { sha256 } from "@noble/hashes/sha2";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { act, render } from "../../../test/render";

import { PdfEditSession } from "./pdfEditSession";
import type { PdfEditPage } from "./pdfPageEdits";
import { PdfPageInsertion } from "./PdfPageInsertion";

describe("inserting PDF pages", () => {
  const importedPage: PdfEditPage = {
    id: "imported:0",
    sourceId: "imported",
    sourceIndex: 0,
    width: 300,
    height: 300,
    rotation: 0,
  };

  function fakeSession() {
    let finishLoading!: (pages: readonly PdfEditPage[]) => void;
    const loading = new Promise<readonly PdfEditPage[]>((resolve) => {
      finishLoading = resolve;
    });
    let pages: readonly PdfEditPage[] = [];
    const fake = {
      run: (operation: () => Promise<void>) => operation(),
      getSnapshot: () => ({ frame: { pages, selection: [] } }),
      loadFile: vi.fn(() => loading),
      releaseFile: vi.fn(),
      insert: vi.fn((inserted: readonly PdfEditPage[]) => {
        pages = inserted;
        return Promise.resolve();
      }),
      blank: vi.fn(() => Promise.resolve()),
    };
    return { session: fake as unknown as PdfEditSession, fake, finishLoading };
  }

  async function pickPdf(container: HTMLElement) {
    const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
    const transfer = new DataTransfer();
    transfer.items.add(new File(["%PDF-1.4"], "appendix.pdf", { type: "application/pdf" }));
    input.files = transfer.files;
    await act(() => input.dispatchEvent(new Event("change", { bubbles: true })));
  }

  const renderInsertion = (session: PdfEditSession) =>
    render(
      <PdfPageInsertion
        boundary={1}
        session={session}
        disabled={false}
        ensureReady={() => Promise.resolve(true)}
      />,
      { router: false },
    );

  it("releases a picked PDF when its insert form is cancelled, and keeps an inserted one", async () => {
    const cancelled = fakeSession();
    {
      await using screen = await renderInsertion(cancelled.session);
      await pickPdf(screen.container);
      await act(() => cancelled.finishLoading([importedPage]));
      await page.getByRole("button", { name: "Cancel" }).click();
      expect(cancelled.fake.releaseFile).toHaveBeenCalledWith("imported");
    }
    const inserted = fakeSession();
    await using screen = await renderInsertion(inserted.session);
    await pickPdf(screen.container);
    await act(() => inserted.finishLoading([importedPage]));
    await page.getByRole("button", { name: "Insert" }).click();
    await vi.waitFor(() => expect(inserted.fake.insert).toHaveBeenCalledWith([importedPage], 1));
    await screen.unmount();
    expect(inserted.fake.releaseFile).not.toHaveBeenCalled();
  });
});

describe("saving PDF page edits", () => {
  function onePagePdf(note = ""): Uint8Array {
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] >>",
    ];
    let source = "%PDF-1.4\n";
    const offsets: number[] = [];
    for (const [index, object] of objects.entries()) {
      offsets.push(source.length);
      source += `${index + 1} 0 obj\n${object}\nendobj\n`;
    }
    const xref = source.length;
    source += `xref\n0 4\n0000000000 65535 f \n${offsets
      .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
      .join("")}trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n${note}`;
    return new TextEncoder().encode(source);
  }

  const revision = (bytes: Uint8Array) =>
    "sha256:" + [...sha256(bytes)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

  // regression: page edits that start from a filled-in form's bytes saved against the file's revision.
  it("checks a save against the file on disk when editing starts from filled-in form bytes", async () => {
    const original = onePagePdf();
    const filled = onePagePdf("% the reader's form values");
    const persist = vi.fn(
      async (_bytes: Uint8Array, _expectedRevision: string, _operation: string) => ({
        path: "/synthetic/form.pdf",
        revision: "sha256:next",
        source: null,
        createdCopy: false,
      }),
    );
    const session = new PdfEditSession();
    session.configure(persist as never);
    await session.start(
      async () => filled,
      1,
      async () => original,
    );
    await session.rotate(90, [session.getSnapshot().frame.pages[0]!.id]);
    await vi.waitFor(() => expect(persist).toHaveBeenCalledOnce());
    expect(persist.mock.calls[0]![1]).toBe(revision(original));
    await session.reset();
  });
});
