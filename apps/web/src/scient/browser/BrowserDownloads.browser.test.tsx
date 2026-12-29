import "../../index.css";

import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  BrowserDownload,
  BrowserDownloadsReply,
  BrowserDownloadsRequest,
} from "@t3tools/contracts/scient/browserDownloads";
import { useState } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render, stubGlobal } from "../../../test/render";
import { BrowserDownloads } from "./BrowserDownloads";

const file = (name: string, fields: Partial<BrowserDownload> = {}): BrowserDownload => ({
  id: name,
  name,
  state: "saved",
  receivedBytes: 1024,
  bytesPerSecond: 0,
  totalBytes: 1024,
  startedAt: 1_800_000_000_000,
  endedAt: 1_800_000_001_000,
  canResume: false,
  canOpen: true,
  canPreview: false,
  file: "present",
  problem: null,
  seen: true,
  ...fields,
});

/** A desktop whose list the test sets. Each profile needs its own name: lists are kept by it. */
async function show(profileId: string, downloads: BrowserDownload[]) {
  let rows = downloads;
  const preview = vi.fn(async () => true);
  let changed = () => {};
  const request = vi.fn(async (input: BrowserDownloadsRequest): Promise<BrowserDownloadsReply> => {
    if (input.action === "remove") {
      rows = rows.filter((row) => row.id !== input.id);
      changed();
    }
    return {
      done: true,
      ...(input.action === "preview" ? { previewPath: "/downloads/notes.pdf" } : {}),
      ...(input.action === "apps"
        ? { offered: { apps: [{ name: "Reader", id: "reader", isDefault: true }], chooser: false } }
        : {}),
      downloads: rows,
    };
  });
  const bridge = stubGlobal("desktopBridge", {
    browserDownloads: {
      request,
      onChanged: (listener: () => void) => {
        changed = listener;
        return () => {};
      },
    },
  });
  function Toolbar() {
    const [open, setOpen] = useState(false);
    return (
      <BrowserDownloads
        environmentId={EnvironmentId.make("environment-1")}
        profileId={profileId}
        incognito={false}
        open={open}
        onPreview={preview}
        onOpenChange={setOpen}
      />
    );
  }
  const screen = await render(<Toolbar />);
  const button = (name: string | RegExp) =>
    page.getByRole("button", typeof name === "string" ? { name, exact: true } : { name });
  return {
    request,
    preview,
    button,
    become: (next: BrowserDownload[]) => {
      rows = next;
      changed();
    },
    [Symbol.asyncDispose]: async () => {
      await screen[Symbol.asyncDispose]();
      bridge[Symbol.dispose]();
    },
  };
}

it("asks for attention until a failed download has been seen", async () => {
  await using list = await show("attention", []);
  await expect.element(list.button(/^Downloads/)).not.toBeInTheDocument();

  list.become([file("a.zip", { state: "downloading", endedAt: null, file: null, seen: false })]);
  await expect.element(list.button("Downloads, 1 in progress")).toBeVisible();

  const failed = file("a.zip", { state: "failed", file: null, seen: false });
  list.become([failed]);
  await expect.element(list.button("Downloads, a file needs attention")).toBeVisible();
  await expect.element(page.getByText("a.zip did not finish")).toBeInTheDocument();

  await list.button("Downloads, a file needs attention").click();
  await expect.poll(() => list.request.mock.lastCall?.[0].action).toBe("view");
  list.become([{ ...failed, seen: true }]);
  await userEvent.keyboard("{Escape}");
  await expect.element(list.button("Downloads")).toHaveFocus();
});

it("opens a known file, and only shows one that changed or could be a program", async () => {
  await using list = await show("open", [
    file("notes.pdf"),
    file("edited.pdf", { file: "changed" }),
    file("setup.exe", { canOpen: false }),
    file("gone.pdf", { file: "missing" }),
  ]);
  await list.button("Downloads").click();
  const lastAsked = () => {
    const last = list.request.mock.lastCall?.[0];
    return [last?.action, last?.id];
  };

  await list.button("Open notes.pdf").click();
  await expect.poll(lastAsked).toEqual(["open", "notes.pdf"]);
  for (const name of ["edited.pdf", "setup.exe"]) {
    await expect.element(list.button(`Open ${name}`)).not.toBeInTheDocument();
    await list.button(`Show ${name} in its folder`).first().click();
    await expect.poll(lastAsked).toEqual(["reveal", name]);
  }
  await expect.element(page.getByText("Moved or deleted")).toBeVisible();
  await expect.element(list.button(/gone\.pdf in its folder/)).not.toBeInTheDocument();
});

