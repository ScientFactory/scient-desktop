// oxlint-disable effecttsgo/node-builtin-import -- The list works on real files.
import * as NodeEvents from "node:events";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { BrowserDownload } from "@t3tools/contracts/scient/browserDownloads";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { DownloadList, ownerKeyProfile, type DownloadListOptions } from "./downloadList.ts";
import { opensFromDownloads, previewsFromDownloads } from "./downloadOpenPolicy.ts";

const main = { key: "env", persistent: true };
const work = { key: '["env","work"]', persistent: true };
const incognito = { key: '["env","incognito"]', persistent: false };

let root: string;
let history: string | null;
let clock: number;
const opened = vi.fn(async (_path: string) => "");
const shown = vi.fn((_path: string) => undefined);
const problems = vi.fn();
const copyPath = vi.fn(async () => {});
const openWith = vi.fn(async () => {});
const offered = { apps: [{ name: "Reader", id: "reader", isDefault: true }], chooser: false };

const saveToDownloads = async (stagedPath: string, name: string) => {
  const target = NodePath.join(root, "Downloads", name);
  await NodeFSP.copyFile(stagedPath, target, NodeFS.constants.COPYFILE_EXCL);
  return target;
};

const makeList = (options: Partial<DownloadListOptions> = {}) =>
  new DownloadList({
    stagingDirectory: NodePath.join(root, "staging"),
    readHistory: () => history,
    writeHistory: async (contents) => {
      history = contents;
    },
    save: saveToDownloads,
    openPath: opened,
    copyPath,
    openWith,
    listApps: async () => offered,
    showInFolder: shown,
    openDownloadsFolder: async () => "",
    onProblem: problems,
    now: () => ++clock,
    ...options,
  });

/** Electron's side of one download. */
class FakeItem extends NodeEvents.EventEmitter {
  received = 0;
  total = 100;
  paused = false;
  resumable = false;
  savePath = "";
  readonly name: string;
  constructor(name: string) {
    super();
    this.name = name;
  }
  getFilename = () => this.name;
  getReceivedBytes = () => this.received;
  getCurrentBytesPerSecond = () => 42;
  getTotalBytes = () => this.total;
  getSavePath = () => this.savePath;
  isPaused = () => this.paused;
  canResume = () => this.resumable || this.paused;
  pause = () => void (this.paused = true);
  resume = () => void (this.paused = false);
  cancel = () => this.end("cancelled");
  update(received: number, state: "progressing" | "interrupted" = "progressing") {
    this.received = received;
    this.emit("updated", {}, state);
  }
  end(state: "completed" | "cancelled" | "interrupted") {
    this.emit("done", {}, state);
  }
}

const asItem = (item: FakeItem) => item as unknown as Electron.DownloadItem;

/** Starts a download the way the browser host places one; `finish` is its file arriving whole. */
const download = (list: DownloadList, name: string, owner = main) => {
  const item = new FakeItem(name);
  let staged = "";
  let save: ((path: string, fileName: string) => Promise<void>) | undefined;
  list.start(owner, asItem(item), (path, onSave) => {
    staged = path;
    save = onSave;
    NodeFS.writeFileSync(path, "partial");
    return true;
  });
  return {
    item,
    staged,
    finish: async () => {
      item.received = item.total;
      item.end("completed");
      await save!(staged, name);
    },
  };
};

const rows = async (list: DownloadList, owner = main) =>
  (await list.request(owner, { action: "list" })).downloads;
const summary = (downloads: ReadonlyArray<BrowserDownload>) =>
  downloads.map(({ name, state }) => `${name} ${state}`);

beforeEach(() => {
  root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-downloads-"));
  NodeFS.mkdirSync(NodePath.join(root, "Downloads"));
  history = null;
  clock = 0;
  vi.clearAllMocks();
});
afterEach(() => NodeFS.rmSync(root, { recursive: true, force: true }));

