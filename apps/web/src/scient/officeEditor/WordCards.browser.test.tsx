import { DocxEditor, useDocxEditor, useEditorState } from "@docx-editor.dev/react";
import { AgentDesk, OfficeDocument } from "@scientfactory/scient-office";
import { WordClient, type WordPanel, type WordShelf } from "@scientfactory/scient-office/session";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ComposerCitation, isOfficeCitation } from "@t3tools/contracts/fileCitations";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { cloneElement, type ReactElement, useEffect, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import type { ChatComposerHandle } from "~/components/chat/ChatComposer";
import { ComposerHandleContext } from "~/composerHandleContext";
import { SideChatCitationContext } from "../chat/sideChatCitation";
import { OfficeFileContext, openOfficeCitation } from "../office/officeQuote";
import { fakeTimers, render } from "../../../test/render";
import { advanceTestClock } from "../../../test/testClock";
import { ScientDocumentShelf, ShelfItem } from "../documentShelf/ScientDocumentShelf";
import { surfaceOwnsShortcut } from "../keyboard/ownership";
import {
  Hands,
  pendingWord,
  useKeptWord,
  usePendingWord,
  useWordNavigation,
} from "./ScientWordSurface";
import { WordAnalytics } from "./wordAnalytics";
import { WordMenus } from "./WordMenus";
import { wordPassage } from "./wordQuote";
import { type WordEditor, WordReviewCards } from "./WordReviewCards";

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const footnote = '<w:r><w:footnoteReference w:id="1"/></w:r>';
const proposed = (text: string, id = 1) =>
  `<w:ins w:id="${id}" w:author="Ada" w:date="2026-12-24T10:00:00Z">${run(text)}</w:ins>`;

/** Ada suggested the 0 of `50`. */
const BODY = [run("Plain line"), run("Dose 5") + proposed("0")];
const BOX = `<w:sdt><w:sdtPr><w14:checkbox xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"><w14:checked w14:val="0"/></w14:checkbox></w:sdtPr><w:sdtContent>${run("\u2610")}</w:sdtContent></w:sdt>`;
BODY.push(`${run("End 30 days ")}${BOX}${run(" or ")}${BOX}`);
const CELL = `<w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p>${run("Cell")}</w:p></w:tc>`;
const TABLE = `<w:tbl><w:tblPr><w:tblW w:w="4000" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid><w:tr>${CELL}${CELL}</w:tr></w:tbl><w:p/>`;
function wordFile(body: readonly string[], withStories: boolean) {
  const ns = "http://schemas.openxmlformats.org";
  const main = "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";
  const files: Record<string, string> = {
    "[Content_Types].xml": `<Types xmlns="${ns}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="${main}"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>`,
    "_rels/.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/styles.xml": `<w:styles xmlns:w="${ns}/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style></w:styles>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${ns}/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
    "word/document.xml": `<w:document xmlns:w="${ns}/wordprocessingml/2006/main"><w:body>${body.map((each) => `<w:p>${each}</w:p>`).join("")}${TABLE}</w:body></w:document>`,
  };
  if (withStories) {
    const word = `${ns}/wordprocessingml/2006/main`;
    const rel = `${ns}/officeDocument/2006/relationships`;
    const notes = (kind: "footnote" | "endnote", label: string, id: number) =>
      `<w:${kind}s xmlns:w="${word}"><w:${kind} w:id="1"><w:p>${run(label)}${proposed("edit", id)}</w:p></w:${kind}></w:${kind}s>`;
    const extra = [
      [
        "header1",
        "header",
        `<w:hdr xmlns:w="${word}"><w:p>${run("Header ")}${proposed("edit", 2)}</w:p></w:hdr>`,
      ],
      [
        "footer1",
        "footer",
        `<w:ftr xmlns:w="${word}"><w:p>${run("Footer ")}${proposed("edit", 4)}</w:p></w:ftr>`,
      ],
      ["footnotes", "footnotes", notes("footnote", "Note ", 3)],
      ["endnotes", "endnotes", notes("endnote", "End ", 5)],
    ] as const;
    for (const [name, kind, xml] of extra) {
      files["[Content_Types].xml"] = files["[Content_Types].xml"]!.replace(
        "</Types>",
        `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml"/></Types>`,
      );
      files["word/_rels/document.xml.rels"] = files["word/_rels/document.xml.rels"]!.replace(
        "</Relationships>",
        `<Relationship Id="${name}" Type="${rel}/${kind}" Target="${name}.xml"/></Relationships>`,
      );
      files[`word/${name}.xml`] = xml;
    }
    const note = body.some((part) => part.includes(footnote)) ? "" : footnote;
    files["word/document.xml"] = files["word/document.xml"]!.replace(
      "</w:body>",
      `<w:p>${note}<w:r><w:endnoteReference w:id="1"/></w:r></w:p><w:sectPr><w:headerReference xmlns:r="${rel}" w:type="default" r:id="header1"/><w:footerReference xmlns:r="${rel}" w:type="default" r:id="footer1"/></w:sectPr></w:body>`,
    );
  }
  const zip = zipSync(
    Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])),
  );
  return btoa(String.fromCharCode(...zip));
}

const nothing = () => {};
/** The editor, and a way to draw at once something that reads it. */
const reader: { editor: WordEditor | null; opening?: boolean; draw: () => void } = {
  editor: null,
  draw: nothing,
};
function Reader() {
  const editor = useDocxEditor();
  const [times, setTimes] = useState(0);
  useEditorState(({ selection }) => selection);
  useEffect(() => {
    Object.assign(reader, {
      editor,
      opening: editor?.snapshot().isOpening === true,
      draw: () => flushSync(() => setTimes((was) => was + 1)),
    });
  }, [editor]);
  return <span hidden>{times}</span>;
}
function Editor({
  word,
  onUnsent = nothing,
  analytics,
}: {
  readonly word: WordClient;
  readonly analytics?: WordAnalytics | undefined;
  readonly onUnsent?: (isUnsent: boolean) => void;
}) {
  const navigation = useWordNavigation();
  const { opened, drafts } = useSyncExternalStore(word.subscribe, word.view);
  return opened === null ? null : (
    <DocxEditor
      className="scient-word"
      fonts={[]}
      document={opened.file}
      modules={opened.modules}
      author={opened.author}
      navigation={navigation}
      menu={false}
      renderTitleBarRight={() => (
        <>
          <Hands word={word} onLeave={nothing} {...(analytics && { analytics })} />
          <WordMenus onSave={() => word.save()} />
        </>
      )}
    >
      <Reader />
      <WordReviewCards session={opened.session} drafts={drafts} onUnsent={onUnsent} />
    </DocxEditor>
  );
}

/** The editor with a server that answers only about the turn: always with `answer`. */
/** `later`: nobody answers until the test does. */
async function opened(
  answer: { readonly turn: number } | { readonly busy: true } | { readonly later: true },
  body = BODY,
  withStories = false,
  wrap = (editor: ReactElement) => editor,
  analytics?: WordAnalytics,
) {
  const panels: (WordPanel | null)[] = [];
  /** What the window would leave if it closed now. */
  const shelf: { kept: Parameters<WordShelf["keep"]>[1] } = { kept: null };
  const keep: WordShelf["keep"] = (_, kept) => {
    shelf.kept = kept;
    return true;
  };
  const word = new WordClient({
    color: "#2563eb",
    shelf: { hold: () => nothing, keep, left: async () => [] },
    send: async ({ said = [], panel }) => {
      if (panel !== undefined) panels.push(panel);
      for (const each of said) {
        const { turn } = JSON.parse(each) as { turn?: { ask?: { patient: boolean } } };
        // Whoever can wait for a pause hears nothing until then.
        if (turn?.ask === undefined || "later" in answer || ("busy" in answer && turn.ask.patient))
          continue;
        queueMicrotask(() => word.hear({ _tag: "turn", word: JSON.stringify(answer) }));
      }
      return true;
    },
    again: nothing,
    ...(analytics && { onAct: analytics.onAct, onEdit: analytics.onEdit }),
  });
  const opening = {
    documentId: "d",
    file: wordFile(body, withStories),
    author: "Ben",
    window: "w",
  };
  word.hear({ _tag: "opened", ...opening, entries: [], seq: 0 });
  const container = document.createElement("div");
  container.dataset["officeEditor"] = "";
  container.style.cssText = "display:flex;width:1200px;height:800px";
  document.body.append(container);
  await using cleanup = new AsyncDisposableStack();
  // The document panel has no app routes.
  const screen = cleanup.use(
    await render(wrap(<Editor word={word} analytics={analytics} />), { container, router: false }),
  );
  const words = (text: string) =>
    [...container.querySelectorAll(".docx-pages [data-paragraph-id]")].find((each) =>
      each.textContent.startsWith(text),
    );
  await vi.waitFor(() => expect(words("Dose 50")).toBeDefined(), { interval: 10 });
  // Exercise a real focus change when scrolling, resizing or leaving a draft.
  const goTo = async (text: string) => {
    await userEvent.click(words(text)!, { position: { x: 20, y: 5 } });
    await userEvent.keyboard("{End}");
  };
  // For keyboard setup, place the caret directly at the end of a single rendered line.
  const placeCaret = (text: string) => {
    const editor = reader.editor!;
    const line = words(text)!;
    const end = {
      paragraphId: line.getAttribute("data-paragraph-id")!,
      offset: line.textContent.length,
    };
    editor.focus();
    editor.surface!.setSelection({ anchor: end, head: end });
  };
  /** The other one pauses: whoever waits has the turn. */
  const give = () => word.hear({ _tag: "turn", word: JSON.stringify({ turn: 1 }) });
  const drafts = () => container.querySelectorAll('[data-review="draft"]');
  // The caller now owns the screen and disposes it at the end of the test.
  cleanup.move();
  return {
    screen,
    word,
    goTo,
    placeCaret,
    words,
    give,
    drafts,
    panels,
    shelf,
    refused: () => word.view().refused,
  };
}
/** What the editor says when it refuses something, on the screen and aloud. */
const notices = () => document.querySelectorAll(".docx-refusal-notice");
const spoken = () => document.querySelectorAll(".docx-editor-sr-only[aria-live]");
const REVIEW = { name: "Comments & Changes", exact: true };

it("routes the editor save shortcut to Scient once without downloading a copy", async () => {
  const { screen, placeCaret, word } = await opened({ turn: 1 });
  await using _ = screen;
  placeCaret("Plain line");
  using save = vi.spyOn(word, "save");
  using download = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(nothing);
  for (const modifier of ["ctrlKey", "metaKey"]) {
    const key = new KeyboardEvent("keydown", {
      key: "s",
      [modifier]: true,
      bubbles: true,
      cancelable: true,
    });
    document.activeElement!.dispatchEvent(key);
    expect(key.defaultPrevented).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    save.mockClear();
  }
  expect(download).not.toHaveBeenCalled();
});

it("keeps the formatting keys of the document from the rest of the app", async () => {
  const { screen, placeCaret } = await opened({ turn: 1 });
  await using _ = screen;
  placeCaret("Plain line");
  const pages = document.activeElement!;
  const outside = screen.container.querySelector<HTMLButtonElement>("button")!;
  const owned: string[] = [];
  const listen = (event: KeyboardEvent) => {
    if (surfaceOwnsShortcut(event)) owned.push(event.code);
  };
  window.addEventListener("keydown", listen, true);
  const press = (target: Element, key: string, code: string) =>
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, code, ctrlKey: true, bubbles: true, cancelable: true }),
    );
  // The key of B types נ on a Hebrew keyboard.
  press(pages, "נ", "KeyB");
  press(pages, "i", "KeyI");
  press(pages, "u", "KeyU");
  press(pages, "j", "KeyJ");
  press(outside, "b", "KeyB");
  window.removeEventListener("keydown", listen, true);
  expect(owned).toEqual(["KeyB", "KeyI", "KeyU"]);
});

