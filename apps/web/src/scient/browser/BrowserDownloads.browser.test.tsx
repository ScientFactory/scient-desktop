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
  totalBytes: 1024,
  startedAt: 1_800_000_000_000,
  endedAt: 1_800_000_001_000,
  canResume: false,
  canOpen: true,
  file: "present",
  problem: null,
  seen: true,
  ...fields,
});

/** A desktop whose list the test sets. Each profile needs its own name: lists are kept by it. */
async function show(profileId: string, downloads: BrowserDownload[]) {
  let rows = downloads;
  let changed = () => {};
  const request = vi.fn(
    async (_request: BrowserDownloadsRequest): Promise<BrowserDownloadsReply> => ({
      done: true,
      downloads: rows,
    }),
  );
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
        onOpenChange={setOpen}
      />
    );
  }
  const screen = await render(<Toolbar />);
  const button = (name: string | RegExp) =>
    page.getByRole("button", typeof name === "string" ? { name, exact: true } : { name });
  return {
    request,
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

it("keeps keyboard focus in the list when a row is removed", async () => {
  await using list = await show("focus", [file("first.pdf"), file("second.pdf")]);
  await list.button("Downloads").click();
  await list.button("Remove first.pdf from the list").click();
  await expect.element(list.button("Remove second.pdf from the list")).toHaveFocus();
  expect(list.request.mock.lastCall?.[0]).toMatchObject({ action: "remove", id: "first.pdf" });
  list.become([
    file("still.zip", { state: "paused", endedAt: null, file: null, canResume: true }),
    file("second.pdf"),
  ]);
  await expect.element(list.button("Resume still.zip")).toBeVisible();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("dialog", { name: "Downloads" })).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  expect(list.request.mock.lastCall?.[0]).toMatchObject({ action: "remove", id: "second.pdf" });
});
