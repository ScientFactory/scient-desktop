import { initWasm, openPresentation } from "@betteroffice/pptx";
import { textLayout, paintHebrewLine } from "./textLayout";
import type { preview } from "./preview";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../../test/render";
import { officeRevision } from "../saveOfficeFile";
import { A, P, main, openParts, pack, read, shape, shapeText, R } from "./package";
import PowerPointEditor from "./PowerPointEditor";
import "~/index.css";

import { drafts } from "./recovery";
import { officeReaderPlaceKey } from "../officeReaderPlace";
const part = "ppt/slides/slide1.xml";

const media = new Uint8Array([1, 2, 3]);
function example(text: string, center = false) {
  const encode = (s: string) => new TextEncoder().encode(s);

  return pack(
    new Map([
      [
        main,
        encode(
          `<p:presentation xmlns:p="${P}" xmlns:r="${R}"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="7620000" cy="4286250"/></p:presentation>`,
        ),
      ],
      [
        "ppt/_rels/presentation.xml.rels",
        encode(
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/slide" Target="slides/slide1.xml"/></Relationships>`,
        ),
      ],
      [
        "_rels/.rels",
        encode(
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="ppt/presentation.xml"/></Relationships>`,
        ),
      ],
      [
        "[Content_Types].xml",
        encode(
          `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>`,
        ),
      ],
      [
        part,
        encode(
          `<p:sld xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="400000" y="400000"/><a:ext cx="6000000" cy="800000"/></a:xfrm></p:spPr><p:txBody><a:p><a:pPr rtl="1" ${center ? 'algn="ctr"' : ""}/><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
        ),
      ],
      ["ppt/media/image.png", media],
    ]),
  );
}
it("keeps a narrow editor in one row and recovers a disconnected save after undo and redo", async () => {
  const source = await example("שלום");
  // Vitest instruments module workers with a window-only import hook.
  // Use the real engine in this realm and omit bitmap painting.
  await initWasm();
  const renderDeck: typeof preview = async (parts, signal, save) => {
    const bytes = await pack(parts, save);
    signal.throwIfAborted();
    const deck = openPresentation(new Uint8Array(bytes));
    const snapshot = deck.snapshot();
    const boxes = textLayout(deck.layoutSlide(0));
    deck.dispose();
    const slides = snapshot.slides.map((slide) => ({
      part: slide.sourcePartPath,
      width: snapshot.widthEmu / 9525,
      height: snapshot.heightEmu / 9525,
      hidden: false,
      notes: undefined,
      objects: slide.shapes.map(({ sourceId, name, x, y, width, height }) => ({
        id: sourceId,
        name,
        x,
        y,
        width,
        height,
      })),
    }));
    return {
      parts,
      bytes,
      opened: {
        slides,
        editLayout: async () => boxes,
        paint: async () => {},
        reader: { thumbnail: async () => {} },
      },
      close: () => {},
    };
  };
  const file = {
    citeThread: {
      environmentId: EnvironmentId.make("offline-editor"),
      threadId: ThreadId.make("thread"),
    },
    cwd: "/project",
    path: "Narrow.pptx",
  };
  await using _screen = await render(
    <div style={{ display: "flex", width: 327, height: 600 }}>
      <PowerPointEditor
        file={file}
        source={source}
        renderDeck={renderDeck}
        writable
        onClose={() => {}}
      />
    </div>,
    { router: false },
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const title = button("Edit Title");
  await expect.element(title).toBeEnabled();
  const save = button("Save");
  const bar = save.element().closest(".scient-pdf-toolbar")!;
  expect(bar.scrollWidth).toBeLessThanOrEqual(bar.clientWidth);
  expect(bar.clientHeight).toBeLessThanOrEqual(36);
  expect(save.element().getBoundingClientRect().width).toBe(28);
  await button("More editing actions").click();
  await expect.element(page.getByRole("menuitem", { name: "New slide" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await title.click();
  const input = page.getByRole("textbox", { name: "Title" });
  await expect.element(input).toHaveAttribute("dir", "rtl");
  expect(getComputedStyle(input.element()).textAlign).toBe("left");
  await userEvent.keyboard("{Escape}");
  await expect.element(save).toBeDisabled();
  await title.click();
  await input.fill("Results • שלום");
  await userEvent.keyboard("{Control>}z{/Control}");
  expect(document.activeElement?.hasAttribute("data-office-editor")).toBe(true);
  await expect.element(title).toHaveAttribute("aria-description", "שלום");
  await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  await expect.element(title).toHaveAttribute("aria-description", "Results • שלום");
  await save.click();
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent(
      "Save unconfirmed. Your edits are here. Retry or download a copy from More.",
    );
  const key = officeReaderPlaceKey(file);
  const [pending] = await drafts(key);
  expect(pending?.revision).toBe(await officeRevision(new Uint8Array(source)));
  expect(pending?.pending).toBeDefined();
  const saved = await openParts(pending!.pending!);
  expect(shapeText(shape(read(saved, part), 2))).toBe("Results • שלום");
  expect(saved.get("ppt/media/image.png")).toEqual(media);
  await expect.element(save).toBeEnabled();
  await button("Done").click();
  await button("Discard").click();
  await vi.waitFor(async () => expect(await drafts(key)).toEqual([]));
});

it("paints parentheses with the Hebrew line without changing the stored text or its hit targets", async () => {
  await initWasm();
  const text = "נכללו 42 משתתפים (75%)";
  const bytes = await example(text, true);
  const deck = openPresentation(new Uint8Array(bytes));
  const frame = deck.layoutSlide(0);
  deck.dispose();
  expect(textLayout(frame).get(2)?.align).toBe("center");
  const box = frame.primitives.find((o) => o.kind === "textBox")!;
  const paint = paintHebrewLine(box);
  expect(paint.kind === "textBox" && paint.lines[0]?.runs[0]?.text).toBe(
    "\u2067" + text + "\u2069",
  );
  expect(box.lines[0]?.runs.length).toBeGreaterThan(1);
  expect(box.lines[0]?.runs.map((r) => r.text).join("")).toBe(text);
  expect(
    paintHebrewLine({
      ...box,
      lines: box.lines.map((l) => ({
        ...l,
        runs: l.runs.map((r, i) => ({ ...r, bold: i === 0 })),
      })),
    }),
  ).toMatchObject({
    lines: [{ runs: expect.arrayContaining([expect.objectContaining({ bold: false })]) }],
  });
});
