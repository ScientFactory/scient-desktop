import "../../../index.css";

import { PDF_TEXT_PROFILE, PdfTarget } from "@scientfactory/document-artifacts";
import { EnvironmentId, PdfCitation, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { StrictMode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AssistantCitationChip } from "~/components/chat/AssistantCitationChip";
import { toastManager } from "~/components/ui/toast";
import { randomUUID } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useFileCitationTarget } from "~/scient/markdownEditor/fileCitationNavigation";

import { act, fakeTimers, render } from "../../../../test/render";
import { workspacePdfSource } from "../pdfSource";
import { ScientPdfReader } from "../ScientPdfReader";

import { pdfCitationHash } from "./pdfCitationNavigation";
import { blobResolver, pdfBytes } from "./pdfReaderTestKit";
import {
  clearPdfReveals,
  pdfRevealDocumentKey,
  pendingPdfReveal,
  requestPdfPageReveal,
} from "./pdfRevealRequests";
import { pdfDocumentIdentity } from "./pdfTextTarget";

const decodePdfCitation = Schema.decodeSync(PdfCitation);

describe("opening a PDF quote from its route", () => {
  const environmentId = EnvironmentId.make("environment-1");
  const ref: ScopedThreadRef = { environmentId, threadId: ThreadId.make("thread-1") };
  const source = workspacePdfSource({
    environmentId,
    fileName: "paper.pdf",
    workspaceRoot: "/project",
    relativePath: "papers/paper.pdf",
  });
  const quote: PdfCitation = {
    kind: "pdf",
    version: 1,
    environmentId,
    threadId: ref.threadId,
    target: PdfTarget.make({
      version: 1,
      document: pdfDocumentIdentity(source)!,
      material: null,
      extractor: { profile: PDF_TEXT_PROFILE, version: "6.2.108" },
      selector: {
        type: "text",
        pages: [
          {
            page: 1,
            viewBox: [0, 0, 612, 792],
            rotation: 0,
            userUnit: 1,
            pageTextHash: "b".repeat(64),
            start: 0,
            end: 5,
            quote: "Hello",
            prefix: "",
            suffix: "",
          },
        ],
      },
    }),
  };

  function Route(props: { href: string }) {
    useFileCitationTarget(ref, { href: props.href, key: "k1" }, "/project", (_id, run) => run());
    return null;
  }

  // A spy, not a module mock: the store and the closed-view store import each other, so a mock
  // that awaits the original module would wait on itself.
  function setup() {
    const openFile = vi.fn();
    const storeState = useRightPanelStore.getState;
    const store = vi
      .spyOn(useRightPanelStore, "getState")
      .mockImplementation(() => ({ ...storeState(), openFile }) as never);
    clearPdfReveals();
    return {
      openFile,
      [Symbol.dispose]() {
        store.mockRestore();
        clearPdfReveals();
      },
    };
  }

  it("opens the PDF once and keeps its reveal through React's development replay", async () => {
    using route = setup();
    const { openFile } = route;
    // Replay schedules abandonment during the first mount's cleanup.
    using _timers = fakeTimers();
    await using _screen = await render(
      <StrictMode>
        <Route href={`app://x/#${pdfCitationHash(quote)}`} />
      </StrictMode>,
    );
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(openFile).toHaveBeenCalledTimes(1);
    expect(openFile).toHaveBeenCalledWith(ref, "papers/paper.pdf");
    expect(pendingPdfReveal(pdfRevealDocumentKey(source))).toEqual({
      id: expect.any(Number),
      target: quote.target,
    });
  });

  it("abandons a waiting quote when the conversation is left", async () => {
    using _route = setup();
    await using screen = await render(<Route href={`app://x/#${pdfCitationHash(quote)}`} />);
    using _timers = fakeTimers();
    await screen.unmount();
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(pendingPdfReveal(pdfRevealDocumentKey(source))).toBeNull();
  });
});