it.each([
  ["{Enter}", ["ab", "cd"], 0],
  ["{Shift>}{Enter}{/Shift}", ["abcd"], 1],
  ["{Backspace}", ["acd"], 0],
  ["{Delete}", ["abd"], 0],
  ["x", ["abxcd"], 0],
] as const)(
  "applies %s once when the turn arrives before native input",
  async (key, lines, breaks) => {
    const { screen, placeCaret } = await opened({ turn: 1 }, [run("abcd"), run("Dose 50")]);
    await using _ = screen;
    placeCaret("abcd");
    await userEvent.keyboard(`{ArrowLeft}{ArrowLeft}${key}`);
    await vi.waitFor(() => {
      const saved = unzipSync(reader.editor!.surface!.session.save());
      const xml = new DOMParser().parseFromString(
        strFromU8(saved["word/document.xml"]!),
        "application/xml",
      );
      const paragraphs = Array.from(xml.getElementsByTagNameNS("*", "p"), (p) => p.textContent);
      expect(paragraphs.slice(0, lines.length + 1)).toEqual([...lines, "Dose 50"]);
      expect(xml.getElementsByTagNameNS("*", "br")).toHaveLength(breaks);
    });
  },
);

it("opens either colour palette from one icon without applying the previous colour", async () => {
  const { screen, placeCaret, word } = await opened({ turn: 1 });
  await using _ = screen;
  placeCaret("Plain line");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  const session = word.view().opened!.session;
  for (const name of ["Font Color", "Text Highlight Color"]) {
    const control = screen.getByRole("button", { name, exact: true });
    const before = reader.editor!.snapshot().formatting;
    await control.click();
    const palette = screen.getByRole("dialog", { name });
    await expect.element(palette).toBeVisible();
    expect(reader.editor!.snapshot().formatting).toEqual(before);
    await userEvent.keyboard("{Escape}");
    await expect.element(palette).not.toBeInTheDocument();
    await control.click();
    const value = name === "Font Color" ? "FF0000" : "yellow";
    const swatch = palette.element().querySelector<HTMLButtonElement>(`[data-value="${value}" i]`)!;
    await userEvent.click(swatch);
    await vi.waitFor(() => expect(reader.editor!.snapshot().formatting).not.toEqual(before));
    session.undo();
    await vi.waitFor(() => expect(reader.editor!.snapshot().formatting).toEqual(before));
  }
});

it("applies line spacing from Align and keeps it after cancelling in More", async () => {
  const { screen, placeCaret } = await opened({ turn: 1 });
  await using _ = screen;
  screen.container.style.width = "540px";
  placeCaret("Plain line");
  const align = page.getByRole("menuitem", { name: "Align", exact: true });
  const options = page.getByText(/Line spacing options/iu);
  const dialog = page.getByRole("dialog", { name: "Paragraph", exact: true });
  const value = dialog.getByRole("spinbutton", { name: "At", exact: true });
  await align.click();
  await options.click();
  await value.fill("1.5");
  await dialog.getByRole("button", { name: "OK", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "More", exact: true }).click();
  await screen.getByRole("button", { name: /line spacing/iu }).click();
  await options.click();
  await expect.element(value).toHaveValue(1.5);
  await value.fill("2");
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await align.click();
  await options.click();
  await expect.element(value).toHaveValue(1.5);
  await userEvent.keyboard("{Escape}");
});

it.each([
  ["English text (שלום), 42%.", false, "Right"],
  ["הבדיקה (MRI scan) הושלמה.", true, "Left"],
] as const)("aligns a new blank paragraph independently after %s", async (text, rtl, side) => {
  const previous = (rtl ? "<w:pPr><w:bidi/></w:pPr>" : "") + run(text);
  const { screen, goTo, words } = await opened({ turn: 1 }, [previous, run("Dose 50")]);
  await using _ = screen;
  const paragraphs = () => {
    const file = unzipSync(reader.editor!.surface!.session.save());
    return new DOMParser()
      .parseFromString(strFromU8(file["word/document.xml"]!), "application/xml")
      .getElementsByTagNameNS("*", "p");
  };
  const bounds = () => {
    const range = document.createRange();
    range.selectNodeContents(words(text)!);
    return range.getBoundingClientRect().toJSON();
  };

  screen.container.style.width = "320px";
  await goTo(text);
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(paragraphs()[1]?.textContent).toBe(""));
  const original = paragraphs()[0]!.outerHTML;
  const position = bounds();
  await page.getByRole("menuitem", { name: "Align", exact: true }).click();
  await page.getByRole("menuitemradio", { name: `Align ${side}`, exact: true }).click();
  await vi.waitFor(() =>
    expect(reader.editor!.snapshot().formatting?.alignment).toBe(side.toLowerCase()),
  );
  const saved = paragraphs();
  expect(saved[0]!.outerHTML).toBe(original);
  expect(bounds()).toEqual(position);
  expect(saved[1]!.getElementsByTagNameNS("*", "jc")).toHaveLength(1);
  expect(saved[2]!.textContent).toBe("Dose 50");
});

it("grows the Word picker from the menu edge and inserts the chosen columns and rows in one undo", async () => {
  await page.viewport(1020, 790);
  const { screen, placeCaret, word } = await opened({ turn: 1 });
  await using _ = screen;
  screen.container.style.width = "760px";
  placeCaret("Plain line");
  const tables = () => screen.container.querySelectorAll(".docx-table-cell").length;
  const before = tables();
  const insert = page.getByRole("menuitem", { name: "Insert", exact: true });
  const table = page.getByRole("menuitem", { name: "Table", exact: true });
  const cell = (columns: number, rows: number) =>
    page.getByRole("gridcell", { name: `${columns} × ${rows}`, exact: true });
  await insert.click();
  await table.hover();
  const grid = page.getByRole("grid", { name: "Insert table" });
  await expect.element(cell(8, 8)).toBeVisible();
  const box = () => grid.element().parentElement!.getBoundingClientRect();
  const edge = box().right;
  expect(edge).toBeCloseTo(table.element().getBoundingClientRect().left, 0);
  await cell(8, 8).hover();
  await cell(9, 8).hover();
  await expect.element(cell(10, 8)).toBeVisible();
  await vi.waitFor(() => expect(box().right).toBeCloseTo(edge, 0));
  await cell(10, 8).click();
  await expect.element(grid).not.toBeInTheDocument();
  await vi.waitFor(() => expect(tables()).toBe(before + 80));
  const cells = [...screen.container.querySelectorAll(".docx-table-cell")];
  const firstRow = cells[0]!.getBoundingClientRect().top;
  expect(cells.filter((cell) => cell.getBoundingClientRect().top === firstRow)).toHaveLength(10);
  word.view().opened!.session.undo();
  await vi.waitFor(() => expect(tables()).toBe(before));

  await insert.click();
  await table.hover();
  await expect.element(cell(9, 8)).not.toBeInTheDocument();
  (table.element() as HTMLElement).focus();
  await userEvent.keyboard("{ArrowRight}{End}");
  await expect.element(cell(15, 15)).toHaveFocus();
  await userEvent.keyboard("{Home}{ArrowLeft}{ArrowDown}{ArrowDown}{Enter}");
  await vi.waitFor(() => expect(tables()).toBe(before + 6));
  word.view().opened!.session.undo();
  await vi.waitFor(() => expect(tables()).toBe(before));
});

it("keeps expanded formatting while typing and moves line spacing between rows without duplication", async () => {
  const { screen, goTo, words } = await opened({ turn: 1 });
  await using _ = screen;
  const root = screen.container;
  root.style.width = "680px";
  const more = screen.getByRole("button", { name: "More", exact: true });
  const spacing = screen.getByRole("button", { name: "Line spacing", exact: true });
  const bar = root.querySelector(".docx-toolbar")!;
  await expect.element(spacing).toBeVisible();
  expect(bar.contains(spacing.element())).toBe(true);
  await more.click();
  await goTo("Plain line");
  await userEvent.keyboard(" typed");
  await vi.waitFor(() => expect(words("Plain line typed")).toBeDefined());
  await expect.element(more).toHaveAttribute("aria-expanded", "true");
  expect(root.querySelectorAll(".docx-toolbar__line-spacing")).toHaveLength(1);
  root.style.width = "540px";
  await vi.waitFor(() => expect(spacing.element().closest(".scient-word-extra")).not.toBeNull());
  await spacing.click();
  await expect.element(page.getByText(/Line spacing options/iu)).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(more).toHaveAttribute("aria-expanded", "true");
  await goTo("Plain line");
  await userEvent.keyboard("{Escape}");
  await expect.element(more).toHaveAttribute("aria-expanded", "false");
});

it("opens Navigation without moving the page and indents headings from their reading edge", async () => {
  await page.viewport(1240, 850);
  const heading = (level: number, text: string) =>
    `<w:pPr><w:pStyle w:val="Heading${level}"/></w:pPr>${run(text)}`;
  const { screen } = await opened({ turn: 1 }, [
    heading(1, "תקציר"),
    heading(2, "2. שיטות"),
    heading(1, "Methods"),
    ...BODY,
  ]);
  await using _ = screen;
  const root = screen.container;
  const box = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
  const toggle = screen.getByRole("button", { name: "Open navigation" });
  const close = screen.getByRole("button", { name: "Close navigation" });
  const paper = () => box(".docx-pages > .docx-page");
  const scroller = root.querySelector(".docx-editor__scroll-container")!;
  scroller.scrollTop = 100;
  expect(scroller.scrollTop).toBe(100);
  const before = paper();
  const button = toggle.element().getBoundingClientRect();
  await toggle.click();
  await expect.element(close).toBeVisible();
  expect(close.element().getBoundingClientRect().toJSON()).toEqual(button.toJSON());
  const headings = root.querySelectorAll(".docx-nav__heading bdi");
  expect(headings).toHaveLength(3);
  const [he, nested, en] = Array.from(headings, (label) => label.getBoundingClientRect());
  const panel = () => box(".docx-nav__panel-shell");
  expect(he!.right).toBeGreaterThan(panel().right - 30);
  expect(nested!.right).toBeLessThan(he!.right);
  expect(en!.left).toBeLessThan(panel().left + 30);
  expect(paper().toJSON()).toEqual(before.toJSON());

  await userEvent.keyboard("{Escape}");
  await expect.element(toggle).toBeVisible();
  expect(paper().toJSON()).toEqual(before.toJSON());
  await toggle.click();
  for (const width of [676, 540, 320]) {
    root.style.width = width + "px";
    await vi.waitFor(() => {
      const viewport = box(".docx-editor__scroll-container");
      expect(viewport.width).toBe(width);
      expect(panel().left).toBe(viewport.left);
      expect(panel().width).toBeLessThanOrEqual(280);
      if (width < 600) expect(panel().height).toBeLessThan(viewport.height * 0.7);
    });
  }
  await userEvent.click(headings[2]!);
  await expect.element(toggle).toBeVisible();
});