describe("a download", () => {
  it("is saved only once its copy is in Downloads", async () => {
    const copied = Promise.withResolvers<void>();
    const list = makeList({
      save: async (path, name) => {
        await copied.promise;
        return saveToDownloads(path, name);
      },
    });
    const { item, staged, finish } = download(list, "notes.pdf");
    item.update(40);
    expect((await rows(list))[0]).toMatchObject({
      state: "downloading",
      receivedBytes: 40,
      bytesPerSecond: 42,
      totalBytes: 100,
      canResume: false,
      file: null,
    });

    const finished = finish();
    expect(summary(await rows(list))).toEqual(["notes.pdf saving"]);
    copied.resolve();
    await finished;
    expect((await rows(list))[0]).toMatchObject({ state: "saved", file: "present", seen: false });
    expect(NodeFS.existsSync(staged)).toBe(false);
  });

  it("shows the name it was saved under", async () => {
    const list = makeList({
      save: (path) => saveToDownloads(path, "notes (1).pdf"),
    });
    await download(list, "notes.pdf").finish();
    expect(summary(await rows(list))).toEqual(["notes (1).pdf saved"]);
  });

  it("pauses, resumes and cancels, and deletes a cancelled partial file", async () => {
    const list = makeList();
    const { item, staged } = download(list, "notes.pdf");
    const [{ id }] = (await rows(list)) as [BrowserDownload];
    const act = async (action: "pause" | "resume" | "cancel") =>
      (await list.request(main, { action, id })).downloads[0];

    expect(await act("pause")).toMatchObject({
      state: "paused",
      canResume: true,
      bytesPerSecond: 0,
    });
    expect(await act("resume")).toMatchObject({ state: "downloading", canResume: false });
    item.resumable = true;
    item.update(10, "interrupted");
    expect((await rows(list))[0]).toMatchObject({ state: "interrupted", canResume: true });
    expect(await act("cancel")).toMatchObject({ state: "cancelled" });
    await vi.waitFor(() => expect(NodeFS.existsSync(staged)).toBe(false));
    expect((await list.request(main, { action: "cancel", id })).done).toBe(false);
  });

  it("stays saved when Cancel comes too late", async () => {
    const list = makeList();
    const { item, finish } = download(list, "notes.pdf");
    item.cancel = () => undefined;
    const [{ id }] = (await rows(list)) as [BrowserDownload];
    await list.request(main, { action: "cancel", id });
    await finish();
    expect(summary(await rows(list))).toEqual(["notes.pdf saved"]);
  });

  it("says the site failed, or that Scient could not save", async () => {
    const list = makeList({
      save: () => Promise.reject(new Error("copy", { cause: { code: "ENOSPC" } })),
    });
    download(list, "lost.zip").item.end("interrupted");
    // Electron also cancels what is arriving when Scient quits.
    download(list, "cut-off.zip").item.end("cancelled");
    const full = download(list, "big.zip");
    await full.finish();
    expect(await rows(list)).toMatchObject([
      { name: "big.zip", state: "unsaved", problem: "space" },
      { name: "cut-off.zip", state: "stopped" },
      { name: "lost.zip", state: "failed" },
    ]);
    expect(problems).toHaveBeenCalledWith("save", "ENOSPC");
    expect(NodeFS.existsSync(full.staged)).toBe(false);
  });

  it("is listed at the place the person chose when Electron asked them", async () => {
    const list = makeList();
    const dismissed = new FakeItem("dismissed.pdf");
    list.start(main, asItem(dismissed), () => false);
    dismissed.update(10);
    dismissed.end("cancelled");
    expect(await rows(list)).toEqual([]);

    const chosen = new FakeItem("report.pdf");
    list.start(main, asItem(chosen), () => false);
    chosen.savePath = NodePath.join(root, "my report.pdf");
    NodeFS.writeFileSync(chosen.savePath, "report");
    chosen.update(10);
    expect(summary(await rows(list))).toEqual(["report.pdf downloading"]);
    chosen.end("completed");
    await vi.waitFor(async () =>
      expect(summary(await rows(list))).toEqual(["my report.pdf saved"]),
    );
  });
});