describe("PDF quote chips", () => {
  const quote = decodePdfCitation({
    kind: "pdf",
    version: 1,
    environmentId: "environment",
    threadId: "thread",
    target: {
      version: 1,
      document: {
        authority: "environment",
        logicalDocumentKey: "workspace:/project/papers/smith-2024.pdf",
        title: "smith-2024.pdf",
        fileName: "smith-2024.pdf",
        locator: {
          _tag: "workspace",
          workspaceRoot: "/project",
          relativePath: "papers/smith-2024.pdf",
        },
      },
      material: null,
      extractor: { profile: "pdfjs-text-layer-utf16-eol-v1", version: "6.2.108" },
      selector: {
        type: "text",
        pages: [
          {
            page: 2,
            viewBox: [0, 0, 612, 792],
            rotation: 0,
            userUnit: 1,
            pageTextHash: "e".repeat(64),
            start: 0,
            end: 27,
            quote: "the coupling\nconstant rises",
            prefix: "",
            suffix: "",
          },
        ],
      },
    },
  });

  // The composer chip differs only in its link's styling, so one surface covers both.
  it("names the PDF and page and opens it", async () => {
    await using screen = await render(<AssistantCitationChip citation={quote} sentMessage />);
    const { container } = screen;
    const chip = container.querySelector<HTMLElement>("[data-pdf-citation-chip]");
    expect(chip).not.toBeNull();
    expect(container.querySelector("[data-assistant-citation-chip]")).toBeNull();
    const link = container.querySelector<HTMLAnchorElement>("a")!;
    expect(link.textContent).toContain("smith-2024.pdf · p. 2 · the coupling constant rises");
    expect(link.getAttribute("aria-label")).toContain("View cited papers/smith-2024.pdf");
    expect(link.getAttribute("href")).toBe(
      `/${EnvironmentId.make("environment")}/thread#${pdfCitationHash(quote)}`,
    );

    await userEvent.hover(link);
    await expect.element(page.getByRole("tooltip")).toBeVisible();
    const popup = page.getByRole("tooltip").element();
    expect(popup.textContent).toContain("smith-2024.pdf");
    expect(popup.textContent).toContain("papers/smith-2024.pdf");
    expect(popup.textContent).toContain("PDF, p. 2");
    expect(popup.textContent).toContain("the coupling constant rises");

    await userEvent.click(link);
    await vi.waitFor(() => expect(screen.router?.state.location.hash).toBe(pdfCitationHash(quote)));
  });
});

describe("Showing a cited page", () => {
  const PAGES = [["Cover"], ["Preface"], ["Chapter one"], ["Chapter one, continued"], ["Notes"]];
  // Pages 1 and 2 are numbered i and ii; from page 3 on, 1, 2, 3.
  const LABELS = "/PageLabels << /Nums [0 << /S /r >> 2 << /S /D >>] >>";

  function setup() {
    const stack = new DisposableStack();
    clearPdfReveals();
    stack.defer(() => clearPdfReveals());
    const urls = new Set<string>();
    stack.defer(() => {
      for (const url of urls) URL.revokeObjectURL(url);
    });
    const source = workspacePdfSource({
      environmentId: EnvironmentId.make("environment-1"),
      fileName: "book.pdf",
      workspaceRoot: "/project",
      relativePath: `books/${randomUUID()}.pdf`,
    });
    const reader = (labels: string) => (
      <div style={{ width: "min(800px, 100vw)", height: "100dvh", display: "flex" }}>
        <ScientPdfReader source={source} resolver={blobResolver(pdfBytes(PAGES, labels), urls)} />
      </div>
    );
    return { source, reader, [Symbol.dispose]: () => stack.dispose() };
  }

  const pageNumber = () => page.getByRole("textbox", { name: "Page number" });

  it("goes to the page printed with the cited number, not the page with that number", async () => {
    using fixture = setup();
    requestPdfPageReveal(pdfRevealDocumentKey(fixture.source), "2");
    await using _screen = await render(fixture.reader(LABELS));
    await expect.element(pageNumber()).toHaveValue("4");
  });

  it("goes to the page with that number when the PDF prints none, and says when there is none", async () => {
    using fixture = setup();
    using notices = vi.spyOn(toastManager, "add");
    requestPdfPageReveal(pdfRevealDocumentKey(fixture.source), "3");
    await using _screen = await render(fixture.reader(""));
    await expect.element(pageNumber()).toHaveValue("3");

    await act(async () => {
      requestPdfPageReveal(pdfRevealDocumentKey(fixture.source), "xii");
    });
    await vi.waitFor(() =>
      expect(notices).toHaveBeenCalledWith(
        expect.objectContaining({ title: "This PDF has no page xii" }),
      ),
    );
    await expect.element(pageNumber()).toHaveValue("3");
  });
});
