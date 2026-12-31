import { normalizeInheritedEvent } from "@scientfactory/analytics";
import { useState, type ComponentProps } from "react";
import { observeResize } from "~/lib/observeResize";
import { addObject } from "./slides";
import { OfficeSaveError } from "@t3tools/contracts/scientProject";
import type { saveOfficeFile } from "../saveOfficeFile";
import { PowerPointRevision } from "./revision";
import { initWasm, openPresentation } from "@betteroffice/pptx";
import { textLayout, paintHebrewLine } from "./textLayout";
import type { preview } from "./preview";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { page, userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";
import { render } from "../../../../test/render";
import { officeRevision } from "../officeRevision";
import { A, P, main, openParts, pack, read, shape, shapeText, R } from "./package";
import Editor from "./PowerPointEditor";
import { ShelfHeaderContext } from "~/scient/documentShelf/ScientDocumentShelf";
import "~/index.css";

import { drafts } from "./recovery";
import { officeReaderPlaceKey } from "../officeReaderPlace";
const part = "ppt/slides/slide1.xml";

/** The editor as the file panel shows it, with a header for its Read button. */
function PowerPointEditor(props: ComponentProps<typeof Editor>) {
  const [header, setHeader] = useState<HTMLElement | null>(null);
  return (
    <ShelfHeaderContext value={header}>
      <div ref={setHeader} style={{ position: "fixed", bottom: 0, right: 0 }} />
      <Editor {...props} />
    </ShelfHeaderContext>
  );
}

const media = new Uint8Array([1, 2, 3]);
function example(text: string, center = false, rtl = true) {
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
          `<p:sld xmlns:p="${P}" xmlns:a="${A}"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="400000" y="400000"/><a:ext cx="6000000" cy="800000"/></a:xfrm></p:spPr><p:txBody><a:p><a:pPr rtl="${rtl ? 1 : 0}" ${center ? 'algn="ctr"' : ""}/><a:r><a:rPr><a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill></a:rPr><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
        ),
      ],
      ["ppt/media/image.png", media],
    ]),
  );
}
// Vitest instruments module workers with a window-only import hook.
// Use the real engine in this realm and omit bitmap painting.
const renderDeck: typeof preview = async (parts, signal, save) => {
  await initWasm();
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
it("keeps a narrow editor in one row and recovers a disconnected save after undo and redo", async () => {
  const source = await example("שלום");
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
  const style = getComputedStyle(input.element());
  expect(style.textAlign).toBe("left");
  expect(style.color).toBe("rgb(255, 255, 255)");
  expect(style.backgroundColor).toBe("rgb(0, 0, 0)");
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
  await button("Read").click();
  await button("Discard").click();
  await vi.waitFor(async () => expect(await drafts(key)).toEqual([]));
});

it.each([
  { text: "נכללו 42 משתתפים (75%)", rtl: true, isolate: "\u2067" },
  { text: "Results • תוצאות 2026", rtl: false, isolate: "\u2066" },
])(
  "keeps numbers and punctuation with Hebrew without moving the hit targets (rtl=$rtl)",
  async ({ text, rtl, isolate }) => {
    await initWasm();
    const bytes = await example(text, true, rtl);
    const deck = openPresentation(new Uint8Array(bytes));
    const frame = deck.layoutSlide(0);
    deck.dispose();
    expect(textLayout(frame).get(2)?.align).toBe("center");
    const box = frame.primitives.find((o) => o.kind === "textBox")!;
    const withFallback = {
      ...box,
      lines: box.lines.map((l) => ({
        ...l,
        runs: l.runs.map((r) => ({
          ...r,
          fontFamily: /\p{Script=Hebrew}/u.test(r.text) ? "slide-1" : "slide-0",
        })),
      })),
    };
    const paint = paintHebrewLine(withFallback);
    expect(paint.kind === "textBox" && paint.lines[0]?.runs[0]?.text).toBe(
      isolate + text + "\u2069",
    );
    expect(paint.kind === "textBox" && paint.lines[0]?.runs[0]?.fontFamily).toBe(
      rtl ? "slide-1,slide-0" : "slide-0,slide-1",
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
  },
);

it("isolates slide paint failure from verified edits and allows navigation and retry", async () => {
  const source = await example("First");
  let openedAfterFailure = false;
  const failingSlide: typeof preview = async (...args) => {
    const view = await renderDeck(...args);
    const fresh = openedAfterFailure;
    const slide = view.opened.slides[0]!;
    return {
      ...view,
      opened: {
        ...view.opened,
        slides: [slide, { ...slide }],
        paint: async (index) => {
          if (index === 1 && !fresh) {
            openedAfterFailure = true;
            throw new Error("No bitmap");
          }
        },
      },
    };
  };
  const doc = { ...file, path: "Paint.pptx" };
  await using _screen = await render(
    <div style={{ display: "flex", width: 520, height: 640 }}>
      <PowerPointEditor
        file={doc}
        source={source}
        renderDeck={failingSlide}
        writable
        onClose={() => {}}
      />
    </div>,
    { router: false },
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Edit Title").click();
  await page.getByRole("textbox", { name: "Title" }).fill("Keep this");
  await userEvent.keyboard("{Escape}");
  await button("Next slide").click();
  await expect.element(button("Retry slide")).toBeVisible();
  expect(document.querySelector("[data-office-editor] canvas:not([hidden])")).toBeNull();
  expect(document.querySelector('[aria-label="Edit Title"]')).toBeNull();
  await expect.element(button("Save")).toBeEnabled();
  await button("More editing actions").click();
  await expect.element(page.getByRole("menuitem", { name: "Download edited copy" })).toBeEnabled();
  await userEvent.keyboard("{Escape}");
  await button("Previous slide").click();
  await expect.element(button("Edit Title")).toHaveAttribute("aria-description", "Keep this");
  await button("Next slide").click();
  await button("Retry slide").click();
  await expect.element(button("Edit Title")).toBeEnabled();
  await button("Read").click();
  await button("Discard").click();
  await vi.waitFor(async () => expect(await drafts(officeReaderPlaceKey(doc))).toEqual([]));
});

const button = (name: string) => page.getByRole("button", { name, exact: true });
async function enterTitle(text: string) {
  await button("Edit Title").click();
  await page.getByRole("textbox", { name: "Title" }).fill(text);
  await userEvent.keyboard("{Escape}");
  await expect.element(button("Edit Title")).toHaveAttribute("aria-description", text);
}
const saved = async ({ mutationId, bytes }: Parameters<typeof saveOfficeFile>[0]) => ({
  mutationId,
  revision: await officeRevision(new Uint8Array(bytes)),
});
function editor(
  path: string,
  source: ArrayBuffer,
  saveProject: typeof saveOfficeFile,
  onClose = () => {},
  url: string | null = null,
) {
  // Only the file panel is mounted, with a local project writer and no router.
  return (
    <PowerPointRevision value={{ hold: () => {}, changed: null, url }}>
      <div style={{ display: "flex", width: 700, height: 640 }}>
        <PowerPointEditor
          file={{ ...file, path }}
          source={source}
          renderDeck={renderDeck}
          writable
          onClose={onClose}
          saveProject={saveProject}
        />
      </div>
    </PowerPointRevision>
  );
}
const offline = async () => {
  throw new Error("Disconnected");
};
const saveUnconfirmed = async () => {
  await button("Save").click();
  await vi.waitFor(() =>
    expect(page.getByRole("status").query()?.textContent).toContain("Save unconfirmed"),
  );
  await expect.element(button("Read")).toBeEnabled();
};
it.each(["before publication", "after publication", "during the second save", "external change"])(
  "keeps the guarded base and exact retry after losing a reply and a failure %s",
  async (mode) => {
    const path = mode + ".pptx",
      source = await example("base");
    let disk = source;
    const calls: Parameters<typeof saveOfficeFile>[0][] = [];
    const write: typeof saveOfficeFile = async (input) => {
      calls.push(input);
      const late = mode === "during the second save";
      if (calls.length === 1) {
        if (!late && mode !== "external change") disk = new Uint8Array(input.bytes).buffer;
        return offline();
      }
      if (calls.length === 2) {
        if (late || mode === "external change") {
          disk = late ? new Uint8Array(calls[0]!.bytes).buffer : await example("external");
          throw new OfficeSaveError({
            failure: "revision_conflict",
            message: "Changed",
            mutationId: input.mutationId,
            currentRevision: await officeRevision(new Uint8Array(disk)),
          });
        }
        if (mode === "after publication") disk = new Uint8Array(input.bytes).buffer;
        return offline();
      }
      disk = new Uint8Array(input.bytes).buffer;
      return saved(input);
    };
    await using screen = await render(editor(path, source, write), { router: false });
    await enterTitle("A");
    await saveUnconfirmed();
    const url = URL.createObjectURL(new Blob([disk]));
    try {
      await screen.rerender(editor(path, source, write, undefined, url));
      await enterTitle("AB");
      await button("Save").click();
      await vi.waitFor(() => expect(calls).toHaveLength(2));
      await expect.element(button("Read")).toBeEnabled();
      if (mode === "external change") {
        await expect.element(button("Save")).toBeDisabled();
        await vi.waitFor(() =>
          expect(page.getByRole("status").query()?.textContent).toContain("project file changed"),
        );
        expect((await drafts(officeReaderPlaceKey({ ...file, path })))[0]?.pending).toBeDefined();
        return;
      }
      await expect.element(button("Save")).toBeEnabled();
      await button("Save").click();
      await vi.waitFor(() => expect(calls).toHaveLength(3));
      await expect.element(button("Read")).toBeEnabled();
      await expect.element(button("Save")).toBeDisabled();
      const [first, second, last] = calls;
      expect(last!.expectedRevision).toBe((await saved(first!)).revision);
      if (mode === "during the second save") expect(last!.mutationId).not.toBe(second!.mutationId);
      else expect(last).toEqual(second);
      expect(shapeText(shape(read(await openParts(disk), part), 2))).toBe("AB");
      await userEvent.keyboard("{Control>}z{/Control}");
      await expect.element(button("Edit Title")).toHaveAttribute("aria-description", "A");
    } finally {
      URL.revokeObjectURL(url);
    }
  },
);

function abortNextPut(matches: (value: unknown) => boolean) {
  const put = IDBObjectStore.prototype.put;
  let aborted = false;
  return vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    const request = put.call(this, value, key);
    if (!aborted && matches(value)) {
      aborted = true;
      request.addEventListener("success", () => this.transaction.abort());
    }
    return request;
  });
}
it("recovers the next edit when storage refuses the upload and the save fails", async () => {
  const path = "Quota.pptx",
    source = await example("base");
  {
    await using _screen = await render(editor(path, source, offline), { router: false });
    await enterTitle("one");
    using _failure = abortNextPut((value) => value instanceof ArrayBuffer);
    await saveUnconfirmed();
    await vi.waitFor(() =>
      expect(page.getByRole("status").query()?.textContent).toContain("Local recovery unavailable"),
    );
    await enterTitle("one two");
    await expect.element(page.getByRole("status")).not.toBeInTheDocument();
  }
  await using _again = await render(editor(path, source, saved), { router: false });
  await expect.element(button("Edit Title")).toHaveAttribute("aria-description", "one two");
  const [restored] = await drafts(officeReaderPlaceKey({ ...file, path }));
  expect(restored?.pending).toBeInstanceOf(ArrayBuffer);
  expect(restored?.pendingId).not.toBe(restored?.id);
});

it("removes the last durable draft after an aborted intermediate edit and a confirmed save", async () => {
  const path = "Orphan.pptx",
    key = officeReaderPlaceKey({ ...file, path });
  await using _screen = await render(editor(path, await example("base"), saved), { router: false });
  await enterTitle("one");
  await vi.waitFor(async () => expect(await drafts(key)).toHaveLength(1));
  using _failure = abortNextPut(() => true);
  await enterTitle("one two");
  await vi.waitFor(() =>
    expect(page.getByRole("status").query()?.textContent).toContain("Local recovery unavailable"),
  );
  await enterTitle("three");
  await button("Save").click();
  await expect.element(button("Read")).toBeEnabled();
  await vi.waitFor(async () => expect(await drafts(key)).toEqual([]));
});

it.each([false, true])(
  "allows closing without claiming to remove a draft when storage fails (stored %s)",
  async (stored) => {
    const path = "Discard-" + stored + ".pptx",
      key = officeReaderPlaceKey({ ...file, path });
    const close = vi.fn();
    await using _screen = await render(editor(path, await example("base"), saved, close), {
      router: false,
    });
    await expect.element(button("Edit Title")).toBeEnabled();
    if (stored) {
      await enterTitle("first");
      await vi.waitFor(async () => expect(await drafts(key)).toHaveLength(1));
    }
    {
      using _failure = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(() => {
        throw new DOMException("No storage", "UnknownError");
      });
      await enterTitle("second");
      await vi.waitFor(() =>
        expect(page.getByRole("status").query()?.textContent).toContain(
          "Local recovery unavailable",
        ),
      );
      await button("Read").click();
      await button("Discard").click();
      if (stored) {
        await vi.waitFor(() =>
          expect(page.getByRole("alert").query()?.textContent).toContain("may reappear"),
        );
        expect(close).not.toHaveBeenCalled();
        await button("Close anyway").click();
      }
      await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
    }
    expect(await drafts(key)).toHaveLength(stored ? 1 : 0);
  },
);

it("keeps intact drafts usable and flags incomplete recovery records without deleting them", async () => {
  const path = "Partial.pptx",
    key = officeReaderPlaceKey({ ...file, path });
  const source = await example("base");
  const revision = await officeRevision(new Uint8Array(source));
  const intact = {
    id: "intact",
    parts: await openParts(await example("kept")),
    revision,
    index: 0,
  };
  await drafts(key, { next: intact });
  // Reproduce a previously interrupted parts write with an intact metadata record.
  const damaged = key + "/damaged";
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open("scient-powerpoint-drafts");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction("drafts", "readwrite");
      tx.objectStore("drafts").put(
        { id: "damaged", revision, index: 0, slot: "missing", names: [part], hasPending: true },
        damaged,
      );
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
    await using _screen = await render(editor(path, source, saved), { router: false });
    await expect.element(button("Edit Title")).toHaveAttribute("aria-description", "kept");
    expect(page.getByRole("status").element().textContent).toContain("could not be fully restored");
    await button("Save").click();
    await vi.waitFor(async () => expect(await drafts(key)).toEqual([]));
    const retained = await new Promise((resolve, reject) => {
      const req = db.transaction("drafts").objectStore("drafts").get(damaged);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(retained).toMatchObject({ id: "damaged" });
  } finally {
    db.close();
  }
});

it("undoes a picture drag with the keyboard after the slide repaints", async () => {
  const parts = new Map(await openParts(await example("base")));
  parts.set(
    "ppt/slides/_rels/slide1.xml.rels",
    new TextEncoder().encode(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>',
    ),
  );
  const picture = { ext: "png" as const, bytes: media, aspect: 1 };
  const result = addObject(
    parts,
    part,
    { x: 1000000, y: 2000000, width: 1500000, height: 1000000 },
    picture,
  );
  const source = await pack(result.parts);
  await using _screen = await render(editor("Move.pptx", source, saved), { router: false });
  const photo = page.getByRole("button", { name: /^Select Picture/ });
  await expect.element(photo).toBeEnabled();
  const left = () => (photo.element() as HTMLElement).style.left;
  const initial = left();
  await photo.click();
  await userEvent.dragAndDrop(button("Move object"), button("Edit Title"));
  await vi.waitFor(() => expect(left()).not.toBe(initial));
  await userEvent.keyboard("{Control>}z{/Control}");
  await vi.waitFor(() => expect(left()).toBe(initial));
});

it.each(["restored original", "outside edit", "marker write aborted", "unconfirmed"])(
  "protects the project across recovery and further typing after a lost reply (%s)",
  async (scenario) => {
    const source = await example("base"),
      path = scenario + ".pptx";
    const key = officeReaderPlaceKey({ ...file, path });
    let disk = source;
    const calls: Parameters<typeof saveOfficeFile>[0][] = [];
    const write: typeof saveOfficeFile = async (input) => {
      calls.push(input);
      if (calls.length === 1) {
        disk = new Uint8Array(input.bytes).buffer;
        return offline();
      }
      const currentRevision = await officeRevision(new Uint8Array(disk));
      if (input.expectedRevision !== currentRevision || input.mutationId === calls[0]!.mutationId)
        throw new OfficeSaveError({
          failure: "revision_conflict",
          message: "Changed",
          mutationId: input.mutationId,
          currentRevision,
        });
      disk = new Uint8Array(input.bytes).buffer;
      return saved(input);
    };
    const blocked = scenario !== "unconfirmed";
    {
      await using _first = await render(editor(path, source, write), { router: false });
      await enterTitle("first");
      await saveUnconfirmed();
      disk = scenario === "outside edit" ? await example("outside") : source;
      if (blocked) {
        using _failure =
          scenario === "marker write aborted"
            ? abortNextPut(
                (value) =>
                  typeof value === "object" &&
                  value !== null &&
                  "conflicted" in value &&
                  value.conflicted === true,
              )
            : undefined;
        await button("Save").click();
        await vi.waitFor(() =>
          expect(page.getByRole("status").query()?.textContent).toContain("project file changed"),
        );
        await expect.element(button("Read")).toBeEnabled();
        await expect.element(button("Save")).toBeDisabled();
        if (scenario === "marker write aborted")
          expect(page.getByRole("status").element().textContent).toContain(
            "Local recovery unavailable",
          );
      }
    }
    const restored = disk;
    const url = URL.createObjectURL(new Blob([disk]));
    try {
      {
        await using _second = await render(editor(path, disk, write, undefined, url), {
          router: false,
        });
        await expect.element(button("Edit Title")).toHaveAttribute("aria-description", "first");
        const disabledOnReopen = button("Save").element().hasAttribute("disabled");
        await enterTitle("second");
        await userEvent.keyboard("{Control>}s{/Control}");
        await expect.element(button("Read")).toBeEnabled();
        if (!blocked) {
          await vi.waitFor(() => expect(calls).toHaveLength(2));
          expect(shapeText(shape(read(await openParts(disk), part), 2))).toBe("second");
          await vi.waitFor(async () => expect(await drafts(key)).toEqual([]));
          return;
        }
        expect(disk).toBe(restored);
        expect(calls).toHaveLength(2);
        expect(disabledOnReopen).toBe(true);
        await expect.element(button("Save")).toBeDisabled();
        await vi.waitFor(async () => expect((await drafts(key))[0]?.conflicted).toBe(true));
      }
      // Even a later restoration of the original base cannot resolve this draft.
      const close = vi.fn();
      await using _third = await render(editor(path, source, write, close, url), { router: false });
      await expect.element(button("Edit Title")).toHaveAttribute("aria-description", "second");
      await expect.element(button("Save")).toBeDisabled();
      await expect.element(button("Download edited copy")).toBeEnabled();
      await button("Read").click();
      await button("Discard").click();
      await vi.waitFor(() => expect(close).toHaveBeenCalledTimes(1));
      expect(await drafts(key)).toEqual([]);
      expect(calls).toHaveLength(2);
    } finally {
      URL.revokeObjectURL(url);
    }
  },
);

it("remembers an outside change discovered on recovery even without new typing", async () => {
  const source = await example("before"),
    path = "closed.pptx",
    key = officeReaderPlaceKey({ ...file, path });
  await drafts(key, {
    next: {
      id: "local",
      parts: await openParts(await example("local")),
      index: 0,
      revision: await officeRevision(new Uint8Array(source)),
    },
  });
  {
    await using _first = await render(editor(path, await example("outside"), saved), {
      router: false,
    });
    await expect.element(button("Edit Title")).toHaveAttribute("aria-description", "local");
    await expect.element(button("Save")).toBeDisabled();
  }
  await using _second = await render(editor(path, source, saved), { router: false });
  await expect.element(button("Edit Title")).toHaveAttribute("aria-description", "local");
  await expect.element(button("Save")).toBeDisabled();
});

it("keeps the visible slide content or active text in place as the panel resizes", async () => {
  const parts = await openParts(await example("Heading"));
  const box = addObject(parts, part, { x: 400000, y: 2500000, width: 6000000, height: 600000 });
  const source = await pack(box.parts);
  await using _screen = await render(editor("Resize.pptx", source, saved), { router: false });
  const edit = button("Edit Text box " + box.id);
  await expect.element(edit).toBeEnabled();
  const slide = edit.element().parentElement!;
  const viewport = slide.parentElement!;
  const panel = slide.closest("[data-office-editor]")!.parentElement!;
  panel.style.height = "210px";
  const top = () => viewport.getBoundingClientRect().top;
  const readingPosition = () => {
    const rect = slide.getBoundingClientRect();
    return (top() - rect.top) / rect.height;
  };

  using observers = new DisposableStack();
  let measured = 0;
  observers.defer(
    observeResize(slide, () => {
      measured = slide.clientWidth;
    }),
  );
  async function resize(width: number) {
    panel.style.width = width + "px";
    await vi.waitFor(() => expect(measured).toBe(slide.clientWidth));
  }

  viewport.scrollTop = 70;
  const position = readingPosition();
  await resize(900);
  expect(readingPosition()).toBeCloseTo(position, 2);
  await resize(700);
  expect(viewport.scrollTop).toBeCloseTo(70, 0);

  await edit.click();
  const text = page.getByRole("textbox");
  await expect.element(text).toHaveFocus();
  const editPosition = () => text.element().getBoundingClientRect().top - top();
  const at = editPosition();
  await resize(900);
  expect(Math.abs(editPosition() - at)).toBeLessThan(5);
  await expect.element(text).toHaveFocus();

  // A focused text box that the user scrolled away from must not pull them back.
  viewport.scrollTop = 32;
  const away = readingPosition();
  await resize(700);
  expect(readingPosition()).toBeCloseTo(away, 2);
  viewport.scrollTop = 0;
  await resize(900);
  expect(slide.clientWidth).toBe(800);
  expect(viewport.scrollTop).toBe(0);

  // The browser clamps scrollTop before notifying resize observers.
  const scrolled = new Promise((resolve) =>
    viewport.addEventListener("scroll", resolve, { once: true }),
  );
  viewport.scrollTop = viewport.scrollHeight;
  await scrolled;
  await resize(700);
  expect(viewport.scrollTop).toBe(viewport.scrollHeight - viewport.clientHeight);

  await userEvent.keyboard("{Escape}");
  await expect.element(edit).toHaveAttribute("aria-pressed", "true");
  const edge = () =>
    viewport.getBoundingClientRect().bottom - edit.element().getBoundingClientRect().top;
  viewport.scrollTop += 12 - edge();
  await resize(900);
  expect(edge()).toBeGreaterThan(0);
});

it("leaves an open editor for the reader when editing is turned off, and keeps its draft", async () => {
  const doc = { ...file, path: "Retired.pptx" };
  const source = await example("before");
  const onClose = vi.fn();
  const view = (retire: boolean) => (
    <div style={{ display: "flex", width: 520, height: 640 }}>
      <PowerPointEditor
        file={doc}
        source={source}
        renderDeck={renderDeck}
        writable
        retire={retire}
        onClose={onClose}
      />
    </div>
  );
  await using screen = await render(view(false), { router: false });
  await button("Edit Title").click();
  await page.getByRole("textbox", { name: "Title" }).fill("not saved");
  await screen.rerender(view(true));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith(undefined));
  const [draft] = await drafts(officeReaderPlaceKey(doc));
  expect(shapeText(shape(read(draft!.parts, part), 2))).toBe("not saved");
});

it("keeps an open editor when editing is turned off but its draft cannot be stored", async () => {
  const doc = { ...file, path: "Unstored.pptx" };
  const source = await example("before");
  const onClose = vi.fn();
  const view = (retire: boolean) => (
    <div style={{ display: "flex", width: 520, height: 640 }}>
      <PowerPointEditor
        file={doc}
        source={source}
        renderDeck={renderDeck}
        writable
        retire={retire}
        onClose={onClose}
      />
    </div>
  );
  await using screen = await render(view(false), { router: false });
  await expect.element(button("Edit Title")).toBeEnabled();
  const transaction = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(() => {
    throw new DOMException("Full", "QuotaExceededError");
  });
  try {
    await button("Edit Title").click();
    await page.getByRole("textbox", { name: "Title" }).fill("only here");
    await screen.rerender(view(true));
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(
        "Local recovery unavailable. Save to the project or download a copy before closing.",
      );
    expect(onClose).not.toHaveBeenCalled();
    await expect.element(page.getByRole("textbox", { name: "Title" })).toHaveValue("only here");
  } finally {
    transaction.mockRestore();
  }
});

it("leaves only with what was typed while its draft was being stored", async () => {
  const doc = { ...file, path: "Late.pptx" };
  const source = await example("before");
  const onClose = vi.fn();
  const view = (retire: boolean) => (
    <div style={{ display: "flex", width: 520, height: 640 }}>
      <PowerPointEditor
        file={doc}
        source={source}
        renderDeck={renderDeck}
        writable
        retire={retire}
        onClose={onClose}
      />
    </div>
  );
  await using screen = await render(view(false), { router: false });
  const title = page.getByRole("textbox", { name: "Title" });
  await button("Edit Title").click();
  await title.fill("first");
  await vi.waitFor(async () => expect(await drafts(officeReaderPlaceKey(doc))).toHaveLength(1));
  // The store of the draft waits, and everything after it fails.
  const real = IDBDatabase.prototype.transaction;
  const waiting = Promise.withResolvers<void>();
  let stores = 0;
  const transaction = vi.spyOn(IDBDatabase.prototype, "transaction").mockImplementation(function (
    this: IDBDatabase,
    ...args: Parameters<typeof real>
  ) {
    if (args[1] !== "readwrite") return real.apply(this, args);
    if (++stores > 1) throw new DOMException("Full", "QuotaExceededError");
    const tx = real.apply(this, args);
    let done: ((event: Event) => unknown) | null = null;
    Object.defineProperty(tx, "oncomplete", {
      set(next: typeof done) {
        done = next;
      },
    });
    tx.addEventListener("complete", (event) => void waiting.promise.then(() => done?.(event)));
    return tx;
  });
  try {
    await screen.rerender(view(true));
    await vi.waitFor(() => expect(stores).toBe(1));
    await title.fill("second");
    waiting.resolve();
    await expect
      .element(page.getByRole("status"))
      .toHaveTextContent(
        "Local recovery unavailable. Save to the project or download a copy before closing.",
      );
    expect(onClose).not.toHaveBeenCalled();
    await expect.element(title).toHaveValue("second");
  } finally {
    waiting.resolve();
    transaction.mockRestore();
  }
});

it("closes the choice of drafts when editing is turned off, and keeps them", async () => {
  const doc = { ...file, path: "Choice.pptx" };
  const key = officeReaderPlaceKey(doc);
  const source = await example("before");
  const revision = await officeRevision(new Uint8Array(source));
  const parts = await openParts(source);
  for (const id of ["one", "two"]) await drafts(key, { next: { id, revision, parts, index: 0 } });
  const onClose = vi.fn();
  const view = (retire: boolean) => (
    <PowerPointEditor file={doc} source={source} writable retire={retire} onClose={onClose} />
  );
  await using screen = await render(view(false), { router: false });
  await expect.element(button("Back to slides")).toBeVisible();
  await screen.rerender(view(true));
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledExactlyOnceWith());
  expect(await drafts(key)).toHaveLength(2);
});

it("reports what was done, refused and not saved, and nothing the deck says or is called", async () => {
  const events: Array<{ name: string; properties: Record<string, unknown> }> = [];
  const consent = () => (name: string, properties: Record<string, unknown>) =>
    void events.push({ name, properties });
  const secret = "SECRET-NAME";
  const doc = { ...file, cwd: `/${secret}`, path: `${secret}.pptx` };
  await using screen = await render(
    <div style={{ display: "flex", width: 520, height: 640 }}>
      <PowerPointEditor
        file={doc}
        source={await example(secret)}
        renderDeck={renderDeck}
        analyticsConsent={consent}
        writable
        onClose={() => {}}
      />
    </div>,
    { router: false },
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Edit Title").click();
  await userEvent.keyboard(`{End} ${secret}`);
  await userEvent.keyboard("{Escape}");
  await button("Undo").click();
  await userEvent.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  await expect.element(button("Edit Title")).toBeEnabled();
  await button("More editing actions").click();
  await page.getByRole("menuitem", { name: "Duplicate slide" }).click();
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent(
      "This slide has links, sections or objects that cannot safely be changed here.",
    );
  await button("Save").click();
  await expect
    .element(page.getByRole("status"))
    .toHaveTextContent(
      "Save unconfirmed. Your edits are here. Retry or download a copy from More.",
    );
  await button("Read").click();
  await button("Discard").click();
  await vi.waitFor(() => expect(events.map(({ name }) => name)).toContain("office.gave_up"));
  await screen.unmount();
  const received = events.map((event) => {
    const { name, properties } = normalizeInheritedEvent(event.name, event.properties, {
      appVersion: "0.6.50",
      buildChannel: "stable",
    })!;
    return { name, ...properties };
  });
  expect(JSON.stringify([events, received])).not.toContain(secret);
  expect(received.filter(({ name }) => name === "office.session.started")).toHaveLength(1);
  const [summary, ...more] = received.filter(({ name }) => name === "office.session.ended");
  expect(more).toEqual([]);
  expect(summary).toMatchObject({
    endedBy: "reader",
    actions: ["type", "undo", "redo", "save"],
    actionVia: ["keyboard", "toolbar", "keyboard", "toolbar"],
    actionCounts: [1, 1, 1, 1],
    editOk: 3,
    editProblems: 1,
    editRecovered: 0,
    saveOk: 0,
    saveProblems: 1,
    typedKeys: secret.length + 1,
  });
  const problems = received.filter(({ name }) => name === "office.problem");
  expect(problems).toMatchObject([
    { step: "edit", result: "refused", action: "slide-duplicate", failureOwner: "scient" },
    { step: "save", result: "failed", reason: "unconfirmed", failureOwner: "unknown" },
  ]);
  expect(received.at(-2)).toMatchObject({ name: "office.gave_up", how: "reader", step: "save" });
});

it("reports a first slide that cannot be drawn as an opening that failed, and then the one that worked", async () => {
  let isBroken = true;
  const failingOnce: typeof preview = async (...args) => {
    const view = await renderDeck(...args);
    const paint = () => {
      const was = isBroken;
      isBroken = false;
      return was ? Promise.reject(new Error("No bitmap")) : Promise.resolve();
    };
    return { ...view, opened: { ...view.opened, paint } };
  };
  const events: Array<[string, unknown]> = [];
  const send = (name: string, { outcome, step }: Record<string, unknown>) =>
    void events.push([name, outcome ?? step]);
  await using screen = await render(
    <PowerPointEditor
      file={{ ...file, path: "First.pptx" }}
      source={await example("First")}
      renderDeck={failingOnce}
      analyticsConsent={() => send}
      writable
      onClose={() => {}}
    />,
    { router: false },
  );
  await button("Retry slide").click();
  await expect.element(button("Edit Title")).toBeEnabled();
  await screen.unmount();
  await vi.waitFor(() =>
    expect(events.toSorted(([a], [b]) => a.localeCompare(b))).toEqual([
      ["office.opened", "failed"],
      ["office.opened", "ready"],
      ["office.session.ended", undefined],
      ["office.session.started", undefined],
    ]),
  );
});
