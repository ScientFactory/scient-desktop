import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ComposerCitation, OfficeCitation } from "@t3tools/contracts/fileCitations";
import { createRef, type RefObject } from "react";
import { page } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import type { ChatComposerHandle } from "~/components/chat/ChatComposer";
import { ComposerHandleContext } from "~/composerHandleContext";
import { useRightPanelStore } from "~/rightPanelStore";
import { act, fakeTimers, render } from "../../../test/render";
import { OfficeFileContext, openOfficeCitation } from "./officeQuote";
import { ScientOfficeReader, type OfficeReaderDocument } from "./ScientOfficeReader";
import "~/index.css";

const texts = ["Cover letter", "The study and the study design", "Results of the study"];

function fakeDocument(): OfficeReaderDocument {
  return {
    kind: "document",
    pages: texts.map(() => ({ width: 400, height: 520 })),
    paint: async () => {},
    thumbnail: async () => {},
    find: async (query) =>
      texts.flatMap((text, index) => {
        const count = text.toLowerCase().split(query.toLowerCase()).length - 1;
        return count ? [{ index, count }] : [];
      }),
  };
}

it("quotes selected text with its page, and shows a quote opened from the chat on its page", async () => {
  const citeText = vi.fn<(citation: ComposerCitation) => boolean>(() => true);
  const composerRef = { current: { citeText } as unknown as ChatComposerHandle };
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
  await using _screen = await render(
    <ComposerHandleContext value={composerRef as RefObject<ChatComposerHandle | null>}>
      <OfficeFileContext value={{ citeThread: thread, cwd: "/project", path: "notes/study.docx" }}>
        <div style={{ display: "flex", height: 600, width: 700 }}>
          <ScientOfficeReader
            document={fakeDocument()}
            scrollRef={createRef()}
            overlay={(index) => (
              <div className="absolute inset-0 select-text text-[20px]">
                <span>{texts[index]}</span>
              </div>
            )}
            onError={(error) => {
              throw error;
            }}
          />
        </div>
      </OfficeFileContext>
    </ComposerHandleContext>,
    { router: false },
  );
  const span = await vi.waitFor(() => {
    const found = [...document.querySelectorAll("span")].find(
      (node) => node.textContent === texts[1],
    );
    expect(found).toBeDefined();
    return found!;
  });
  const text = span.firstChild as Text;
  const range = document.createRange();
  range.setStart(text, 4);
  range.setEnd(text, 9);
  const box = range.getBoundingClientRect();
  const at = { clientX: box.right, clientY: box.bottom - 2, button: 0, isPrimary: true };
  await act(async () => {
    span.dispatchEvent(new PointerEvent("pointerdown", { ...at, bubbles: true }));
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    window.dispatchEvent(new PointerEvent("pointerup", at));
    window.dispatchEvent(new MouseEvent("mouseup", { ...at, detail: 1 }));
  });
  await page.getByRole("button", { name: "Ask in chat", exact: true }).click();
  expect(citeText).toHaveBeenCalledOnce();
  expect(citeText.mock.calls[0]![0]).toMatchObject({
    kind: "office",
    cwd: "/project",
    path: "notes/study.docx",
    unit: "page",
    page: 2,
    text: "study",
  });

  const quote = { ...(citeText.mock.calls[0]![0] as OfficeCitation), page: 3, text: "Results" };
  await act(() => openOfficeCitation(quote, "/project", (_surface, run) => run()));
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[data-office-page="3"] [data-active]')).toHaveLength(1),
  );
  await expect.element(page.getByLabelText("Page number")).toHaveValue("3");
});