it("steps Word matches from Find and Replace without moving focus or replacing text", async () => {
  const { screen, words } = await opened({ turn: 1 }, [
    ...BODY,
    run("Target one"),
    run("Target two"),
    run("Target three"),
  ]);
  await using _ = screen;
  await screen.getByRole("button", { name: "Open navigation" }).click();
  await screen.getByRole("tab", { name: "Find" }).click();
  const search = screen.getByRole("searchbox", { name: "Search document" });
  const active = () => screen.container.querySelector(".docx-nav__result--active")?.textContent;
  await search.fill("Target");
  await userEvent.keyboard("{ControlOrMeta>}g{/ControlOrMeta}");
  await expect.poll(active).toBe("Target one");
  await expect.element(search).toHaveFocus();
  expect(search.element().closest('[role="search"]')).not.toBeNull();
  await userEvent.keyboard("{Enter}");
  await expect.poll(active).toBe("Target two");
  await screen.getByRole("button", { name: "Replace", exact: true }).click();
  const replace = screen.getByPlaceholder("Replace with");
  await replace.fill("Changed");
  await userEvent.keyboard("{ControlOrMeta>}{Shift>}G{/Shift}{/ControlOrMeta}");
  await expect.poll(active).toBe("Target one");
  await expect.element(replace).toHaveFocus();
  expect(words("Target one")).toBeDefined();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(words("Changed one")).toBeDefined());
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("keeps the active row and its passage visible in a short Find pane and at normal height", async () => {
  await page.viewport(1240, 850);
  const { screen } = await opened({ turn: 1 }, [
    ...BODY,
    ...Array.from({ length: 40 }, (_, i) => run(`Target ${i} בדיקה`)),
  ]);
  await using _ = screen;
  const root = screen.container;
  const rect = (selector: string) => root.querySelector(selector)!.getBoundingClientRect();
  root.style.width = "539px";
  root.style.height = "385px";
  await screen.getByRole("button", { name: "Open navigation" }).click();
  await screen.getByRole("tab", { name: "Find" }).click();
  const search = screen.getByRole("searchbox", { name: "Search document" });
  await search.fill("בדיקה");
  await userEvent.keyboard("{Enter}");
  const visible = () => {
    const row = rect(".docx-nav__result--active");
    const list = rect('[data-docx-nav-panel="find"] .docx-nav__list');
    const strip = rect(".docx-nav__panel-shell");
    const hit = rect(".docx-text-highlight--active");
    expect(row.height).toBeGreaterThan(20);
    expect(row.top).toBeGreaterThanOrEqual(list.top - 1);
    expect(row.bottom).toBeLessThanOrEqual(Math.min(list.bottom, strip.bottom) + 1);
    expect(hit.top).toBeGreaterThanOrEqual(rect(".docx-editor__scroll-container").top);
    expect(hit.bottom).toBeLessThanOrEqual(strip.top);
  };
  await vi.waitFor(visible);
  await screen.getByRole("button", { name: "Replace", exact: true }).click();
  await userEvent.click(root.querySelector(".docx-nav__stepper:last-child")!);
  await vi.waitFor(visible);
  root.style.width = "940px";
  root.style.height = "700px";
  await search.fill("Target");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(visible);
  await userEvent.click(root.querySelector(".docx-nav__stepper:last-child")!);
  await vi.waitFor(visible);
});

it.each(["same paragraph", "same offset"])(
  "reveals the next match after Replace reuses the same index (%s)",
  async (where) => {
    // The list keeps the same height. Neither a resize nor a new result index
    // signals that the second hit is farther down a long paragraph.
    const first =
      where === "same paragraph"
        ? [run("Target " + "abcdef ".repeat(120) + "Target")]
        : [run("i ".repeat(300) + "Target"), run("W ".repeat(300) + "Target")];
    const { screen, give } = await opened({ later: true }, [
      ...BODY,
      ...first,
      run("Target"),
      run("Target"),
    ]);
    await using _ = screen;
    give();
    const root = screen.container;
    root.style.width = "539px";
    root.style.height = "385px";
    await screen.getByRole("button", { name: "Open navigation" }).click();
    await screen.getByRole("tab", { name: "Find" }).click();
    const search = screen.getByRole("searchbox", { name: "Search document" });
    await search.fill("Target");
    await userEvent.keyboard("{Enter}");
    await screen.getByRole("button", { name: "Replace", exact: true }).click();
    await screen.getByPlaceholder("Replace with").fill("Revised");
    await userEvent.click(root.querySelector(".docx-nav__replace-button")!);
    await vi.waitFor(() => {
      expect(root.querySelector(".docx-pages")?.textContent).toContain("Revised");
      const results = root.querySelectorAll(".docx-nav__result");
      expect(results).toHaveLength(3);
      expect(results[0]!.getAttribute("aria-current")).toBe("true");
      const hit = root.querySelector(".docx-text-highlight--active")!.getBoundingClientRect();
      const shell = root.querySelector(".docx-nav__panel-shell")!.getBoundingClientRect();
      expect(hit.top).toBeGreaterThanOrEqual(
        root.querySelector(".docx-editor__scroll-container")!.getBoundingClientRect().top,
      );
      expect(hit.bottom).toBeLessThanOrEqual(shell.top);
    });
  },
);

it.each(["immediate", "delayed"])(
  "excludes rolled-back edits from Replace all counts (%s turn)",
  async (when) => {
    const { screen, give, words, word } = await opened({ later: true });
    await using _ = screen;
    const { turn, window } = word.view().opened!.session;
    if (when === "immediate") give();
    await screen.getByRole("button", { name: "Open navigation" }).click();
    await screen.getByRole("tab", { name: "Find" }).click();
    await screen.getByRole("searchbox", { name: "Search document" }).fill("Plain line");
    await screen.getByRole("button", { name: "Replace", exact: true }).click();
    await screen.getByPlaceholder("Replace with").fill("Changed");
    // Withdraw the simulated turn during the final flush. The engine reports a
    // count just before the session rolls back the edit and keeps the draft.
    const flush = window!.flush.bind(window);
    using _rollback = vi.spyOn(window!, "flush").mockImplementation(() => {
      const number = turn.number;
      turn.number = null;
      try {
        flush();
      } finally {
        turn.number = number;
      }
    });
    await screen.getByRole("button", { name: "Replace all" }).click();
    if (when === "delayed") give();
    await vi.waitFor(() => expect(word.view().drafts.length).toBeGreaterThan(0));
    expect(words("Plain line")).toBeDefined();
    expect(screen.container.textContent).not.toContain("1 replaced");
    await vi.waitFor(() =>
      expect(screen.container.textContent).toContain("Could not replace matches."),
    );
  },
);

it("reports completed suggestions and keeps pending deletions available for review only", async () => {
  const { screen, give } = await opened({ later: true }, [...BODY, run("Old Old"), run("Old")]);
  await using _ = screen;
  await screen.getByRole("button", { name: "Editing mode" }).click();
  await page.getByRole("menuitemradio", { name: /Suggesting/ }).click();
  await screen.getByRole("button", { name: "Open navigation" }).click();
  await screen.getByRole("tab", { name: "Find" }).click();
  await screen.getByRole("searchbox", { name: "Search document" }).fill("Old");
  await screen.getByRole("button", { name: "Replace", exact: true }).click();
  await screen.getByPlaceholder("Replace with").fill("New");
  const all = screen.getByRole("button", { name: "Replace all" });
  await all.click();
  await expect.element(all).toBeDisabled();
  expect(screen.container.textContent).not.toContain("changes suggested");
  give();
  await expect.element(screen.getByText("3 changes suggested")).toBeVisible();
  await vi.waitFor(() =>
    expect(screen.container.querySelectorAll(".docx-nav__result[data-deleted]")).toHaveLength(3),
  );
  await expect.element(all).toBeDisabled();
  await screen.getByRole("searchbox", { name: "Search document" }).fill("New");
  await expect.element(all).toBeEnabled();
  await userEvent.keyboard("{Escape}");
  await userEvent.click(screen.container.querySelector('[aria-label^="Undo"]')!);
  await vi.waitFor(() =>
    expect(screen.container.querySelector(".docx-pages")?.textContent).not.toContain("New"),
  );
});

it("asks someone to wait only for what is on no card", async () => {
  const { screen, placeCaret, drafts } = await opened({ busy: true });
  await using _ = screen;
  placeCaret("Plain line");
  await userEvent.keyboard("ab");
  await vi.waitFor(() => expect(drafts()[0]?.textContent).toContain("Plain lineab"));
  await userEvent.keyboard("{Backspace}");
  await vi.waitFor(() => expect(drafts()[0]?.textContent).not.toContain("lineab"));
  expect([notices().length, spoken().length]).toEqual([0, 0]);
  // The end of a drag cannot be done again for them, so that is told.
  const cell = screen.container.querySelector(".docx-table-cell")!;
  const { width } = cell.getBoundingClientRect();
  await userEvent.dragAndDrop(cell, cell, {
    sourcePosition: { x: width, y: 5 },
    targetPosition: { x: width - 30, y: 5 },
    force: true,
  });
  await vi.waitFor(() => expect(notices()).toHaveLength(1));
  await vi.waitFor(() => expect(spoken()[0]?.textContent).toMatch(/waiting/iu));
});

it("opens Review with a file that has suggestions, and not for a draft", async () => {
  const { screen, goTo, drafts } = await opened({ turn: 1 });
  await using _ = screen;
  const cards = () => screen.container.querySelectorAll("[data-card]:not([data-card^='kept:'])");
  await vi.waitFor(() => expect(cards()).toHaveLength(1));
  await screen.getByRole("button", REVIEW).click();
  await vi.waitFor(() => expect(cards()).toHaveLength(0));
  await screen.getByRole("button", { name: /Editing mode/u }).click();
  await page.getByRole("menuitemradio", { name: /Suggesting/u }).click();
  await goTo("Dose 50");
  // Over the file's own words and what Ada suggests, which no suggestion can say.
  await userEvent.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}7");
  await vi.waitFor(() => expect(drafts()).toHaveLength(1));
  await userEvent.keyboard("8");
  await vi.waitFor(() => expect(drafts()[0]!.textContent).toContain("Dose 78"));
  expect([cards().length, notices().length, spoken().length]).toEqual([0, 0, 0]);
  // Their own suggestion is one more.
  await goTo("Plain line");
  await userEvent.keyboard("s");
  await vi.waitFor(() => expect(cards()).toHaveLength(2));
});

/** The letters on the page with a look, each piece once. */
const LOOKS = {
  b: ({ fontWeight }: CSSStyleDeclaration) => Number(fontWeight) >= 600,
  i: ({ fontStyle }: CSSStyleDeclaration) => fontStyle === "italic",
  u: ({ textDecorationLine }: CSSStyleDeclaration) => textDecorationLine.includes("underline"),
};
function lookedLike(line: Element, key: keyof typeof LOOKS) {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  let text = "";
  while (walker.nextNode()) {
    let at = walker.currentNode.parentElement;
    let isIt = false;
    for (; at !== null && line.contains(at); at = at.parentElement)
      isIt ||= LOOKS[key](getComputedStyle(at));
    if (isIt) text += walker.currentNode.textContent;
  }
  return text;
}
/** Every notice there was from now on, also one that is gone. */
function listening() {
  const all = new Set<Element>();
  const look = () => {
    for (const each of [...notices(), ...spoken()]) all.add(each);
  };
  const observer = new MutationObserver(look);
  observer.observe(document.body, { childList: true, subtree: true });
  return Object.assign(() => all.size, { [Symbol.dispose]: () => observer.disconnect() });
}
it.each(["key", "button"])("a new look by %s when nobody else writes asks nothing", async (way) => {
  const { screen, goTo, words, drafts, refused } = await opened({ turn: 1 });
  await using _ = screen;
  using said = listening();
  await goTo("Plain line");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  if (way === "key") await userEvent.keyboard("{ControlOrMeta>}b{/ControlOrMeta}");
  else await screen.getByRole("button", { name: /^Bold/u }).click();
  await vi.waitFor(() => expect(lookedLike(words("Plain line")!, "b")).toBe("Plain line"));
  // Whatever it did after that is done once a letter is there.
  await goTo("Cell");
  await userEvent.keyboard("z");
  await vi.waitFor(() => expect(words("Cell")!.textContent).toBe("Cellz"));
  expect(lookedLike(words("Plain line")!, "b")).toBe("Plain line");
  expect([drafts().length, said(), refused()]).toEqual([0, 0, null]);
});
// One shortcut per mode. The engine covers individual formatting commands.
it.for([
  ["Editing", "b"],
  ["Suggesting", "u"],
] as const)(
  "%s, %s: queued formatting follows the draft exactly once",
  async ([mode, key], { signal }) => {
    const { screen, goTo, words, give, drafts, refused } = await opened({ busy: true });
    using _timers = fakeTimers();
    await using _ = screen;
    using said = listening();
    if (mode === "Suggesting") {
      await screen.getByRole("button", { name: /Editing mode/u }).click();
      await page.getByRole("menuitemradio", { name: /Suggesting/u }).click();
    }
    await goTo("Plain line");
    await userEvent.keyboard("abc");
    const line = () => words("Plain line")!;
    /** The cards, the words on the page, and those that are bold, italic and underlined. */
    const now = () => [
      Array.from(drafts(), (each) => /(?:Plain|Cell)\S*(?: line\w*)?/u.exec(each.textContent)?.[0]),
      [line().textContent, words("Cell")!.textContent],
      (["b", "i", "u"] as const).map((each) => lookedLike(line(), each)),
    ];
    const nowhere = ["", "", ""];
    await vi.waitFor(() =>
      expect(now()).toEqual([["Plain lineabc"], ["Plain line", "Cell"], nowhere]),
    );
    await userEvent.keyboard("{Shift>}{Home}{/Shift}");
    await userEvent.keyboard(`{ControlOrMeta>}${key}{/ControlOrMeta}`);
    // Whatever it did is done once they have a card elsewhere.
    await goTo("Cell");
    await userEvent.keyboard("z");
    // Allow the second draft to leave the turn queue.
    await advanceTestClock(signal, 2_000);
    await vi.waitFor(() =>
      expect(now()).toEqual([["Plain lineabc", "Cellz"], ["Plain line", "Cell"], nowhere]),
    );
    expect([said(), refused()]).toEqual([0, null]);
    give();
    // The page underlines what is suggested.
    const own = { b: "", i: "", u: "abc" };
    const once = (["b", "i", "u"] as const).map(
      (each) => (each === key ? "Plain line" : "") + own[each],
    );
    await vi.waitFor(() => expect(now()).toEqual([[], ["Plain lineabc", "Cellz"], once]));
    // They still write where they were.
    await userEvent.keyboard("y");
    await vi.waitFor(() => expect(now()).toEqual([[], ["Plain lineabc", "Cellzy"], once]));
    expect([said(), refused()]).toEqual([0, null]);
  },
);