it("opens in Scient and offers the apps for this download, copy and clear through menus", async () => {
  await using list = await show("preview", [file("notes.pdf", { canPreview: true })]);
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await list.button("Downloads").click();
  await list.button("Open notes.pdf").click();
  await expect.poll(() => list.preview.mock.calls).toEqual([["/downloads/notes.pdf"]]);
  await expect.element(page.getByRole("dialog", { name: "Downloads" })).not.toBeInTheDocument();
  expect(list.request.mock.lastCall?.[0].action).toBe("view");
  await list.button("Downloads").click();
  await expect.element(page.getByText("Clear finished")).not.toBeInTheDocument();
  await list.button("More actions for notes.pdf").click();
  await expect.element(item("Open in Scient")).toBeVisible();
  await item("Open with").click();
  await item("Reader (default)").click();
  expect(list.request.mock.lastCall?.[0]).toMatchObject({
    action: "openWith",
    id: "notes.pdf",
    app: { _tag: "app", id: "reader" },
  });
  await list.button("More actions for notes.pdf").click();
  await item("Copy path").click();
  expect(list.request.mock.lastCall?.[0]).toMatchObject({ action: "copyPath", id: "notes.pdf" });
  await list.button("More options").click();
  await item("Clear finished").click();
  expect(list.request.mock.lastCall?.[0]).toMatchObject({ action: "clear" });
});

it("falls back to the host if a normal click cannot map the file to the viewer", async () => {
  await using list = await show("mapping", [file("notes.pdf", { canPreview: true })]);
  list.preview.mockResolvedValue(false);
  await list.button("Downloads").click();
  await list.button("Open notes.pdf").click();
  await expect.poll(() => list.request.mock.lastCall?.[0].action).toBe("open");
});

it("keeps keyboard focus in the list when a row is removed", async () => {
  await using list = await show("focus", [file("first.pdf"), file("second.pdf")]);
  await list.button("Downloads").click();
  await list.button("More actions for first.pdf").click();
  await page.getByRole("menuitem", { name: "Remove from list" }).click();
  await expect.element(list.button("More actions for second.pdf")).toHaveFocus();
  await expect.element(list.button("More actions for first.pdf")).not.toBeInTheDocument();
  list.become([
    file("still.zip", { state: "paused", endedAt: null, file: null, canResume: true }),
    file("second.pdf"),
  ]);
  await expect.element(list.button("Resume still.zip")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await page.getByRole("menuitem", { name: "Remove from list" }).click();
  await expect.element(list.button("More options")).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(list.button("Resume still.zip")).toBeVisible();
  expect(list.request.mock.calls.filter(([input]) => input.action === "cancel")).toHaveLength(0);
  expect(
    list.request.mock.calls
      .filter(([input]) => input.action === "remove")
      .map(([input]) => input.id),
  ).toEqual(["first.pdf", "second.pdf"]);
});

it("finds a saved file without clearing hidden rows or carrying the search into another visit", async () => {
  await using list = await show("search", [file("Café.PDF"), file("notes.txt")]);
  await list.button("Downloads").click();
  await list.button("Search files").click();
  const field = page.getByRole("textbox", { name: "Search files" });
  await expect.element(field).toHaveFocus();
  await field.fill("cafe\u0301");
  await expect.element(list.button("Open Café.PDF")).toBeVisible();
  await expect.element(list.button("Open notes.txt")).not.toBeInTheDocument();
  await expect.element(list.button("More options")).not.toBeInTheDocument();
  await list.button("More actions for Café.PDF").click();
  await page.getByRole("menuitem", { name: "Remove from list" }).click();
  await expect.element(page.getByText("No matching files.")).toBeVisible();
  await expect.element(list.button("Clear search")).toHaveFocus();
  await list.button("Clear search").click();
  await expect.element(list.button("Search files")).toHaveFocus();
  await list.button("Search files").click();
  await field.fill("x");
  await userEvent.keyboard("{Escape}");
  await expect.element(list.button("Search files")).toHaveFocus();
  await list.button("Search files").click();
  await field.fill("pdf");
  await list.button("Downloads").click();
  await expect.element(field).not.toBeInTheDocument();
  await list.button("Downloads").click();
  await expect.element(list.button("Open notes.txt")).toBeVisible();
});

it("only estimates time for a download of known length with a measured speed", async () => {
  const active = file("archive.zip", {
    state: "downloading",
    endedAt: null,
    file: null,
    bytesPerSecond: 512,
    totalBytes: 2048,
  });
  await using list = await show("speed", [active]);
  await list.button("Downloads, 1 in progress").click();
  const bar = page.getByRole("progressbar", { name: active.name });
  await expect.element(bar).toHaveAttribute("aria-valuenow", "50");
  await expect.element(page.getByText("2s left", { exact: false })).toBeVisible();
  list.become([{ ...active, totalBytes: null }]);
  await expect.element(bar).not.toBeInTheDocument();
  await expect.element(page.getByText("512 B/s")).toBeVisible();
  await expect.element(page.getByText("2s left", { exact: false })).not.toBeInTheDocument();
  list.become([{ ...active, bytesPerSecond: 0 }]);
  await expect.element(bar).toBeVisible();
  await expect.element(page.getByText("512 B/s")).not.toBeInTheDocument();
});
