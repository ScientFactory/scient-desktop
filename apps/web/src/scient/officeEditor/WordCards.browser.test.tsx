import { DocxEditor, useDocxEditor, useEditorState } from "@docx-editor.dev/react";
import { WordClient, type WordPanel } from "@scientfactory/scient-office/session";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { type ComposerCitation, isOfficeCitation } from "@t3tools/contracts/fileCitations";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { type ReactElement, useEffect, useState, useSyncExternalStore } from "react";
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
import { Hands, useWordNavigation } from "./ScientWordSurface";
import { WordMenus } from "./WordMenus";
import { wordPassage } from "./wordQuote";
import { type WordEditor, WordReviewCards } from "./WordReviewCards";

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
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
    files["word/document.xml"] = files["word/document.xml"]!.replace(
      "</w:body>",
      `<w:p><w:r><w:footnoteReference w:id="1"/></w:r><w:r><w:endnoteReference w:id="1"/></w:r></w:p><w:sectPr><w:headerReference xmlns:r="${rel}" w:type="default" r:id="header1"/><w:footerReference xmlns:r="${rel}" w:type="default" r:id="footer1"/></w:sectPr></w:body>`,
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
function Editor({ word }: { readonly word: WordClient }) {
  const navigation = useWordNavigation();
  const { opened, drafts } = useSyncExternalStore(word.subscribe, word.view);
  return opened === null ? null : (
    <DocxEditor
      className="scient-word"
      document={opened.file}
      modules={opened.modules}
      author={opened.author}
      navigation={navigation}
      menu={false}
      renderTitleBarRight={() => (
        <>
          <Hands word={word} onLeave={nothing} />
          <WordMenus onSave={() => word.save()} />
        </>
      )}
    >
      <Reader />
      <WordReviewCards session={opened.session} drafts={drafts} />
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
) {
  const panels: (WordPanel | null)[] = [];
  const word = new WordClient({
    color: "#2563eb",
    shelf: { hold: () => nothing, keep: () => true, left: async () => [] },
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
  const screen = await render(wrap(<Editor word={word} />), { container });
  const words = (text: string) =>
    [...container.querySelectorAll(".docx-pages [data-paragraph-id]")].find((each) =>
      each.textContent.startsWith(text),
    );
  await vi.waitFor(() => expect(words("Dose 50")).toBeDefined());
  /** Puts the cursor behind the last letter there. */
  const goTo = async (text: string) => {
    await userEvent.click(words(text)!, { position: { x: 20, y: 5 } });
    await userEvent.keyboard("{End}");
  };
  /** The other one pauses: whoever waits has the turn. */
  const give = () => word.hear({ _tag: "turn", word: JSON.stringify({ turn: 1 }) });
  const drafts = () => container.querySelectorAll('[data-review="draft"]');
  return { screen, word, goTo, words, give, drafts, panels, refused: () => word.view().refused };
}
/** What the editor says when it refuses something, on the screen and aloud. */
const notices = () => document.querySelectorAll(".docx-refusal-notice");
const spoken = () => document.querySelectorAll(".docx-editor-sr-only[aria-live]");
const REVIEW = { name: "Comments & Changes", exact: true };

it("routes the editor save shortcut to Scient once without downloading a copy", async () => {
  const { screen, goTo, word } = await opened({ turn: 1 });
  await using _ = screen;
  await goTo("Plain line");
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

it.each([
  ["{Enter}", ["ab", "cd"], 0],
  ["{Shift>}{Enter}{/Shift}", ["abcd"], 1],
  ["{Backspace}", ["acd"], 0],
  ["{Delete}", ["abd"], 0],
  ["x", ["abxcd"], 0],
] as const)(
  "applies %s once when the turn arrives before native input",
  async (key, lines, breaks) => {
    const { screen, goTo } = await opened({ turn: 1 }, [run("abcd"), run("Dose 50")]);
    await using _ = screen;
    await goTo("abcd");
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
  const { screen, goTo, word } = await opened({ turn: 1 });
  await using _ = screen;
  await goTo("Plain line");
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

it("keeps zoom and review beside the title and the editing menus on the toolbar", async () => {
  const { screen } = await opened({ turn: 1 });
  await using _ = screen;
  const root = screen.container;
  root.style.width = "320px";
  const bar = root.querySelector(".docx-toolbar")!;
  const zoom = screen.getByRole("button", { name: /Zoom level:/i });
  expect(bar.contains(zoom.element())).toBe(false);
  expect(bar.contains(screen.getByRole("button", REVIEW).element())).toBe(false);
  expect(bar.contains(screen.getByRole("button", { name: "Editing mode" }).element())).toBe(false);
  for (const name of ["Insert", "Align"]) {
    expect(bar.contains(screen.getByRole("menuitem", { name, exact: true }).element())).toBe(true);
  }
  await zoom.click();
  await page.getByRole("menuitemradio", { name: "125%", exact: true }).click();
  await vi.waitFor(() => expect(reader.editor!.getZoom()).toBe(1.25));
  await zoom.click();
  await page.getByRole("menuitemradio", { name: /Fit.*width/i }).click();
  await vi.waitFor(() => expect(reader.editor!.getZoomMode().type).toBe("fit"));
});

it("shares line spacing across Align, More, the promoted picker and the standard toolbar", async () => {
  const { screen, goTo } = await opened({ turn: 1 });
  await using _ = screen;
  screen.container.style.width = "540px";
  await goTo("Plain line");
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

  const spacing = screen.getByRole("button", { name: "Line spacing", exact: true });
  screen.container.style.width = "680px";
  await vi.waitFor(() => expect(spacing.element().closest(".scient-word-quick")).not.toBeNull());
  await spacing.click();
  await options.click();
  await expect.element(value).toHaveValue(1.5);
  await value.fill("1.85");
  await dialog.getByRole("button", { name: "OK", exact: true }).click();
  await expect.element(dialog).not.toBeInTheDocument();
  screen.container.style.width = "1200px";
  await vi.waitFor(() =>
    expect(spacing.element().closest('[data-toolbar-item="list.lineSpacing"]')).not.toBeNull(),
  );
  await spacing.click();
  await options.click();
  await expect.element(value).toHaveValue(1.85);
  await userEvent.keyboard("{Escape}");
});

it.each([
  ["English text (שלום), 42%.", false, "Right"],
  ["הבדיקה (MRI scan) הושלמה.", true, "Left"],
] as const)("aligns a new blank paragraph independently after %s", async (text, rtl, side) => {
  await page.viewport(1250, 900);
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

it("keeps Align and Insert available in a narrow pane and applies them to the current paragraph", async () => {
  const { screen, goTo, word } = await opened({ turn: 1 });
  await using _ = screen;
  const root = screen.container;
  await goTo("Plain line");
  root.style.width = "320px";
  const align = page.getByRole("menuitem", { name: "Align", exact: true });
  const insert = page.getByRole("menuitem", { name: "Insert", exact: true });
  await align.click();
  await page.getByRole("menuitemradio", { name: "Align Right" }).click();
  await vi.waitFor(() => expect(reader.editor!.snapshot().formatting?.alignment).toBe("right"));
  await align.click();
  expect(root.querySelector('[data-slot="alignment.right"]')?.getAttribute("aria-checked")).toBe(
    "true",
  );
  await page.getByRole("menuitemradio", { name: "Right-to-left text" }).click();
  await align.click();
  await vi.waitFor(() =>
    expect(root.querySelector('[data-slot="direction.rtl"]')?.getAttribute("aria-checked")).toBe(
      "true",
    ),
  );
  await userEvent.keyboard("{Escape}");
  const cells = () => root.querySelectorAll(".docx-table-cell").length;
  const before = cells();
  await insert.click();
  const menu = root.querySelector(".docx-menubar__menu")!;
  expect(menu.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    root.getBoundingClientRect().left,
  );
  expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(
    root.getBoundingClientRect().right,
  );
  expect(menu.querySelector('[data-slot="insert.footnote"]')).not.toBeNull();
  await page.getByRole("menuitem", { name: "Table", exact: true }).hover();
  await page.getByRole("gridcell", { name: "2 × 2" }).click();
  await vi.waitFor(() => expect(cells()).toBe(before + 4));
  word.view().opened!.session.undo();
  await vi.waitFor(() => expect(cells()).toBe(before));
});

it("grows the Word picker from the menu edge and inserts the chosen columns and rows in one undo", async () => {
  await page.viewport(1020, 790);
  const { screen, goTo, word } = await opened({ turn: 1 });
  await using _ = screen;
  screen.container.style.width = "760px";
  await goTo("Plain line");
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
  expect(box().width).toBeLessThan(185);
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
  await more.click();
  await more.click();
  expect(root.querySelector(".scient-word-extra")).toBeNull();
});

it("dismisses Navigation before More and ignores Replace in the closed pane", async () => {
  const { screen } = await opened({ turn: 1 });
  await using _ = screen;
  screen.container.style.width = "680px";
  const more = screen.getByRole("button", { name: "More", exact: true });
  const nav = screen.getByRole("button", { name: "Open navigation" });
  await more.click();
  await nav.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(nav).toBeVisible();
  await expect.element(more).toHaveAttribute("aria-expanded", "true");
  await more.click();
  await nav.click();
  await screen.getByRole("tab", { name: "Find" }).click();
  await screen.getByRole("button", { name: "Replace", exact: true }).click();
  await screen.getByRole("button", { name: "Close navigation" }).click();
  await more.click();
  await userEvent.keyboard("{Escape}");
  await expect.element(more).toHaveAttribute("aria-expanded", "false");
});

it("keeps Navigation clear of the page corner and identifies it on hover", async () => {
  const { screen } = await opened({ turn: 1 });
  await using _ = screen;
  const root = screen.container;
  const toggle = screen.getByRole("button", { name: "Open navigation" });
  const pane = root.querySelector(".docx-editor__scroll-container")!;
  for (const width of [320, 680, 1180, 1200]) {
    root.style.width = width + "px";
    await vi.waitFor(() => {
      const rect = toggle.element().getBoundingClientRect();
      const paper = root.querySelector(".docx-pages > .docx-page")!.getBoundingClientRect();
      expect(pane.getBoundingClientRect().width).toBe(width);
      expect(rect.left).toBeGreaterThan(pane.getBoundingClientRect().left);
      expect(rect.top).toBeGreaterThan(pane.getBoundingClientRect().top);
      expect(rect.right).toBeLessThan(paper.left);
      expect(rect.top).toBeLessThan(paper.top);
    });
  }
  await toggle.hover();
  await vi.waitFor(() =>
    expect(document.querySelector('[data-slot="tooltip-popup"]')?.textContent).toContain(
      "Navigation",
    ),
  );
  await toggle.click();
  await expect.element(screen.getByRole("button", { name: "Close navigation" })).toBeVisible();
  expect(document.querySelector('[data-slot="tooltip-popup"]')).toBeNull();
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

it("returns focus to Find after the last replacement and lets Escape reach the page", async () => {
  const { screen, words } = await opened({ turn: 1 });
  await using _ = screen;
  await screen.getByRole("button", { name: "Open navigation" }).click();
  await screen.getByRole("tab", { name: "Find" }).click();
  const search = screen.getByRole("searchbox", { name: "Search document" });
  await search.fill("Plain line");
  await userEvent.keyboard("{Enter}");
  await screen.getByRole("button", { name: "Replace", exact: true }).click();
  await screen.getByPlaceholder("Replace with").fill("Changed");
  await userEvent.click(screen.container.querySelector(".docx-nav__replace-button")!);
  await vi.waitFor(() => expect(words("Changed")).toBeDefined());
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(screen.getByRole("button", { name: "Open navigation" })).toBeVisible();
  expect(screen.container.querySelector(".docx-pages")!.closest("[inert]")).toBeNull();
});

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

it("shows hover labels in the title and both toolbars without covering open menus", async ({
  signal,
}) => {
  const { screen } = await opened({ turn: 1 });
  using _timers = fakeTimers();
  await using _ = screen;
  screen.container.style.width = "640px";
  await screen.getByRole("button", { name: "More", exact: true }).click();
  const popup = () => document.querySelector('[data-slot="tooltip-popup"]');
  for (const name of ["Editing mode", "Zoom in", "Comments & Changes", "Line spacing"]) {
    const button = screen.getByRole("button", { name, exact: true });
    await button.hover();
    await advanceTestClock(signal, 500);
    expect(popup()?.textContent).toBe(name);
    const positioner = popup()!.closest('[data-slot="tooltip-positioner"]')!;
    expect(getComputedStyle(positioner).transitionProperty).toBe("none");
  }
  const align = screen.getByRole("menuitem", { name: "Align", exact: true });
  await align.hover();
  await advanceTestClock(signal, 500);
  expect(popup()?.textContent).toBe("Align");
  await align.click();
  expect(popup()).toBeNull();
  for (const expanded of ["true", "false"]) {
    await expect.element(align).toHaveAttribute("aria-expanded", expanded);
    align.element().dispatchEvent(new PointerEvent("pointermove", { bubbles: true }));
    await advanceTestClock(signal, 500);
    expect(popup()).toBeNull();
    if (expanded === "true") await userEvent.keyboard("{Escape}");
  }
  await screen.getByRole("button", REVIEW).hover();
  await align.hover();
  await advanceTestClock(signal, 500);
  expect(popup()?.textContent).toBe("Align");
});

it("keeps Word formatting tools compact and the overflow inside the pane", async () => {
  const { screen } = await opened({ turn: 1 });
  await using _ = screen;
  const root = screen.container;
  const bar = root.querySelector<HTMLElement>(".docx-toolbar")!;
  const style = bar.querySelector<HTMLElement>(".docx-toolbar__style-trigger")!;
  const label = style.querySelector("span")!;
  expect(style.offsetWidth).toBeLessThanOrEqual(100);
  expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);
  const family = bar.querySelector<HTMLElement>(".docx-toolbar__font-family-trigger")!;
  const size = bar.querySelector<HTMLElement>(".docx-toolbar__font-size")!;
  expect(family.offsetWidth).toBe(92);
  expect(size.offsetWidth).toBeLessThanOrEqual(90);
  const input = bar.querySelector(".docx-toolbar__font-size-input")!;
  const plus = bar.querySelector('[aria-label="Increase font size"]')!;
  expect(
    plus.getBoundingClientRect().left - input.getBoundingClientRect().right,
  ).toBeGreaterThanOrEqual(3);

  root.style.width = "390px";
  await vi.waitFor(() =>
    expect(bar.querySelector(".docx-toolbar__font-family-trigger")).toBeNull(),
  );
  const more = screen.getByRole("button", { name: "More", exact: true }).element();
  await userEvent.click(more);
  const panel = root.querySelector<HTMLElement>(
    '[data-testid="toolbar-overflow-panel"] .docx-toolbar',
  )!;
  expect(panel.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    bar.getBoundingClientRect().left,
  );
  expect(panel.getBoundingClientRect().right).toBeLessThanOrEqual(
    bar.getBoundingClientRect().right,
  );
  const font = panel.querySelector(".docx-toolbar__font-family-trigger")!;
  expect(font.getBoundingClientRect().top).toBeLessThan(panel.getBoundingClientRect().top + 80);
  await userEvent.click(font);
  const list = panel.querySelector(".docx-toolbar__font-family-content")!;
  expect(list.getBoundingClientRect().left).toBeGreaterThanOrEqual(
    panel.getBoundingClientRect().left,
  );
  expect(list.getBoundingClientRect().right).toBeLessThanOrEqual(
    panel.getBoundingClientRect().right,
  );
  await userEvent.keyboard("{Escape}");
  expect(panel.isConnected).toBe(true);
  await userEvent.keyboard("{Escape}");
  expect(more.getAttribute("aria-expanded")).toBe("false");
});

it("asks someone to wait only for what is on no card", async () => {
  const { screen, goTo, drafts } = await opened({ busy: true });
  await using _ = screen;
  await goTo("Plain line");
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

it("shows the mode name and keeps the icon menu inside a narrow Word pane", async () => {
  const { screen } = await opened({ turn: 1 });
  await using _ = screen;
  const root = screen.container;
  root.style.width = "300px";
  const trigger = screen.getByRole("button", { name: "Editing mode" });
  await trigger.click();
  const menu = screen.getByRole("menu", { name: "Editing mode" }).element();
  await vi.waitFor(() => {
    expect(menu.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      root.getBoundingClientRect().left,
    );
    expect(menu.getBoundingClientRect().right).toBeLessThanOrEqual(
      root.getBoundingClientRect().right,
    );
  });
  const suggesting = page.getByRole("menuitemradio", { name: /Suggesting/u });
  expect(suggesting.element().querySelector("svg")).toBeVisible();
  await suggesting.click();
  await expect.element(trigger.getByText("Suggesting")).toBeVisible();
  expect(trigger.element().querySelector("svg")).not.toBeVisible();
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
const CASES = (["Editing", "Suggesting"] as const).flatMap((mode) =>
  (["b", "i", "u", "none"] as const).map((key) => [mode, key] as const),
);
it.each(CASES)(
  "%s, %s: a new look waits behind the letters, and is done once",
  async (mode, key) => {
    const { screen, goTo, words, give, drafts, refused } = await opened({ busy: true });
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
    if (key !== "none") await userEvent.keyboard(`{ControlOrMeta>}${key}{/ControlOrMeta}`);
    // Whatever it did is done once they have a card elsewhere.
    await goTo("Cell");
    await userEvent.keyboard("z");
    await vi.waitFor(() => expect(drafts().length).toBeGreaterThan(1));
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
it.each(READS.flatMap((read) => [true, false].map((isBusy) => [...read, isBusy] as const)))(
  "a letter that is not in yet when %s",
  async (_, read, isRead, isBusy) => {
    const { screen, word, goTo, words, drafts, refused } = await opened(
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
    await goTo("Plain line");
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
it.each(COMPOSES.flatMap((each) => [true, false].map((isBusy) => [...each, isBusy] as const)))(
  "a word from an input method %s",
  async (_, keys, says, isBusy) => {
    const { screen, word, goTo, words } = await opened(isBusy ? { busy: true } : { turn: 1 });
    await using _screen = screen;
    const cards = () => word.view().drafts.map(({ text }) => text);
    await goTo("Plain line");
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
it.each([
  ["before the next key", "30", "Test End 9 days \u2610 or \u2610"],
  ["after the next key", "30", "Test End 9 days \u2610 or \u2610"],
  ["on a box", "\u2610", "Test End 30 days \u2610 or \u2612"],
])("what one clicks while letters wait is what changes, %s", async (when, what, says) => {
  const { screen, goTo, words, give, drafts, refused } = await opened({ later: true });
  await using _screen = screen;
  const LINE = "End 30 days";
  await goTo(LINE);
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
    const { screen, word, goTo, words, give, refused } = await opened(
      isLate ? { busy: true } : { later: true },
    );
    await using _screen = screen;
    const LINE = "End 30 days";
    await goTo(LINE);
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
it("keeps a deletion under review while someone types in the neighboring word", async () => {
  const deletion = '<w:del w:id="2" w:author="Cy"><w:r><w:delText>gone</w:delText></w:r></w:del>';
  const { screen, goTo, words } = await opened({ turn: 1 }, [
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

it("rejects only the selected card when another paragraph reuses its revision number", async () => {
  const { screen, words } = await opened({ turn: 1 }, [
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

it("opens review and decides all even when only headers, footers and notes have changes", async () => {
  const { screen } = await opened({ turn: 1 }, [run("Dose 50")], true);
  await using _ = screen;
  const editor = reader.editor!;
  const count = () => editor.getReviewItems().filter(({ kind }) => kind === "revision").length;
  await vi.waitFor(() => expect(count()).toBe(4));
  await vi.waitFor(() =>
    expect(screen.container.querySelector('[data-review="revision"]')).toBeVisible(),
  );
  editor.exec({ type: "rejectAllRevisions" });
  await vi.waitFor(() => expect(count()).toBe(0));
});

it.each(["accept", "reject"] as const)(
  "applies %s all to body, header, footer and both note types in one undo step",
  async (way) => {
    const { screen, word } = await opened({ turn: 1 }, [run("Dose 5") + proposed("0")], true);
    await using _ = screen;
    const editor = reader.editor!;
    const state = () => {
      const saved = unzipSync(editor.surface!.session.save());
      return ["document", "header1", "footer1", "footnotes", "endnotes"].map((name) => {
        const xml = new DOMParser().parseFromString(
          strFromU8(saved[`word/${name}.xml`]!),
          "application/xml",
        );
        return [
          xml.getElementsByTagNameNS("*", "ins").length,
          Array.from(xml.getElementsByTagNameNS("*", "p")).find((p) => p.textContent)?.textContent,
        ];
      });
    };
    const pending = [
      [1, "Dose 50"],
      [1, "Header edit"],
      [1, "Footer edit"],
      [1, "Note edit"],
      [1, "End edit"],
    ];
    await vi.waitFor(() =>
      expect(screen.container.querySelector('[data-review="revision"]')).toBeVisible(),
    );
    expect(state()).toEqual(pending);
    editor.exec({ type: `${way}AllRevisions` });
    const after =
      way === "accept"
        ? ["Dose 50", "Header edit", "Footer edit", "Note edit", "End edit"]
        : ["Dose 5", "Header ", "Footer ", "Note ", "End "];
    await vi.waitFor(() => expect(state()).toEqual(after.map((text) => [0, text])));
    word.view().opened!.session.undo();
    await vi.waitFor(() => expect(state()).toEqual(pending));
  },
);

it.each(["accept", "reject"])(
  "what undo brings back is not decided before one can see it, with %s all",
  async (way) => {
    const { screen, word, give } = await opened({ busy: true });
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
    const all = { type: `${way}AllRevisions` } as Parameters<typeof editor.exec>[0];
    editor.exec(all);
    await vi.waitFor(() => expect(cards()).toBe(1));
    // It is painted a moment later.
    await vi.waitFor(() => {
      editor.exec(all);
      expect(cards()).toBe(0);
    });
  },
);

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
    for (const width of [670, 740, 810, 880, 820, 760, 690, 600]) {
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
it("keeps long family names and fractional sizes usable without overlapping the next control", async () => {
  const { screen, goTo } = await opened({ turn: 1 });
  await using _ = screen;
  const root = screen.container;
  await goTo("Plain line");
  const family = root.querySelector<HTMLElement>(".docx-toolbar__font-family-trigger")!;
  const size = root.querySelector(".docx-toolbar__font-size")!;
  const positions = () =>
    [family, size, root.querySelector('[data-toolbar-item="text.bold"]')!].map(
      (el) => el.getBoundingClientRect().left - root.getBoundingClientRect().left,
    );
  const before = positions();
  expect(family.offsetWidth).toBe(92);
  await userEvent.click(family);
  await page.getByRole("option", { name: "Times New Roman", exact: true }).click();
  await vi.waitFor(() => expect(family.textContent).toContain("Times New Roman"));
  expect(family.offsetWidth).toBe(92);
  expect(positions()).toEqual(before);
  const input = page.getByRole("combobox", { name: "Font size" });
  await input.fill("12.5");
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(reader.editor!.snapshot().formatting?.fontSizePt).toBe(12.5));
  expect(family.getBoundingClientRect().right).toBeLessThan(
    root.querySelector('[aria-label="Decrease font size"]')!.getBoundingClientRect().left,
  );
});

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
  const scroller = root.querySelector(".docx-editor__scroll-container")!;
  const marker = screen.getByRole("button", { name: "Suggestion", exact: true });
  await vi.waitFor(() => {
    expect(reader.editor!.getZoom()).toBeGreaterThanOrEqual(0.5);
    expect(root.scrollWidth).toBe(root.clientWidth);
    expect(marker.element()).toBeVisible();
  });
  scroller.scrollLeft = scroller.scrollWidth;
  await marker.click();
  for (const left of [scroller.scrollLeft, 0]) {
    scroller.scrollLeft = left;
    await vi.waitFor(() => {
      const card = root.querySelector('[data-card] [data-review="revision"]')!;
      const bounds = scroller.getBoundingClientRect();
      const rect = card.getBoundingClientRect();
      expect(rect.left).toBeGreaterThanOrEqual(bounds.left);
      expect(rect.right).toBeLessThanOrEqual(bounds.right);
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
    const { screen, give, goTo, words } = await opened({ turn: 1 }, [
      properties + run("Start"),
      run("Dose 50"),
    ]);
    await using _ = screen;
    give();
    await goTo("Start");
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
    const { screen, give, goTo, words } = await opened({ turn: 1 }, [
      (rtl ? "<w:pPr><w:bidi/></w:pPr>" : "") + run("Start"),
      run("Dose 50"),
    ]);
    await using _ = screen;
    give();
    await goTo("Start");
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
  const { screen, give, goTo, words } = await opened({ turn: 1 }, [
    "<w:pPr><w:bidi/></w:pPr>" + run("נבדק"),
    run("Dose 50"),
  ]);
  await using _ = screen;
  give();
  await goTo("נבדק");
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
  await click(1);
  await click(2);
  await expect.element(ask()).toBeVisible();
  expect(words("Plain line")!.contains(document.elementFromPoint(x, y))).toBe(true);
  await click(3);
  expect(citeText).not.toHaveBeenCalled();
});

it("follows the first letter in a fresh paragraph and lets Enter start fresh again", async () => {
  const { screen, goTo, give } = await opened({ turn: 1 });
  await using _ = screen;
  give();
  const paragraphs = () =>
    new DOMParser()
      .parseFromString(
        strFromU8(unzipSync(reader.editor!.surface!.session.save())["word/document.xml"]!),
        "application/xml",
      )
      .getElementsByTagNameNS("*", "p");
  await goTo("Plain line");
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

it.each(["Left-to-right text", "Align Left", "Center"])(
  "respects an explicit %s on a fresh paragraph",
  async (choice) => {
    const { screen, goTo, give } = await opened({ turn: 1 });
    await using _ = screen;
    give();
    await goTo("Plain line");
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
    const { screen, goTo, give } = await opened({ turn: 1 }, [
      run("Plain line"),
      "<w:pPr><w:bidi/></w:pPr>" + run("Dose 50"),
    ]);
    await using _ = screen;
    give();
    await goTo("Plain line");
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
        expect(xml).toContain(text);
        expect(reader.editor!.snapshot().formatting?.alignment).toBe("left");
      });
      if (text === "שלום") await userEvent.keyboard("{Enter}");
    }
  },
);

it("undoes and redoes an automatic paragraph direction together with the first letter", async () => {
  const { screen, goTo, give, word } = await opened({ turn: 1 });
  await using _ = screen;
  give();
  await goTo("Plain line");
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