/** What the page does right after a key, and whether the editor puts that letter in for it. */
const READS = [
  ["it is only drawn", () => reader.draw(), false],
  [
    "it asks what can be done",
    () => reader.editor!.can({ type: "splitCell", rows: 1, cols: 2 }),
    true,
  ],
] as const;
it.for(READS.flatMap((read) => [true, false].map((isBusy) => [...read, isBusy] as const)))(
  "keeps pending input intact when $0 (busy: $3)",
  async ([, read, isRead, isBusy]) => {
    const { screen, word, placeCaret, words, drafts, refused } = await opened(
      isBusy ? { busy: true } : { turn: 1 },
    );
    await using _screen = screen;
    using said = listening();
    using errors = vi.spyOn(console, "error");
    const line = () => words("Plain line")!.textContent;
    const now = () => [
      line(),
      ...Array.from(drafts(), (each) => /Plain line\w*/u.exec(each.textContent)?.[0]),
    ];
    const having = (text: string) => (isBusy ? ["Plain line", text] : [text]);
    placeCaret("Plain line");
    await userEvent.keyboard("a");
    await vi.waitFor(() => expect(now()).toEqual(having("Plain linea")));
    const holds = () => [reader.editor!.surface!.session.part(), word.view().drafts] as const;
    const isIn: boolean[] = [];
    const listen = () => {
      const [text, cards] = holds();
      read();
      isIn.push(holds()[0] !== text, holds()[1] !== cards);
    };
    document.addEventListener("beforeinput", listen, { once: true });
    await userEvent.keyboard("b");
    // Without the turn it is on the card, and never in the text.
    expect(isIn).toEqual([isRead && !isBusy, isRead && isBusy]);
    await vi.waitFor(() => expect(now()).toEqual(having("Plain lineab")));
    await userEvent.keyboard("c");
    await vi.waitFor(() => expect(now()).toEqual(having("Plain lineabc")));
    expect([said(), refused(), errors.mock.calls]).toEqual([0, null, []]);
  },
);

/** What Chromium does when an input method writes these one after the other, and then the last. */
async function composes(...all: ReadonlyArray<string>) {
  const { send } = cdp() as unknown as {
    send(
      name: string,
      what: { text: string; selectionStart?: number; selectionEnd?: number },
    ): Promise<void>;
  };
  for (const text of all.slice(0, -1)) {
    const end = { selectionStart: text.length, selectionEnd: text.length };
    await send("Input.imeSetComposition", { text, ...end });
  }
  await send("Input.insertText", { text: all.at(-1)! });
}
const BACK_TWO = "{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}";
/** Out of the next paragraph, up into this one. */
const BOTH = "{ArrowDown}{Home}{ArrowRight}{ArrowRight}{Shift>}{ArrowUp}{/Shift}";
const COMPOSES = [
  ["over what is selected", BACK_TWO, "Plain li日z"],
  ["over two paragraphs", BOTH, "Pla日zse 50"],
] as const;
it.for(COMPOSES.flatMap((each) => [true, false].map((isBusy) => [...each, isBusy] as const)))(
  "a word from an input method $0 (busy: $3)",
  async ([, keys, says, isBusy]) => {
    const { screen, word, placeCaret, words } = await opened(isBusy ? { busy: true } : { turn: 1 });
    await using _screen = screen;
    const cards = () => word.view().drafts.map(({ text }) => text);
    placeCaret("Plain line");
    await userEvent.keyboard(keys);
    await composes("n", "ni", "日");
    await userEvent.keyboard("z");
    if (!isBusy) return void (await vi.waitFor(() => expect(words(says)).toBeDefined()));
    await vi.waitFor(() => expect(cards()).toEqual([says]));
    expect(words("Plain line")!.textContent).toBe("Plain line");
    // One that is cancelled takes nothing off the card.
    await composes("n", "");
    await userEvent.keyboard("y");
    await vi.waitFor(() => expect(cards()).toEqual([says.replace("z", "zy")]));
    expect(words("Plain line")!.textContent).toBe("Plain line");
  },
);

/** Where the last of these letters are in that line. */
function middleOf(line: Element, letters: string) {
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const start = node.textContent!.lastIndexOf(letters);
    if (start < 0) continue;
    range.setStart(node, start);
    range.setEnd(node, start + letters.length);
  }
  const [{ left, top, width, height }, all] = [
    range.getBoundingClientRect(),
    line.getBoundingClientRect(),
  ];
  return { x: left + width / 2 - all.left, y: top + height / 2 - all.top };
}

const bookmark = (text: string) =>
  '<w:bookmarkStart w:id="1" w:name="Study"/>' +
  (text ? run(text) : "") +
  '<w:bookmarkEnd w:id="1"/>';
const inLink = run("Move ") + `<w:hyperlink w:anchor="Study">${run("here Z")}</w:hyperlink>`;
const inControl =
  run("Move ") + `<w:sdt><w:sdtPr/><w:sdtContent>${run("here Z")}</w:sdtContent></w:sdt>`;
const replacement =
  run("Move here ") +
  '<w:del w:id="2" w:author="Ada"><w:r><w:delText>5</w:delText></w:r></w:del>' +
  proposed("50") +
  run(" mg");
const citationField = (label: string) =>
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> ADDIN ZOTERO_ITEM CSL_CITATION {} </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  run(label) +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
const cite = run("number ") + citationField("(1)") + run(" ");
const moved = (part: "From" | "To", id: number) =>
  `<w:move${part}RangeStart w:id="${id}" w:author="Ada" w:name="move1"/>` +
  `<w:move${part} w:id="${id + 1}" w:author="Ada">${run("old")}</w:move${part}>` +
  `<w:move${part}RangeEnd w:id="${id}"/>`;

it.each([
  ["first move", run("number "), ""],
  ["late turn", run("number "), "turn"],
  ["comment", run("number "), "comment"],
  ["copy comment", run("number "), ""],
  ["copy citation", cite, ""],
  ["move citation", cite, ""],
  [
    "pending after field",
    run("number") + citationField("12") + proposed(",13") + run(" "),
    "pending change",
  ],
  [
    "suggested near tracked move citation",
    cite + run("before ") + moved("From", 5) + run(" and ") + moved("To", 7) + run(" "),
    "tracked move",
  ],
  ["whole bookmark", bookmark("number") + run(" "), ""],
  ["partial bookmark", bookmark("number") + run(" "), "bookmark"],
  ["adjacent space", run("number") + bookmark(" "), "bookmark"],
  ["copy point", run("number") + bookmark("") + run(" "), "bookmark"],
  ["suggested move", bookmark("number") + run(" "), "bookmark"],
  ["suggested cut", run("numb") + proposed("er") + run(" "), "pending change"],
  ["suggested suffix", run("number") + proposed("ed") + run(" "), "pending change"],
  ["part of insertion", proposed("numbers") + run(" "), "pending change"],
  ["inserted suffix", run("number "), "pending change", run("Move here") + proposed("Z")],
  ["copy after replacement", run("number "), "pending change", replacement, "0"],
  [
    "suggested after insertion",
    run("number "),
    "pending change",
    run("Move here ") + proposed("now") + run(" or later"),
    "w",
  ],
  ["bookmark into link", bookmark("number") + run(" "), "Drop outside", inLink],
  ["note into link", run("number") + footnote + run(" "), "Drop outside", inLink],
  ["embedded citation", cite, "Drop outside", inControl],
] as const)(
  "drags selected text without losing its anchor (%s)",
  async (kind, content, refusal, destination = run("Move here Z"), afterLetter?: string) => {
    const note = kind === "note into link";
    const { screen, words, placeCaret, give, drafts } = await opened(
      kind === "late turn" ? { later: true } : { turn: 1 },
      [
        run("A ") + content + run("to review"),
        note ? bookmark("Dose 50") : run("Dose 50"),
        destination,
      ],
      note,
    );
    await using _ = screen;
    const editor = reader.editor!;
    const copy = kind.startsWith("copy");
    const citation = kind.endsWith("citation");
    if (kind.startsWith("suggested")) editor.setEditingMode("suggesting");
    placeCaret("A number");
    const { paragraphId } = editor.surface!.state().selection.anchor;
    const select = () =>
      editor.surface!.setSelection({
        anchor: { paragraphId, offset: kind === "partial bookmark" ? 3 : 2 },
        // Include the space when dropping just after a change. The editor
        // then pastes the text as-is, with no leading space of its own.
        head: { paragraphId, offset: citation ? 11 : note || afterLetter ? 9 : 8 },
      });
    if (kind !== "first move" && kind !== "late turn") give();
    if (kind.endsWith("comment")) {
      select();
      editor.exec({ type: "addComment", text: "Please check the number." });
    }
    select();
    const saved = () => unzipSync(editor.surface!.session.save());
    const before = saved();
    if (kind.endsWith("comment"))
      expect(strFromU8(before["word/comments.xml"]!)).toContain("Please check");
    if (copy) await userEvent.keyboard("{Alt>}");
    try {
      const source = words("A number")!.querySelector(".docx-line")!;
      const target = words("Move here")!.querySelector(".docx-line")!;
      const drop = middleOf(target, afterLetter ?? "Z");
      await userEvent.dragAndDrop(source, target, {
        sourcePosition: middleOf(source, "umb"),
        targetPosition: { ...drop, x: drop.x + (afterLetter ? 2 : -2) },
        force: true,
      });
    } finally {
      if (copy) await userEvent.keyboard("{/Alt}");
    }
    if (refusal) {
      if (kind === "late turn") give();
      await vi.waitFor(() => expect(notices()[0]?.textContent).toContain(refusal));
      expect(saved()).toEqual(before);
      expect(drafts()).toHaveLength(0);
      return;
    }
    await vi.waitFor(() =>
      expect(words(citation ? "Move here number (1) Z" : "Move here number Z")).toBeDefined(),
    );
    expect(words(copy ? "A number" : "A to review")).toBeDefined();
    const after = saved();
    const xml = strFromU8(after["word/document.xml"]!);
    if (citation) expect(xml.match(/ADDIN ZOTERO_ITEM/g)).toHaveLength(copy ? 2 : 1);
    if (kind === "whole bookmark")
      expect(xml).toMatch(/Move here.*bookmarkStart.*Study.*number.*bookmarkEnd/);
    if (kind === "copy comment") {
      expect(after["word/comments.xml"]).toEqual(before["word/comments.xml"]);
      expect(xml.match(/<w:commentRangeStart/g)).toHaveLength(1);
    }
    await screen.getByRole("button", { name: /^Undo/ }).click();
    await vi.waitFor(() => expect(words("Move here Z")).toBeDefined());
    expect(words(citation ? "A number (1) to review" : "A number to review")).toBeDefined();
  },
);