describe("a saved file", () => {
  const savedRow = async (list: DownloadList, name: string) => {
    await download(list, name).finish();
    return { id: (await rows(list))[0]!.id, path: NodePath.join(root, "Downloads", name) };
  };

  it("offers the Scient viewer and app menu for downloaded files the viewer recognizes", async () => {
    const list = makeList();
    for (const name of ["notes.markdown", "figure.mmd", "data.DB", "specimen.ttf"]) {
      const { id, path } = await savedRow(list, name);
      expect((await rows(list))[0], name).toMatchObject({ canPreview: true, canOpen: true });
      expect((await list.request(main, { action: "preview", id })).previewPath).toBe(path);
      expect((await list.request(main, { action: "apps", id })).offered).toEqual(offered);
    }
    expect(opened).not.toHaveBeenCalled();
    expect(shown).not.toHaveBeenCalled();
  });

  it("keeps VP8 in Scient and routes Theora to the system player, including after restart", async () => {
    const list = makeList();
    for (const [name, codec] of [
      ["sample.ogv", "OVP80"],
      ["movie.OGV", "\x80theora"],
    ] as const) {
      const transfer = download(list, name);
      NodeFS.writeFileSync(transfer.staged, "OggS" + "\0".repeat(24) + codec, "latin1");
      await transfer.finish();
    }
    await list.settled();
    for (const current of [list, makeList()]) {
      const { downloads } = await current.request(main, { action: "view" });
      const vp8 = downloads.find((row) => row.name === "sample.ogv")!;
      const theora = downloads.find((row) => row.name === "movie.OGV")!;
      expect(vp8.canPreview).toBe(true);
      expect(theora).toMatchObject({ canPreview: false, canOpen: true });
      expect((await current.request(main, { action: "preview", id: vp8.id })).previewPath).toBe(
        NodePath.join(root, "Downloads", vp8.name),
      );
      expect(
        (await current.request(main, { action: "preview", id: theora.id })).previewPath,
      ).toBeUndefined();
      await current.request(main, { action: "open", id: theora.id });
      expect(opened).toHaveBeenLastCalledWith(NodePath.join(root, "Downloads", theora.name));
    }
  });

  it("opens only as a document type, from the file that was downloaded", async () => {
    const list = makeList();
    const pdf = await savedRow(list, "notes.pdf");
    expect((await list.request(main, { action: "open", id: pdf.id })).done).toBe(true);
    expect(opened).toHaveBeenCalledExactlyOnceWith(pdf.path);

    expect((await list.request(main, { action: "preview", id: pdf.id })).previewPath).toBe(
      pdf.path,
    );
    expect(
      (await list.request(work, { action: "preview", id: pdf.id })).previewPath,
    ).toBeUndefined();
    await list.request(main, { action: "copyPath", id: pdf.id });
    expect(copyPath).toHaveBeenCalledWith(pdf.path);
    const app = { _tag: "app", id: "reader" } as const;
    expect((await list.request(main, { action: "apps", id: pdf.id })).offered).toEqual(offered);
    await list.request(main, { action: "openWith", id: pdf.id, app });
    expect(openWith).toHaveBeenCalledExactlyOnceWith(pdf.path, app);
    const program = await savedRow(list, "setup.command");
    expect(
      (await list.request(main, { action: "preview", id: program.id })).previewPath,
    ).toBeUndefined();
    expect((await list.request(main, { action: "openWith", id: program.id, app })).done).toBe(
      false,
    );
    await list.request(main, { action: "open", id: program.id });
    expect(opened).toHaveBeenCalledOnce();
    expect(shown).toHaveBeenLastCalledWith(program.path);

    // A new file beside the old one, so the file system cannot reuse the old one's number.
    NodeFS.writeFileSync(`${pdf.path}.new`, "another file");
    NodeFS.renameSync(`${pdf.path}.new`, pdf.path);
    expect(
      (await list.request(main, { action: "preview", id: pdf.id })).previewPath,
    ).toBeUndefined();
    await list.request(main, { action: "openWith", id: pdf.id, app });
    expect(openWith).toHaveBeenCalledOnce();
    const changed = await list.request(main, { action: "open", id: pdf.id });
    expect(changed.downloads.find((row) => row.id === pdf.id)?.file).toBe("changed");
    expect(opened).toHaveBeenCalledOnce();
    expect(shown).toHaveBeenLastCalledWith(pdf.path);

    NodeFS.rmSync(pdf.path);
    const missing = await list.request(main, { action: "reveal", id: pdf.id });
    expect(missing.done).toBe(false);
    expect(missing.downloads.find((row) => row.id === pdf.id)?.file).toBe("missing");
  });

  it("keeps an edit made in place, and leaves the list without leaving the disk", async () => {
    const list = makeList();
    const { id, path } = await savedRow(list, "data.csv");
    NodeFS.appendFileSync(path, "edited");
    const viewed = await list.request(main, { action: "view" });
    expect(viewed.downloads[0]).toMatchObject({ file: "present", seen: true });
    expect((await list.request(main, { action: "remove", id })).downloads).toEqual([]);
    expect(NodeFS.existsSync(path)).toBe(true);
  });
});