it("quotes a Hebrew passage across lines of a chat attachment and reopens the attachment at it", async () => {
  const lines = [
    ["מכתב נלווה", "לכבוד ועדת ההיגוי"],
    ["השפעת השינה על הזיכרון", "נבדקה בקרב סטודנטים בשנה הראשונה"],
    ["תוצאות המחקר", "השינה שיפרה את הזכירה"],
  ];
  const citeText = vi.fn<(citation: ComposerCitation) => boolean>(() => true);
  const composerRef = { current: { citeText } as unknown as ChatComposerHandle };
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
  const attachment = {
    id: "hebrew-attachment",
    name: "סיכום מחקר.docx",
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    sizeBytes: 4096,
  };
  await using _screen = await render(
    <ComposerHandleContext value={composerRef as RefObject<ChatComposerHandle | null>}>
      <OfficeFileContext value={{ citeThread: thread, attachment }}>
        <div style={{ display: "flex", height: 600, width: 700 }}>
          <ScientOfficeReader
            document={{
              ...fakeDocument(),
              find: async (query) =>
                lines.flatMap((page, index) => {
                  const count = page.join("\n").split(query).length - 1;
                  return count ? [{ index, count }] : [];
                }),
            }}
            scrollRef={createRef()}
            // As Word's text layer: each line a right-to-left span, broken by a line break.
            overlay={(index) => (
              <div className="absolute inset-0 select-text whitespace-pre text-[20px]">
                <span dir="rtl">{lines[index]![0]}</span>
                <br />
                <span dir="rtl">{lines[index]![1]}</span>
              </div>
            )}
            onError={(error) => {
              throw error;
            }}
          />
        </div>
      </OfficeFileContext>
    </ComposerHandleContext>,
    { router: false },
  );
  const [first, second] = await vi.waitFor(() => {
    const spans = [...document.querySelectorAll('[data-office-page="2"] span[dir="rtl"]')];
    expect(spans).toHaveLength(2);
    return spans;
  });
  // From "השינה" in the title to "בקרב" on the next line.
  const range = document.createRange();
  range.setStart(first!.firstChild!, 6);
  range.setEnd(second!.firstChild!, 10);
  const box = range.getBoundingClientRect();
  const at = { clientX: box.left + 2, clientY: box.bottom - 2, button: 0, isPrimary: true };
  await act(async () => {
    first!.dispatchEvent(new PointerEvent("pointerdown", { ...at, bubbles: true }));
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);
    window.dispatchEvent(new PointerEvent("pointerup", at));
    window.dispatchEvent(new MouseEvent("mouseup", { ...at, detail: 1 }));
  });
  await page.getByRole("button", { name: "Ask in chat", exact: true }).click();
  expect(citeText).toHaveBeenCalledOnce();
  const quote = citeText.mock.calls[0]![0] as OfficeCitation;
  expect(quote).toEqual({
    kind: "office",
    version: 1,
    environmentId: thread.environmentId,
    threadId: thread.threadId,
    attachment,
    unit: "page",
    page: 2,
    text: "השינה על הזיכרון\nנבדקה בקרב",
    prefix: expect.any(String),
    suffix: expect.any(String),
  });

  await act(() => openOfficeCitation(quote, "/project", (_surface, run) => run()));
  const panel = useRightPanelStore.getState().byThreadKey[scopedThreadKey(thread)];
  expect(panel?.activeSurfaceId).toBe("attachment:hebrew-attachment");
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[data-office-page="2"] [data-active]')).toHaveLength(1),
  );
  await expect.element(page.getByLabelText("Page number")).toHaveValue("2");
});

// regression: leaving a Word file and coming back opened it at its first page, at the default zoom.
it("opens a file again where the reader left it", async () => {
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
  const reader = () => (
    <OfficeFileContext value={{ citeThread: thread, cwd: "/project", path: "notes/place.docx" }}>
      <div style={{ display: "flex", height: 600, width: 700 }}>
        <ScientOfficeReader
          document={fakeDocument()}
          scrollRef={createRef()}
          onError={(error) => {
            throw error;
          }}
        />
      </div>
    </OfficeFileContext>
  );
  const scrolled = () => document.querySelector<HTMLElement>("[data-office-pages]")!.scrollTop;
  {
    await using _screen = await render(reader(), { router: false });
    await page.getByRole("button", { name: /^Zoom in/ }).click();
    await page.getByLabelText("Page number").fill("2");
    await page.getByLabelText("Page number").click();
    await act(async () => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    });
    await vi.waitFor(() => expect(scrolled()).toBeGreaterThan(400));
  }
  await using _screen = await render(reader(), { router: false });
  await expect.element(page.getByRole("button", { name: /^Fit width, zoom 105%/ })).toBeVisible();
  await expect.element(page.getByLabelText("Page number")).toHaveValue("2");
  await vi.waitFor(() => expect(scrolled()).toBeGreaterThan(400));
});