/** Keeps letters waiting for the turn however slow the machine is. The editor gives up after 2 s. */
function keepHolding() {
  const { setTimeout: later } = globalThis;
  return vi
    .spyOn(globalThis, "setTimeout")
    .mockImplementation(((run: () => void, ms?: number, ...rest: []) =>
      ms === 2000 ? 0 : later(run, ms, ...rest)) as typeof setTimeout);
}

it.each([
  ["before the next key", "30", "Test End 9 days \u2610 or \u2610"],
  ["after the next key", "30", "Test End 9 days \u2610 or \u2610"],
  ["on a box", "\u2610", "Test End 30 days \u2610 or \u2612"],
])("what one clicks while letters wait is what changes, %s", async (when, what, says) => {
  using _hold = keepHolding();
  const { screen, placeCaret, words, give, drafts, refused } = await opened({ later: true });
  await using _screen = screen;
  const LINE = "End 30 days";
  placeCaret(LINE);
  await userEvent.keyboard("{Home}Test ");
  const line = words(LINE)!;
  const at = { position: middleOf(line, what), force: true };
  await (what === "30" ? userEvent.dblClick(line, at) : userEvent.click(line, at));
  if (when === "before the next key") {
    give();
    await vi.waitFor(() => expect(words("Test End")).toBeDefined());
  }
  if (what === "30") await userEvent.keyboard("9");
  give();
  await vi.waitFor(() => expect(words("Test End")?.textContent).toBe(says));
  expect([drafts().length, refused()]).toEqual([0, null]);
});
it.each([
  ["after the next key", "selects 30", "End 35 days", "End 9 days"],
  ["before the next key", "selects 30", "End 35 days", "End 9 days"],
  ["late", "selects 30", "End 3035 days", "End 9 days"],
  ["late", "clicks in 30", "End 3035 days", "End 390 days"],
])(
  "a number they changed in part is not replaced as well, turn %s, who %s",
  async (when, how, says, card) => {
    const isLate = when === "late";
    using _hold = isLate ? undefined : keepHolding();
    const { screen, word, placeCaret, words, give, refused } = await opened(
      isLate ? { busy: true } : { later: true },
    );
    await using _screen = screen;
    const LINE = "End 30 days";
    placeCaret(LINE);
    await userEvent.keyboard("{Home}{ArrowRight>5/}{Shift>}{ArrowRight}{/Shift}5");
    const line = words(LINE)!;
    const at = { position: middleOf(line, "30"), force: true };
    await (how === "selects 30" ? userEvent.dblClick(line, at) : userEvent.click(line, at));
    const texts = () => word.view().drafts.map(({ text }) => text.split(" \u2610")[0]);
    if (isLate) expect(texts()).toEqual(["End 35 days"]);
    if (when !== "after the next key") {
      give();
      await vi.waitFor(() => expect(words(says)).toBeDefined());
    }
    await userEvent.keyboard("9");
    give();
    await vi.waitFor(() => expect(texts()).toEqual([card]));
    expect([words(says)?.isConnected, refused()]).toEqual([true, null]);
  },
);
// Exercise the full review rail well clear of the collapse threshold, including
// when the browser reserves space for scrollbars.
async function openedForReview(...args: Parameters<typeof opened>) {
  await page.viewport(1360, 900);
  const fixture = await opened(...args);
  fixture.screen.container.style.width = "1320px";
  return fixture;
}

it("keeps a deletion under review while someone types in the neighboring word", async () => {
  const deletion = '<w:del w:id="2" w:author="Cy"><w:r><w:delText>gone</w:delText></w:r></w:del>';
  const { screen, goTo, words } = await openedForReview({ turn: 1 }, [
    run("a") + deletion + run("z"),
    run("Dose 50"),
  ]);
  await using _ = screen;
  await goTo("a");
  await userEvent.keyboard("{Home}X");
  await vi.waitFor(() => expect(words("Xa")).toBeDefined());
  expect(screen.container.querySelectorAll('[data-review="revision"]')).toHaveLength(1);
  const saved = unzipSync(reader.editor!.surface!.session.save());
  expect(strFromU8(saved["word/document.xml"]!)).toContain("gone");
});