describe("the list", () => {
  it("puts files still arriving first and clears only finished ones", async () => {
    const list = makeList();
    const arriving = download(list, "slow.zip");
    await download(list, "a.pdf").finish();
    await download(list, "b.pdf").finish();
    expect(summary(await rows(list))).toEqual([
      "slow.zip downloading",
      "b.pdf saved",
      "a.pdf saved",
    ]);
    const [slow] = await rows(list);
    expect((await list.request(main, { action: "remove", id: slow!.id })).done).toBe(false);
    expect(summary((await list.request(main, { action: "clear" })).downloads)).toEqual([
      "slow.zip downloading",
    ]);
    await arriving.finish();
    expect(summary(await rows(list))).toEqual(["slow.zip saved"]);
  });

  it("keeps profiles apart", async () => {
    const list = makeList();
    await download(list, "mine.pdf").finish();
    await download(list, "work.pdf", work).finish();
    const [mine] = await rows(list);
    expect(summary(await rows(list, work))).toEqual(["work.pdf saved"]);
    expect((await list.request(work, { action: "open", id: mine!.id })).done).toBe(false);
    expect(opened).not.toHaveBeenCalled();
  });

  it("comes back after a restart, where unfinished files have stopped", async () => {
    const before = makeList();
    await download(before, "a.pdf").finish();
    download(before, "slow.zip");
    await download(before, "secret.pdf", incognito).finish();
    await before.settled();
    expect(history).not.toContain("secret.pdf");

    const after = makeList();
    expect(summary(await rows(after))).toEqual(["slow.zip stopped", "a.pdf saved"]);
    expect(await rows(after, incognito)).toEqual([]);
    const [, saved] = await rows(after);
    expect((await after.request(main, { action: "open", id: saved!.id })).done).toBe(true);

    await after.clearLeftovers();
    expect(NodeFS.readdirSync(NodePath.join(root, "staging"))).toEqual([]);
  });

  it("does not delete files arriving in this run as leftovers", async () => {
    const list = makeList();
    const { staged } = download(list, "slow.zip");
    await list.clearLeftovers();
    expect(NodeFS.existsSync(staged)).toBe(true);
  });

  it("starts empty from an unreadable history, and saves files when it cannot be written", async () => {
    history = '{"version":1,"lists":{"env":[{"id":1},"nonsense"]}}';
    expect(await rows(makeList())).toEqual([]);
    history = "{ not json";
    const list = makeList({ writeHistory: () => Promise.reject({ code: "EROFS" }) });
    await download(list, "a.pdf").finish();
    await list.settled();
    expect(summary(await rows(list))).toEqual(["a.pdf saved"]);
    expect(problems.mock.calls).toContainEqual(["history", "INVALID"]);
    expect(problems.mock.calls).toContainEqual(["history", "EROFS"]);
  });

  it("keeps the 100 newest finished downloads", async () => {
    const list = makeList();
    download(list, "slow.zip");
    for (let index = 0; index < 102; index += 1) await download(list, `${index}.pdf`).finish();
    const kept = await rows(list);
    expect(kept).toHaveLength(101);
    expect(kept[0]!.name).toBe("slow.zip");
    expect(kept.at(-1)!.name).toBe("2.pdf");
  });

  it("forgets a removed profile for good, whatever is still arriving", async () => {
    const list = makeList();
    const cleared = { key: '["env","work",2]', persistent: true };
    await download(list, "mine.pdf").finish();
    await download(list, "old.pdf", work).finish();
    const arriving = download(list, "slow.zip", cleared);
    const late = download(list, "late.pdf", work);
    list.forget((key) => ownerKeyProfile(key) === "work");
    await late.finish();
    expect(arriving.item.listenerCount("updated")).toBe(0);
    expect(await rows(list, work)).toEqual([]);
    expect(await rows(list, cleared)).toEqual([]);
    expect(summary(await rows(list))).toEqual(["mine.pdf saved"]);
    await list.settled();
    expect(history).not.toContain("old.pdf");
  });

  it("tells windows at once about a new state and now and then about progress", () => {
    vi.useFakeTimers();
    try {
      const list = makeList();
      const changed = vi.fn();
      list.onChange(changed);
      const { item } = download(list, "slow.zip");
      expect(changed).toHaveBeenCalledTimes(1);
      for (let received = 1; received < 50; received += 1) item.update(received);
      expect(changed).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(250);
      expect(changed).toHaveBeenCalledTimes(2);
      item.update(50, "interrupted");
      expect(changed).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("what opens", () => {
  it("is documents, data, pictures, sound, video and archives", () => {
    for (const name of ["a.pdf", "A.PDF", "b.tar.gz", "דוח.docx", "clip.mp4"])
      expect(opensFromDownloads(name), name).toBe(true);
  });
  it("previews known file types and leaves unsupported formats to the system", () => {
    for (const name of [
      "notes.PDF",
      "דוח.docx",
      "sheet.xlsx",
      "image.png",
      "data.csv",
      "readme.txt",
      "notes.md",
      "supplement.mdown",
      "diagram.mermaid",
      "font.woff2",
      "image.jfif",
      "slide.ppsx",
      "sound.oga",
      "table.parquet",
      "data.sqlite",
      "analysis.ipynb",
    ])
      expect(previewsFromDownloads(name), name).toBe(true);
    // A dedicated notebook viewer does not imply permission to launch a notebook externally.
    expect(opensFromDownloads("analysis.ipynb")).toBe(false);
    for (const name of [
      "report.pages",
      "video.avi",
      "clip.MOV",
      "sound.AIFF",
      "recording.m2t",
      "recording.m2ts",
      String.raw`\\server\share\notes.pdf`,
    ]) {
      expect(previewsFromDownloads(name), name).toBe(false);
      expect(opensFromDownloads(name), name).toBe(true);
    }
  });
  it("is never a program, a page, macros or an unknown type", () => {
    for (const name of [
      "a.exe",
      "a.jar",
      "a.js",
      "a.sh",
      "a.py",
      "a.ps1",
      "a.cmd",
      "a.pptm",
      "a.ppsm",
      "a.potm",
      "a.xlsm",
      "a.htm",
      "a.unknown",
      "a.pdf.exe",
      "a.app",
      "a.command",
      "a.desktop",
      "a.html",
      "a.svg",
      "a.docm",
      "a.xls",
      "a.lnk",
      "a.dmg",
      "README",
      "a.pdf.",
      "a.pdf ",
      "",
    ]) {
      expect(opensFromDownloads(name), name).toBe(false);
      expect(previewsFromDownloads(name), name).toBe(false);
    }
  });
});