// regression: a page far into a long document, past those mounted at first, stopped short: the
// pages after it were not mounted yet, so the view could not scroll it to the top.
it("returns to a remembered page far into a long document", async () => {
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
  const long = {
    ...fakeDocument(),
    pages: Array.from({ length: 40 }, () => ({ width: 400, height: 520 })),
  };
  const reader = (document = long) => (
    <OfficeFileContext value={{ citeThread: thread, cwd: "/project", path: "notes/long.docx" }}>
      {/* Narrow, so a page is shorter than the view, as in a side panel. */}
      <div style={{ display: "flex", height: 600, width: 320 }}>
        <ScientOfficeReader
          document={document}
          scrollRef={createRef()}
          onError={(error) => {
            throw error;
          }}
        />
      </div>
    </OfficeFileContext>
  );
  const atTop = () => {
    const scroller = document.querySelector<HTMLElement>("[data-office-pages]")!;
    const row = document.querySelector<HTMLElement>('[aria-label="Page 30"]');
    return row ? scroller.scrollTop - (row.offsetTop - 24) : null;
  };
  {
    await using _screen = await render(reader(), { router: false });
    await page.getByLabelText("Page number").fill("30");
    await act(async () => {
      document
        .querySelector('input[aria-label="Page number"]')!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await vi.waitFor(() => expect(Math.abs(atTop() ?? Infinity)).toBeLessThan(2));
  }
  // Word lays a document out a few pages at a time: the remembered page arrives later.
  await using screen = await render(
    reader({ ...long, pages: long.pages.slice(0, 6), complete: false }),
    {
      router: false,
    },
  );
  await expect.element(page.getByLabelText("Page number")).toHaveValue("30");
  await screen.rerender(reader());
  await vi.waitFor(() => expect(Math.abs(atTop() ?? Infinity)).toBeLessThan(2));
});

it("opens a file that has fewer pages now at its last page", async () => {
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
  const pages = (count: number) =>
    Array.from({ length: count }, () => ({ width: 400, height: 520 }));
  const reader = (document: OfficeReaderDocument) => (
    <OfficeFileContext value={{ citeThread: thread, cwd: "/project", path: "notes/shorter.docx" }}>
      <div style={{ display: "flex", height: 600, width: 700 }}>
        <ScientOfficeReader
          document={document}
          scrollRef={createRef()}
          onError={(error) => {
            throw error;
          }}
        />
      </div>
    </OfficeFileContext>
  );
  {
    await using _screen = await render(reader({ ...fakeDocument(), pages: pages(30) }), {
      router: false,
    });
    await page.getByLabelText("Page number").fill("20");
    await act(async () => {
      document
        .querySelector('input[aria-label="Page number"]')!
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await expect.element(page.getByLabelText("Page number")).toHaveValue("20");
  }
  // While Word is still laying the file out, the remembered page may yet come.
  await using screen = await render(reader({ ...fakeDocument(), complete: false }), {
    router: false,
  });
  await expect.element(page.getByLabelText("Page number")).toHaveValue("20");
  await screen.rerender(reader(fakeDocument()));
  await expect.element(page.getByLabelText("Page number")).toHaveValue("3");
});

// regression: a jump still waiting for its pages scrolled back over a newer jump.
it("keeps a newer jump over one still waiting for its pages", async () => {
  const { OfficePages } = await import("~/components/files/office/OfficePages");
  const scrollRef = createRef<(index: number, y?: number) => void>();
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:320px;height:600px";
  const pages = (count: number) =>
    Array.from({ length: count }, () => ({ width: 400, height: 520 }));
  const view = (count: number) => (
    <OfficePages
      pages={pages(count)}
      kind="page"
      paint={async () => undefined}
      scrollRef={scrollRef}
      onError={(error) => {
        throw error;
      }}
    />
  );
  await using screen = await render(view(6), { container, router: false });
  const scroller = container.querySelector<HTMLElement>("[data-office-pages]")!;
  const rows = () => scroller.querySelectorAll('[aria-label^="Page "]').length;
  await vi.waitFor(() => expect(scroller.clientWidth).toBeGreaterThan(0));
  // Word lays out the rest; the timed batches that mount them are held back.
  using _timers = fakeTimers();
  await screen.rerender(view(40));
  expect(rows()).toBe(6);
  // Page 30 is past those mounted: the view stops short and waits for more pages.
  await act(() => scrollRef.current!(29));
  expect(rows()).toBe(30);
  // The reader jumps back to page 2 before the rest mount.
  await act(() => scrollRef.current!(1));
  await act(() => vi.runAllTimersAsync());
  expect(rows()).toBe(40);
  // The view stays at page 2, not page 30.
  const third = scroller.querySelector<HTMLElement>('[aria-label="Page 3"]')!;
  expect(scroller.scrollTop).toBeLessThan(third.offsetTop);
});

// regression: a page already mounted but among the last mounted stopped short of the top, as
// a reloaded Word file restoring its place did while the rest of its pages mounted.
it("reaches a page among the last mounted once the rest mount", async () => {
  const { OfficePages } = await import("~/components/files/office/OfficePages");
  const scrollRef = createRef<(index: number, y?: number) => void>();
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:320px;height:600px";
  const view = (count: number) => (
    <OfficePages
      pages={Array.from({ length: count }, () => ({ width: 400, height: 520 }))}
      kind="page"
      paint={async () => undefined}
      scrollRef={scrollRef}
      onError={(error) => {
        throw error;
      }}
    />
  );
  await using screen = await render(view(6), { container, router: false });
  const scroller = container.querySelector<HTMLElement>("[data-office-pages]")!;
  // Pages take their size from the measured width, which a resize observer reports later.
  await vi.waitFor(() =>
    expect(
      scroller.querySelector<HTMLElement>('[aria-label="Page 1"]')!.offsetHeight,
    ).toBeGreaterThan(0),
  );
  using _timers = fakeTimers();
  await screen.rerender(view(40));
  // Page 6 is the last mounted: nothing below it yet to scroll it to the top.
  await act(() => scrollRef.current!(5));
  await act(() => vi.runAllTimersAsync());
  const sixth = scroller.querySelector<HTMLElement>('[aria-label="Page 6"]')!;
  // Within the 16 px gap between pages: page 6 is at the top, not short of it.
  expect(Math.abs(scroller.scrollTop - (sixth.offsetTop - 24))).toBeLessThan(16);
});