it.each([
  ["deletion", ""],
  ["replacement", "new "],
] as const)("shows the whole %s across a tagged result", async (_kind, replacement) => {
  const deleted = (id: number, text: string) =>
    `<w:del w:id="${id}" w:author="Ada"><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
  const start = (id: number) => `<w:customXmlDelRangeStart w:id="${id}" w:author="Ada"/>`;
  const end = (id: number) => `<w:customXmlDelRangeEnd w:id="${id}"/>`;
  const control = `<w:sdt><w:sdtPr><w:tag w:val="result"/><w:id w:val="8"/></w:sdtPr><w:sdtContent>${end(13)}${deleted(14, "0.087")}${start(15)}</w:sdtContent></w:sdt>`;
  const { screen, words, word } = await openedForReview({ turn: 1 }, [
    run("Results ") +
      deleted(12, "mean ") +
      start(13) +
      control +
      end(15) +
      deleted(16, " units") +
      (replacement ? proposed(replacement, 17) : "") +
      run("here."),
    run("Another ") + deleted(14, "0.087"),
    run("Dose 50"),
  ]);
  await using _ = screen;
  const cards = () => [...screen.container.querySelectorAll('[data-review="revision"]')];
  const quoted = () => cards().map((card) => card.querySelector("del")?.textContent);
  const whole = () => {
    expect(quoted()).toEqual(["mean 0.087 units", "0.087"]);
    expect(cards()[0]!.querySelector("ins")?.textContent ?? "").toBe(replacement);
  };
  await vi.waitFor(whole);
  await userEvent.click(cards()[0]!.querySelector('button[aria-label="Accept"]')!);
  await vi.waitFor(() => expect(quoted()).toEqual(["0.087"]));
  expect(words(`Results ${replacement}here.`)).toBeDefined();
  word.view().opened!.session.undo();
  await vi.waitFor(whole);
});

it("rejects only the selected card when another paragraph reuses its revision number", async () => {
  const { screen, words } = await openedForReview({ turn: 1 }, [
    run("Dose 5") + proposed("0"),
    run("Dose 6") + proposed("1"),
  ]);
  await using _ = screen;
  const cards = () => screen.container.querySelectorAll('[data-review="revision"]');
  await vi.waitFor(() => expect(cards()).toHaveLength(2));
  await userEvent.click(cards()[0]!.querySelector('button[aria-label="Reject"]')!);
  await vi.waitFor(() => expect(cards()).toHaveLength(1));
  expect(words("Dose 50")).toBeUndefined();
  expect(words("Dose 61")).toBeDefined();
});

// bulkReview.scient.test.ts checks accept/reject, saved XML and undo/redo
// across all stories. Here the rail must work even with no body revisions.
it("opens review and restores the cards on undo when only headers, footers and notes have changes", async () => {
  const { screen, word } = await openedForReview({ turn: 1 }, [run("Dose 50")], true);
  await using _ = screen;
  const editor = reader.editor!;
  const count = () => editor.getReviewItems().filter(({ kind }) => kind === "revision").length;
  const card = () => screen.container.querySelector('[data-review="revision"]');
  const visible = () => {
    expect(count()).toBe(4);
    expect(card()).toBeVisible();
  };
  await vi.waitFor(visible);
  editor.exec({ type: "rejectAllRevisions" });
  await vi.waitFor(() => {
    expect(count()).toBe(0);
    expect(card()).toBeNull();
  });
  word.view().opened!.session.undo();
  await vi.waitFor(visible);
});

it("does not apply a bulk decision to a revision restored by undo before it renders", async () => {
  const { screen, word, give } = await openedForReview({ busy: true });
  await using _screen = screen;
  const editor = reader.editor!;
  const cards = () => screen.container.querySelectorAll('[data-review="revision"]').length;
  give();
  await vi.waitFor(() => expect(cards()).toBe(1));
  const [first] = editor.getReviewItems().filter(({ kind }) => kind === "revision");
  editor.acceptReviewItem(first!.key);
  await vi.waitFor(() => expect(cards()).toBe(0));
  word.view().opened!.session.undo();
  expect(cards()).toBe(0);
  const all = { type: "rejectAllRevisions" } as const;
  editor.exec(all);
  await vi.waitFor(() => expect(cards()).toBe(1));
  // It is painted a moment later.
  await vi.waitFor(() => {
    editor.exec(all);
    expect(cards()).toBe(0);
  });
});

async function resizePanel(deferred = false) {
  // Packages over 512 KiB uncompressed open behind a frame. Keep the same visible text.
  const padding = deferred ? `<!--${"x".repeat(600 * 1024)}-->` : "";
  const fixture = await opened({ turn: 1 }, [
    run("Dose 50") + padding,
    ...Array.from({ length: 80 }, (_, i) => run(`Paragraph ${i}.`)),
  ]);
  const { container } = fixture.screen;
  const scroller = container.querySelector<HTMLElement>(".docx-editor__scroll-container")!;
  const editor = reader.editor!;
  const resize = async (width: number) => {
    const scale = editor.getRenderScale();
    container.style.width = `${width}px`;
    await vi.waitFor(() => expect(editor.getRenderScale()).not.toBe(scale));
  };
  const line = (i: number) => fixture.words(`Paragraph ${i}.`)!;
  const top = (i: number) =>
    line(i).getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  await resize(600);
  return { ...fixture, scroller, editor, resize, top };
}

it.each(["immediate", "deferred"])(
  "resizing keeps the document start in view and respects manual zoom (%s open)",
  async (opening) => {
    const { screen, scroller, editor, resize } = await resizePanel(opening === "deferred");
    await using _ = screen;
    expect(reader.opening).toBe(opening === "deferred");
    expect(scroller.scrollTop).toBe(0);
    await resize(920);
    expect(scroller.scrollTop).toBe(0);
    editor.setZoom(1.25);
    screen.container.style.width = "600px";
    await vi.waitFor(() => expect(scroller.clientWidth).toBeLessThan(700));
    expect(editor.getZoomMode().type).toBe("fixed");
    expect(editor.getZoom()).toBe(1.25);
  },
);

it.each(["active", "blurred", "offscreen"])(
  "resizing follows only a visible editing caret (%s)",
  async (caret) => {
    const { screen, goTo, scroller, editor, resize, top } = await resizePanel();
    await using _ = screen;
    await goTo("Paragraph 12.");
    const pages = screen.container.querySelector<HTMLElement>(".docx-pages")!;
    if (caret === "blurred") {
      screen.container.tabIndex = -1;
      screen.container.focus();
    }
    expect(pages.matches(":focus")).toBe(caret !== "blurred");
    const first = caret === "offscreen" ? 32 : 6;
    scroller.scrollTop += top(first);
    const y = () => editor.getCaretRect()!.top;
    const start = y();
    expect(start < scroller.getBoundingClientRect().top).toBe(caret === "offscreen");
    for (const width of [880, 600]) {
      await resize(width);
      expect(Math.abs(caret === "active" ? y() - start : top(first))).toBeLessThan(2);
    }
    if (caret === "blurred") {
      await goTo("Paragraph 15.");
      const editing = y();
      await resize(880);
      expect(Math.abs(y() - editing)).toBeLessThan(2);
    }
  },
);
it("zooms a trackpad pinch around the pointer and leaves ordinary scrolling alone", async () => {
  const { screen, scroller, editor, words } = await resizePanel();
  await using _ = screen;
  const wheel = (ctrlKey: boolean, deltaY: number, clientX: number, clientY: number) => {
    const event = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      ctrlKey,
      deltaY,
      clientX,
      clientY,
    });
    scroller.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(wheel(false, -50, 100, 100)).toBe(false);
  expect(editor.getZoomMode().type).toBe("fit");
  const initial = editor.getZoom();
  expect(wheel(true, -25, 100, 100)).toBe(true);
  await vi.waitFor(() => expect(editor.getZoom()).toBeGreaterThan(initial));
  expect(editor.getZoomMode().type).toBe("fixed");

  editor.setZoom(1);
  scroller.scrollLeft = 40;
  scroller.scrollTop = 420;
  const point = () => words("Paragraph 32.")!.getBoundingClientRect();
  const { left, top } = point();
  const inOut = async (step: number, zoom: number) => {
    // Two gesture deltas in the same frame must accumulate.
    wheel(true, step, left, top);
    wheel(true, step, left, top);
    await vi.waitFor(() => expect(editor.getZoom()).toBeCloseTo(zoom));
    expect(Math.abs(point().left - left)).toBeLessThan(2);
    expect(Math.abs(point().top - top)).toBeLessThan(2);
  };
  await inOut(-15, Math.exp(0.3));
  await inOut(15, 1);
});

it("keeps both review decisions reachable when fitting a narrow page", async () => {
  const { screen } = await opened({ turn: 1 });
  await using _ = screen;
  const root = screen.container;
  root.style.width = "300px";
  const zoom = screen.getByRole("button", { name: /Zoom level:/i });
  await zoom.click();
  await page.getByRole("menuitemradio", { name: /Fit.*width/i }).click();
  const scroller = root.querySelector<HTMLElement>(".docx-editor__scroll-container")!;
  const marker = screen.getByRole("button", { name: "Suggestion", exact: true });
  await vi.waitFor(() => {
    expect(reader.editor!.getZoom()).toBeGreaterThanOrEqual(0.5);
    expect(root.scrollWidth).toBe(root.clientWidth);
    expect(marker.element()).toBeVisible();
  });
  const withinScroller = (element: Element) => {
    // The document reserves a scrollbar gutter on both sides on some platforms.
    const left = scroller.getBoundingClientRect().left + scroller.clientLeft;
    const box = element.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(left);
    expect(box.right).toBeLessThanOrEqual(left + scroller.clientWidth);
    return box;
  };
  const reachable = () => {
    const box = withinScroller(marker.element());
    const hit = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    expect(marker.element().contains(hit)).toBe(true);
  };
  await vi.waitFor(reachable);
  // Exercise an inset client area even on systems with overlay scrollbars.
  if (scroller.clientLeft === 0) {
    scroller.style.borderInline = "15px solid transparent";
    await vi.waitFor(reachable);
  }
  scroller.scrollLeft = scroller.scrollWidth;
  await vi.waitFor(reachable);
  await marker.click();
  for (const left of [scroller.scrollLeft, 0]) {
    scroller.scrollLeft = left;
    await vi.waitFor(() => {
      const card = root.querySelector('[data-card] [data-review="revision"]')!;
      withinScroller(card);
      for (const name of ["Accept", "Reject"]) {
        expect(screen.getByRole("button", { name, exact: true }).element()).toBeVisible();
      }
    });
  }
});

const ask = () => page.getByRole("button", { name: "Ask in chat", exact: true });
async function quotableWord(body = BODY, answer: Parameters<typeof opened>[0] = { turn: 1 }) {
  const citeText = vi.fn<ChatComposerHandle["citeText"]>(() => true);
  const side = vi.fn<(citation: ComposerCitation) => void>();
  const composer = { current: { citeText } as unknown as ChatComposerHandle };
  const thread = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };
  const file = { citeThread: thread, cwd: "/project", path: "notes/study.docx" };
  const room = await opened(answer, body, false, (editor) => (
    <ComposerHandleContext value={composer}>
      <OfficeFileContext value={file}>
        <SideChatCitationContext value={side}>{editor}</SideChatCitationContext>
      </OfficeFileContext>
    </ComposerHandleContext>
  ));
  return { ...room, citeText, side, file, thread };
}

it("maps the selected duplicate after hidden text or a citation and stops quotes before fields", async () => {
  const field =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> CITATION Li </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
    run("[12]") +
    '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  // In every case the difference between the two counts used to address the other 118.
  const body = [
    "<w:r><w:rPr><w:vanish/></w:rPr><w:t>wxyz</w:t></w:r>" + run("118 118 end"),
    "<w:r><w:t>co</w:t><w:softHyphen/><w:t>op</w:t><w:softHyphen/><w:t>er</w:t><w:softHyphen/><w:t>ation</w:t><w:softHyphen/></w:r>" +
      run(" 118 118 end"),
    field + run(" 118/118 end"),
    run("As reported") + `<w:fldSimple w:instr=" SEQ Table ">${run("12")}</w:fldSimple>`,
    run("Dose 50"),
  ];
  const { screen, panels } = await quotableWord(body);
  await using _ = screen;
  const editor = reader.editor!;
  const bytes = Uint8Array.from(atob(wordFile(body, false)), (c) => c.charCodeAt(0));
  const paragraphs = editor.getParagraphs().slice(0, 3);
  expect(paragraphs).toHaveLength(3);
  for (const [index, p] of paragraphs.entries()) {
    const at = p.text.lastIndexOf("118");
    const doc = new OfficeDocument(bytes);
    const before = doc.read()[index]!;
    const n = panels.length;
    editor.exec({
      type: "setSelection",
      range: {
        anchor: { blockId: p.blockId, offset: at + 3 },
        head: { blockId: p.blockId, offset: at },
      },
    });
    await vi.waitFor(() => expect(panels.length).toBeGreaterThan(n));
    const selection = panels.at(-1)?.selection;
    expect(selection).toMatchObject({ text: "118", model: [at, at + 3] });
    const call = new AgentDesk("agent:1").replaceSelection("handle", "126", () => selection!);
    try {
      const result = await call.run(doc, "d");
      expect(result.changed.map((paragraph) => paragraph.text)).toEqual([
        before.text.replace(/118 end$/u, "126 end"),
      ]);
    } finally {
      call.leave();
      doc.destroy();
    }
  }
  // A quote ending immediately before a field must not include the field's result.
  const beforeField = editor.getParagraphs()[3]!.blockId;
  const n = panels.length;
  editor.exec({
    type: "setSelection",
    range: {
      anchor: { blockId: beforeField, offset: 3 },
      head: { blockId: beforeField, offset: 11 },
    },
  });
  await vi.waitFor(() => expect(panels.length).toBeGreaterThan(n));
  expect(panels.at(-1)?.selection).toMatchObject({
    text: "reported",
    from: { offset: 3 },
    to: { offset: 11 },
  });
});

it("quotes a Hebrew drag and a keyboard selection from Word into their chosen chats", async () => {
  const text = "תחילת המחקר הרפואי בישראל";
  const { screen, words, goTo, citeText, side, file, thread } = await quotableWord([
    ...BODY,
    run(text),
  ]);
  await using _ = screen;
  // The editor handles pointerdown, so Chromium emits pointerup without a mouseup.
  const line = words(text)!.querySelector(".docx-line")!;
  const { width } = line.getBoundingClientRect();
  await userEvent.dragAndDrop(line, line, {
    sourcePosition: { x: width - 1, y: 7 },
    targetPosition: { x: 1, y: 7 },
    force: true,
  });
  await expect.element(ask()).toBeVisible();
  const action = ask().element().getBoundingClientRect();
  const selected = line.getBoundingClientRect();
  expect(action.top >= selected.bottom || action.bottom <= selected.top).toBe(true);
  await ask().click();
  expect(citeText).toHaveBeenCalledOnce();
  const [citation, anchor] = citeText.mock.calls[0]!;
  expect(citation).toMatchObject({
    ...thread,
    kind: "office",
    cwd: file.cwd,
    path: file.path,
    unit: "page",
    page: 1,
    text,
  });
  expect(anchor?.resolveRects?.().length).toBeGreaterThan(0);
  if (!isOfficeCitation(citation)) throw new Error("Expected Office quote");
  openOfficeCitation(citation, file.cwd, (_surface, show) => show());
  const mark = () => screen.container.querySelector(".docx-text-highlight");
  await vi.waitFor(() => expect(mark()).not.toBeNull());
  await goTo("Plain line");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  expect(mark()).toBeNull();
  await page.getByRole("button", { name: "Ask in side chat", exact: true }).click();
  expect(side).toHaveBeenCalledWith(
    expect.objectContaining({ ...thread, text: "Plain line", path: file.path }),
  );
  expect(citeText).toHaveBeenCalledOnce();
});

it("quotes only accepted words across a tracked replacement and reopens both surviving stretches", async () => {
  const removed = '<w:del w:id="2" w:author="Cy"><w:r><w:delText>50</w:delText></w:r></w:del>';
  const { screen, goTo, citeText, file, panels } = await quotableWord([
    run("Dose ") + removed + proposed("60") + run(" mg"),
    run("Results"),
    run("Last"),
  ]);
  await using _ = screen;
  const editor = reader.editor!;
  await goTo("Dose ");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  expect(editor.query({ type: "selectedText" })).toBe("Dose 5060 mg");
  await ask().click();
  const citation = citeText.mock.calls[0]![0];
  if (!isOfficeCitation(citation)) throw new Error("Expected Office quote");
  expect(citation.text).toBe("Dose 60 mg");
  expect(citation).toMatchObject({
    word: {
      version: "d:0",
      from: { paragraph: expect.stringMatching(/^[A-Fa-f0-9]{8}$/u), offset: 0 },
      to: { offset: 10 },
    },
  });
  await vi.waitFor(() =>
    expect(panels.at(-1)).toMatchObject({
      visible: true,
      threadId: "thread",
      pending: false,
      waitingDrafts: 0,
      selection: { ...("word" in citation && citation.word), text: "Dose 60 mg" },
    }),
  );
  using highlight = vi.spyOn(editor, "setHighlights");
  openOfficeCitation(citation, file.cwd, (_surface, show) => show());
  await vi.waitFor(() =>
    expect(highlight).toHaveBeenCalledWith("quote", [
      expect.objectContaining({ start: 0, length: 5 }),
      expect.objectContaining({ start: 7, length: 5 }),
    ]),
  );
  await goTo("Results");
  await userEvent.keyboard("{Shift>}{ArrowUp}{Home}{/Shift}");
  expect(wordPassage(editor, editor.getSelectionRange())?.text).toBe("Dose 60 mg\nResults");
  await goTo("Dose ");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  await expect.element(ask()).toBeVisible();
  const stale = ask().element() as HTMLButtonElement;
  const { anchor } = editor.getSelectionRange()!;
  const select = (start: number, end: number) =>
    editor.exec({
      type: "setSelection",
      range: { anchor: { ...anchor, offset: start }, head: { ...anchor, offset: end } },
    });
  select(5, 7);
  expect(wordPassage(editor, editor.getSelectionRange())).toBeNull();
  stale.click();
  expect(citeText).toHaveBeenCalledOnce();
  select(6, 9);
  expect(wordPassage(editor, editor.getSelectionRange())).toMatchObject({
    text: "60",
    prefix: "Dose ",
    suffix: " mg",
  });
  select(0, 12);
  editor.exec({ type: "setReviewDisplayMode", mode: "proposed" });
  expect(wordPassage(editor, editor.getSelectionRange())?.text).toBe("Dose 60 mg");
  editor.exec({ type: "setReviewDisplayMode", mode: "original" });
  expect(wordPassage(editor, editor.getSelectionRange())).toBeNull();
});

it("lets Word replay Tab to the next cell while editing and reach Ask while viewing", async () => {
  const { screen, goTo, give, words } = await quotableWord(BODY, { later: true });
  await using _ = screen;
  await goTo("Cell");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  await expect.element(ask()).toBeVisible();
  const editor = reader.editor!;
  const first = editor.getSelectionRange()!.head.blockId;
  await userEvent.keyboard("{Tab}");
  give();
  await vi.waitFor(() => expect(editor.getSelectionRange()!.head.blockId).not.toBe(first));
  expect(editor.getParagraphText(editor.getSelectionRange()!.head.blockId)?.text).toBe("Cell");
  editor.setEditingMode("viewing");
  const line = words("Plain line")!.querySelector(".docx-line")!;
  await userEvent.dragAndDrop(line, line, {
    sourcePosition: { x: 1, y: 7 },
    targetPosition: { x: line.getBoundingClientRect().width - 1, y: 7 },
    force: true,
  });
  await expect.element(ask()).toBeVisible();
  await userEvent.keyboard("{Tab}");
  await expect.element(ask()).toHaveFocus();
});

it.each([
  ["RTL aligned left", '<w:pPr><w:bidi/><w:jc w:val="right"/></w:pPr>', "שלום"],
  ["LTR aligned right", '<w:pPr><w:jc w:val="right"/></w:pPr>', "שָׁלוֹם"],
  ["RTL in English", "<w:pPr><w:bidi/></w:pPr>", "Here"],
])(
  "keeps a space next to the primary caret on an isolated run (%s)",
  async (_scenario, properties, text) => {
    const { screen, give, placeCaret, words } = await opened({ turn: 1 }, [
      properties + run("Start"),
      run("Dose 50"),
    ]);
    await using _ = screen;
    give();
    placeCaret("Start");
    await userEvent.keyboard("{Shift>}{Home}{/Shift}");
    await composes(text);
    await vi.waitFor(() => expect(words(text)).toBeDefined());
    const x = () => reader.editor!.getCaretRect()!.left;
    const before = x();
    await composes(" ");
    await vi.waitFor(() => expect(words(text + " ")).toBeDefined());
    expect(Math.abs(x() - before)).toBeLessThan(10);
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(words(text)?.textContent).toBe(text));
    expect(Math.abs(x() - before)).toBeLessThan(1);
  },
);

it.each([
  [true, "אני רוצה ", "hello world", " שלום"],
  [false, "We saw ", "שלום עכשיו", " again"],
] as const)(
  "keeps the primary caret on the same side through a script switch (RTL %s)",
  async (rtl, start, phrase, tail) => {
    const { screen, give, placeCaret, words } = await opened({ turn: 1 }, [
      (rtl ? "<w:pPr><w:bidi/></w:pPr>" : "") + run("Start"),
      run("Dose 50"),
    ]);
    await using _ = screen;
    give();
    placeCaret("Start");
    await userEvent.keyboard("{Shift>}{Home}{/Shift}");
    await composes(start);
    await vi.waitFor(() => expect(words(start)).toBeDefined());
    const editor = reader.editor!;
    const surface = editor.surface!;
    const head = () => surface.state().selection.head;
    const x = () => editor.getCaretRect()!.left;
    const lineStart = x();
    for (const char of phrase) await composes(char);
    await vi.waitFor(() => expect(words(start + phrase)).toBeDefined());
    const end = head();
    expect(end.offset).toBe(start.length + phrase.length);
    const before = x();
    expect((before - lineStart) * (rtl ? -1 : 1)).toBeGreaterThan(20);
    await composes(tail);
    await vi.waitFor(() => expect(words(start + phrase + tail)).toBeDefined());
    surface.setSelection({ anchor: end, head: end });
    const boundary = x();
    for (const [first, reverse, sign] of [
      ["{ArrowLeft}", "{ArrowRight}", -1],
      ["{ArrowRight}", "{ArrowLeft}", 1],
    ] as const) {
      await userEvent.keyboard(first);
      expect(head().paragraphId).toBe(end.paragraphId);
      expect((x() - boundary) * sign).toBeGreaterThan(1);
      await userEvent.keyboard(reverse);
      expect(head()).toEqual(end);
    }
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => expect(words(start + phrase.slice(0, -1) + tail)).toBeDefined());
    expect(Math.abs(x() - boundary)).toBeLessThan(15);
  },
);

it("selects just the intended letters in a proportional font at different zoom levels", async () => {
  await page.viewport(1250, 980);
  const prefix = "אני רוצה ";
  const { screen, give, words } = await opened({ turn: 1 }, [
    "<w:pPr><w:bidi/></w:pPr>" + run(prefix + "hello world שלום"),
    run("Dose 50"),
  ]);
  await using _ = screen;
  give();
  const editor = reader.editor!;
  const target = "hello wor";
  for (const zoom of [1, 0.75, 1.25]) {
    editor.setZoom(zoom);
    await vi.waitFor(() => expect(editor.getZoom()).toBeCloseTo(zoom));
    const frame = window.frameElement!.getBoundingClientRect();
    const point = (offset: number) => {
      const walker = document.createTreeWalker(words(prefix)!, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const length = text.textContent!.length;
        if (offset >= length) {
          offset -= length;
          continue;
        }
        const r = document.createRange();
        r.setStart(text, offset);
        r.setEnd(text, offset + 1);
        const box = r.getBoundingClientRect();
        return {
          x: frame.left + box.left + box.width * 0.15,
          y: frame.top + box.top + box.height / 2,
          button: "left",
          clickCount: 1,
        } as const;
      }
      throw new Error("Missing target glyph");
    };
    const start = point(prefix.length),
      stop = point(prefix.length + target.length);
    for (const [from, to] of [
      [start, stop],
      [stop, start],
    ] as const) {
      await cdp().send("Input.dispatchMouseEvent", { ...from, type: "mousePressed", buttons: 1 });
      await cdp().send("Input.dispatchMouseEvent", { ...to, type: "mouseMoved", buttons: 1 });
      await cdp().send("Input.dispatchMouseEvent", { ...to, type: "mouseReleased", buttons: 0 });
      const { anchor, head } = editor.surface!.state().selection;
      expect([Math.min(anchor.offset, head.offset), Math.max(anchor.offset, head.offset)]).toEqual([
        prefix.length,
        prefix.length + target.length,
      ]);
    }
  }
});

it("saves paired punctuation, spaces and dates on the intended side of typed runs", async () => {
  const { screen, give, placeCaret, words } = await opened({ turn: 1 }, [
    "<w:pPr><w:bidi/></w:pPr>" + run("נבדק"),
    run("Dose 50"),
  ]);
  await using _ = screen;
  give();
  placeCaret("נבדק");
  const text = " (MRI scan) בתאריך 12/09/2026, נכון?";
  for (const ch of text) await composes(ch);
  await vi.waitFor(() => expect(words("נבדק" + text)).toBeDefined());
  const file = reader.editor!.surface!.session.save();
  const xml = new DOMParser().parseFromString(
    strFromU8(unzipSync(file)["word/document.xml"]!),
    "application/xml",
  );
  const first = xml.getElementsByTagNameNS("*", "p")[0]!;
  const rtl = [...first.getElementsByTagNameNS("*", "r")].flatMap((r) => {
    const direction = r.getElementsByTagNameNS("*", "rtl")[0];
    return Array<boolean>(r.textContent!.length).fill(
      !!direction && direction.getAttribute("w:val") !== "0",
    );
  });
  for (const [value, right] of [
    ["(MRI scan)", false],
    [" בתאריך ", true],
    ["12/09/2026", false],
    [", נכון?", true],
  ] as const) {
    const i = first.textContent!.indexOf(value);
    expect(i).toBeGreaterThan(-1);
    expect(rtl.slice(i, i + value.length)).toEqual(Array<boolean>(value.length).fill(right));
  }
});

it("does not quote on the third click after a slightly moving double click", async () => {
  const { screen, words, citeText } = await quotableWord();
  await using _ = screen;
  const box = words("Plain line")!.querySelector(".docx-line")!.getBoundingClientRect();
  const frame = window.frameElement!.getBoundingClientRect();
  const x = box.left + 12,
    y = box.top + 6;
  const click = async (clickCount: number) => {
    const point = { x: x + frame.left, y: y + frame.top, button: "left", clickCount } as const;
    await cdp().send("Input.dispatchMouseEvent", { ...point, type: "mousePressed", buttons: 1 });
    await cdp().send("Input.dispatchMouseEvent", {
      ...point,
      type: "mouseReleased",
      x: point.x + 1,
      buttons: 0,
    });
  };
  // The editor counts clicks within 500 ms of each other, which a busy runner can exceed.
  using _now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
  await click(1);
  await click(2);
  await expect.element(ask()).toBeVisible();
  expect(words("Plain line")!.contains(document.elementFromPoint(x, y))).toBe(true);
  await click(3);
  expect(citeText).not.toHaveBeenCalled();
});

it("follows the first letter in a fresh paragraph and lets Enter start fresh again", async () => {
  const { screen, placeCaret, give } = await opened({ turn: 1 });
  await using _ = screen;
  give();
  const paragraphs = () =>
    new DOMParser()
      .parseFromString(
        strFromU8(unzipSync(reader.editor!.surface!.session.save())["word/document.xml"]!),
        "application/xml",
      )
      .getElementsByTagNameNS("*", "p");
  placeCaret("Plain line");
  await userEvent.keyboard("{Enter}");
  const first = [...paragraphs()].findIndex((p) => p.textContent === "Plain line") + 1;
  const check = async (index: number, text: string, right: boolean) => {
    await vi.waitFor(() => {
      const p = paragraphs()[index]!;
      expect(p.textContent).toBe(text);
      expect(p.getElementsByTagNameNS("*", "bidi")).toHaveLength(right ? 1 : 0);
      expect(reader.editor!.snapshot().formatting?.alignment).toBe(right ? "right" : "left");
    });
  };
  await composes("42. ?");
  await check(first, "42. ?", false);
  await userEvent.keyboard("{Backspace}");
  await check(first, "42. ", false);
  await composes("s", "sh", "שלום");
  await check(first, "42. שלום", true);
  await composes(" hello world");
  await check(first, "42. שלום hello world", true);
  await userEvent.keyboard("{Enter}");
  await composes("English שלום");
  await check(first + 1, "English שלום", false);
  expect(paragraphs()[first]!.getElementsByTagNameNS("*", "bidi")).toHaveLength(1);
});

it.each(["Align Left", "Center"])(
  "respects an explicit %s on a fresh paragraph",
  async (choice) => {
    const { screen, placeCaret, give } = await opened({ turn: 1 });
    await using _ = screen;
    give();
    placeCaret("Plain line");
    await userEvent.keyboard("{Enter}");
    await page.getByRole("menuitem", { name: "Align", exact: true }).click();
    await page.getByRole("menuitemradio", { name: choice, exact: true }).click();
    await composes("שלום");
    await vi.waitFor(() => {
      const xml = strFromU8(
        unzipSync(reader.editor!.surface!.session.save())["word/document.xml"]!,
      );
      expect(xml).toContain("שלום");
      expect(xml).not.toContain("<w:bidi");
      expect(reader.editor!.snapshot().formatting?.alignment).toBe(
        choice === "Center" ? "center" : "left",
      );
    });
  },
);

it.each(["menu", "dialog", "shortcut"])(
  "keeps manual LTR from the %s through Enter",
  async (route) => {
    const { screen, placeCaret, give } = await opened({ turn: 1 }, [
      run("Plain line"),
      "<w:pPr><w:bidi/></w:pPr>" + run("Dose 50"),
    ]);
    await using _ = screen;
    give();
    placeCaret("Plain line");
    await userEvent.keyboard("{Enter}");
    if (route === "menu") {
      await page.getByRole("menuitem", { name: "Align", exact: true }).click();
      await page.getByRole("menuitemradio", { name: "Left-to-right text", exact: true }).click();
    } else if (route === "dialog") {
      reader.editor!.exec({ type: "setParagraphFormat", direction: "ltr" });
    } else {
      for (const type of ["keydown", "keyup"])
        document.activeElement!.dispatchEvent(
          new KeyboardEvent(type, {
            key: "Shift",
            code: "ShiftLeft",
            location: 1,
            ctrlKey: true,
            shiftKey: type === "keydown",
            bubbles: true,
            cancelable: true,
          }),
        );
    }
    for (const text of ["שלום", "המשך"]) {
      await composes(text);
      await vi.waitFor(() => {
        const xml = strFromU8(
          unzipSync(reader.editor!.surface!.session.save())["word/document.xml"]!,
        );
        const paragraphs = new DOMParser()
          .parseFromString(xml, "application/xml")
          .getElementsByTagNameNS("*", "p");
        const paragraph = [...paragraphs].find((p) => p.textContent === text)!;
        expect(paragraph.getElementsByTagNameNS("*", "bidi")).toHaveLength(0);
        expect(reader.editor!.snapshot().formatting?.alignment).toBe("left");
      });
      if (text === "שלום") await userEvent.keyboard("{Enter}");
    }
  },
);

it("undoes and redoes an automatic paragraph direction together with the first letter", async () => {
  const { screen, placeCaret, give, word } = await opened({ turn: 1 });
  await using _ = screen;
  give();
  placeCaret("Plain line");
  await userEvent.keyboard("{Enter}");
  const xml = () =>
    strFromU8(unzipSync(reader.editor!.surface!.session.save())["word/document.xml"]!);
  await composes("א");
  await vi.waitFor(() => expect(xml()).toContain("<w:bidi"));
  const session = word.view().opened!.session;
  session.undo();
  await vi.waitFor(() => expect(xml()).not.toContain("א"));
  expect(xml()).not.toContain("<w:bidi");
  session.redo();
  await vi.waitFor(() => expect(xml()).toContain("א"));
  expect(xml()).toContain("<w:bidi");
});

it("withdraws the document selection while the Word view is hidden", async () => {
  const { screen, goTo, panels } = await quotableWord();
  await using _ = screen;
  await goTo("Plain line");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  await vi.waitFor(() => expect(panels.at(-1)?.selection?.text).toBe("Plain line"));
  screen.container.style.display = "none";
  await vi.waitFor(() => expect(panels.at(-1)?.visible).toBe(false));
  expect(panels.at(-1)?.selection).toBeUndefined();
  screen.container.style.display = "flex";
  await vi.waitFor(() => expect(panels.at(-1)?.visible).toBe(true));
  await goTo("Plain line");
  await vi.waitFor(() => expect(panels.at(-1)?.selection).toBeUndefined());
});

it.each(["immediate", "deferred"])(
  "offers to comment on selected words in a document without comments after %s opening",
  async (opening) => {
    // A document past the editor's size limit shows before its pages are in.
    const padding = opening === "deferred" ? `<!--${"x".repeat(600 * 1024)}-->` : "";
    const { screen, placeCaret } = await opened({ turn: 1 }, [
      run("Plain line") + padding,
      run("Dose 50"),
    ]);
    await using _ = screen;
    expect(reader.opening).toBe(opening === "deferred");
    placeCaret("Plain line");
    await userEvent.keyboard("{Shift>}{Home}{/Shift}");
    await expect
      .element(screen.getByRole("button", { name: "Add comment", exact: true }))
      .toBeVisible();
  },
);

const FILE_OF_ONE = new Uint8Array(1);
/** A document of its size in the panel, kept as the Word editor keeps it. */
function Kept({ id, children }: { readonly id: string; readonly children?: ReactElement }) {
  const [file] = useState(() => new Uint8Array(8));
  const onUnsent = useKeptWord(id, file);
  return (
    <div data-kept={id} style={{ display: "flex", height: 800 }}>
      {children ? cloneElement(children, { onUnsent } as object) : null}
    </div>
  );
}

it.each(["comment", "reply"])(
  "keeps an unsent %s however many documents are opened after it",
  async (kind) => {
    const go: { to: (id: string) => void } = { to: nothing };
    function Panel({ editor }: { readonly editor: ReactElement }) {
      const [id, setId] = useState("one");
      useEffect(() => void Object.assign(go, { to: setId }), []);
      return (
        <ScientDocumentShelf className="flex-1">
          <ShelfItem shelfKey={id}>
            <Kept id={id}>{id === "one" ? editor : <span />}</Kept>
          </ShelfItem>
        </ScientDocumentShelf>
      );
    }
    const { screen, placeCaret } = await opened({ turn: 1 }, BODY, false, (editor) => (
      <Panel editor={editor} />
    ));
    await using _ = screen;
    const first = document.querySelector('[data-kept="one"]');
    placeCaret("Plain line");
    await userEvent.keyboard("{Shift>}{Home}{/Shift}");
    const field = screen.getByRole("textbox", { name: "Comment", exact: true });
    await screen.getByRole("button", { name: "Add comment", exact: true }).click();
    if (kind === "reply") {
      await field.fill("First");
      await screen.getByRole("button", { name: "Comment", exact: true }).click();
      await screen.getByRole("button", { name: "Reply", exact: true }).click();
    }
    await field.fill("Check the dose");
    for (const id of ["two", "three", "four", "five"]) {
      go.to(id);
      await vi.waitFor(() => expect(document.querySelector(`[data-kept="${id}"]`)).not.toBeNull());
    }
    // The window keeps two others, as before.
    await vi.waitFor(() => expect(document.querySelector('[data-kept="two"]')).toBeNull());
    go.to("one");
    await expect.element(field).toHaveValue("Check the dose");
    expect(document.querySelector('[data-kept="one"]')).toBe(first);
    // Given up, it goes like the others.
    await screen.getByRole("button", { name: "Cancel", exact: true }).click();
    for (const id of ["six", "seven", "eight", "nine"]) {
      go.to(id);
      await vi.waitFor(() => expect(document.querySelector(`[data-kept="${id}"]`)).not.toBeNull());
    }
    await vi.waitFor(() => expect(document.querySelector('[data-kept="one"]')).toBeNull());
  },
);

it("says again that a document is not saved when its view hides or shows", async () => {
  const said: boolean[] = [];
  function Unsaved() {
    usePendingWord(true, true, (pending) => void said.push(pending));
    useKeptWord("unsaved", FILE_OF_ONE);
    return <p>Unsaved</p>;
  }
  const view = (id: string) => (
    <ScientDocumentShelf>
      <ShelfItem shelfKey={id}>{id === "unsaved" ? <Unsaved /> : <p>Other</p>}</ShelfItem>
    </ScientDocumentShelf>
  );
  await using screen = await render(view("unsaved"), { router: false });
  await vi.waitFor(() => expect(said).toEqual([true]));
  const shown = screen.getByText("Unsaved").element();
  await screen.rerender(view("other"));
  await vi.waitFor(() => expect(said).toEqual([true, false, true]));
  await screen.rerender(view("unsaved"));
  // The same view, not one that was opened anew.
  expect(screen.getByText("Unsaved").element()).toBe(shown);
  await vi.waitFor(() => expect(said).toEqual([true, false, true, false, true]));
});

it.each(["comment", "reply"])("leaves an unsent %s as a draft when its view goes", async (kind) => {
  /** The panel closes the connection with the view. */
  function Closing({ editor }: { readonly editor: ReactElement<{ readonly word: WordClient }> }) {
    const { word } = editor.props;
    useEffect(() => () => word.close(), [word]);
    return editor;
  }
  const { screen, placeCaret, shelf } = await opened({ turn: 1 }, BODY, false, (editor) => (
    <Closing editor={editor as ReactElement<{ readonly word: WordClient }>} />
  ));
  await using _ = screen;
  placeCaret("Plain line");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  const field = screen.getByRole("textbox", { name: "Comment", exact: true });
  await screen.getByRole("button", { name: "Add comment", exact: true }).click();
  if (kind === "reply") {
    await field.fill("First");
    await screen.getByRole("button", { name: "Comment", exact: true }).click();
    await screen.getByRole("button", { name: "Reply", exact: true }).click();
  }
  await field.fill("Check the dose");
  await screen.unmount();
  expect(shelf.kept?.left.drafts.map(({ text }) => text)).toEqual(["Check the dose"]);
});

it.each(["a comment", "a letter"])("counts %s as not saved while it waits", async (what) => {
  const { screen, placeCaret, word, give } = await opened({ later: true });
  await using _ = screen;
  placeCaret("Plain line");
  expect(word.view().isWaiting).toBe(false);
  if (what === "a letter") await userEvent.keyboard("x");
  else {
    await userEvent.keyboard("{Shift>}{Home}{/Shift}");
    await screen.getByRole("button", { name: "Add comment", exact: true }).click();
    await screen.getByRole("textbox", { name: "Comment", exact: true }).fill("Check the dose");
    await screen.getByRole("button", { name: "Comment", exact: true }).click();
  }
  expect(word.view().isWaiting).toBe(true);
  // The turn comes, and until the server has it nothing says that it is saved.
  const said: boolean[] = [];
  word.subscribe(() => void said.push(word.view().isWaiting || word.view().drafts.length > 0));
  give();
  await vi.waitFor(() =>
    expect(word.view().opened!.session.window!.pending.length).toBeGreaterThan(0),
  );
  expect(said).not.toContain(false);
});

it("lets go of an editor that was left with only a draft, which is in storage", async () => {
  const { screen, word, placeCaret, shelf } = await opened({ busy: true });
  await using _ = screen;
  placeCaret("Plain line");
  await userEvent.keyboard("x");
  await vi.waitFor(() => expect(word.view().drafts.length).toBeGreaterThan(0));
  expect(shelf.kept?.left.drafts.length).toBeGreaterThan(0);
  expect(pendingWord(word.view())).toEqual({ pending: true, isOurs: false });
  // The only copy there is, or something on its way, holds it.
  expect(pendingWord({ ...word.view(), isKept: false }).isOurs).toBe(true);
  expect(pendingWord({ ...word.view(), isWaiting: true }).isOurs).toBe(true);
});

it("tells usage reports how each edit was started, once, and nothing that was written", async () => {
  const events: Array<{ name: string; properties: Record<string, unknown> }> = [];
  const consent = () => (name: string, properties: Record<string, unknown>) =>
    void events.push({ name, properties });
  const analytics = new WordAnalytics(EnvironmentId.make("e"), "/SECRET", "SECRET.docx", consent);
  const { screen, placeCaret } = await opened(
    { turn: 1 },
    BODY,
    false,
    (editor) => editor,
    analytics,
  );
  await using _ = screen;
  placeCaret("Plain line");
  await userEvent.keyboard(" SECRET");
  await userEvent.keyboard("{Shift>}{Home}{/Shift}");
  await userEvent.keyboard("{Control>}b{/Control}");
  // The change comes before its command here, and the last key was not typing.
  await screen.getByRole("button", { name: /^Italic/u }).click();
  await page.getByRole("menuitem", { name: "Align", exact: true }).click();
  await page.getByText("Center", { exact: true }).click();
  await vi.waitFor(() => expect(reader.editor!.snapshot().formatting?.alignment).toBe("center"));
  await userEvent.keyboard("{Control>}z{/Control}");
  await vi.waitFor(() =>
    expect(reader.editor!.snapshot().formatting?.alignment).not.toBe("center"),
  );
  analytics.close();
  const summary = events.find(({ name }) => name === "office.session.ended")?.properties;
  expect(summary).toMatchObject({
    actions: ["type", "bold", "italic", "align", "undo"],
    actionVia: ["keyboard", "keyboard", "toolbar", "menu", "keyboard"],
    actionCounts: [1, 1, 1, 1, 1],
    editOk: 5,
    editProblems: 0,
    // The first key waited for the turn, so nothing timed it.
    typedKeys: 6,
  });
  expect(JSON.stringify(events)).not.toContain("SECRET");
});
