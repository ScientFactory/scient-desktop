import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, onTestFinished, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import {
  documentKeepsCheckpoint,
  documentReconcileStrategy,
  MarkdownPersistenceRegistry,
  type MarkdownPersistenceLease,
} from "../markdownEditor/persistence/markdownPersistenceRegistry";
import type { MarkdownDraftCheckpoint } from "../markdownEditor/persistence/markdownDraftCheckpoint";
import { LinkedSourceNotice } from "./LatexVisualSourcePane";

const target = {
  environmentId: EnvironmentId.make("test"),
  cwd: "/book",
  relativePath: "chapter.tex",
};

/** Two windows on the chapter; the second shows it beside `main.tex`. */
async function openChapter(onOpenFile: (path: string) => void) {
  const file = { source: "One.\n", revision: "r1" };
  const stored = new Map<string, MarkdownDraftCheckpoint>();
  const openWindow = () =>
    new MarkdownPersistenceRegistry({
      checkpointStore: {
        read: async (key) => stored.get(key),
        replace: async (key, expected, next) => {
          if (stored.get(key)?.token !== expected) return false;
          if (next) stored.set(key, next);
          else stored.delete(key);
          return true;
        },
      },
      createTransport: () => ({
        read: async () => ({ ...file }),
        write: async (intent) => {
          if (intent.expectedRevision !== file.revision) throw "conflict";
          Object.assign(file, { source: intent.source, revision: file.revision + "+" });
          return { revision: file.revision };
        },
        classifyFailure: (error) => (error === "conflict" ? "conflict" : "terminal"),
        subscribe: () => () => {},
        project: () => {},
      }),
      reconcile: documentReconcileStrategy,
      keepsCheckpoint: documentKeepsCheckpoint,
    }).open(target);
  const [other, lease] = [await openWindow(), await openWindow()];
  const screen = await render(<LinkedSourceNotice lease={lease} onOpenFile={onOpenFile} />);
  onTestFinished(async () => {
    await screen.unmount();
    other.release();
    lease.release();
  });
  /** `held` typed over what the file now says, and waits for the choice. */
  const hold = async (held: MarkdownPersistenceLease) => {
    held.change("One. HELD\n", held.getSnapshot().editVersion);
    Object.assign(file, { source: "One. FILE\n", revision: "r2" });
    await act(async () => expect(await held.flushNow()).toBe(false));
    await vi.waitFor(() => expect([...stored.values()][0]?.conflict).toBe(true));
  };
  return { other, lease, hold };
}

// regression: nothing said that text typed in a linked file could not be saved
it("says at once that a linked file cannot be saved, and copies its exact text", async () => {
  const { other, lease, hold } = await openChapter(() => {});
  await hold(other);
  await act(async () => {
    lease.change("One. TYPED\r\n", lease.getSnapshot().editVersion);
    await lease.flushNow();
  });
  await expect
    .element(page.getByText("Couldn’t save: this file is open in another window"))
    .toBeVisible();
  const copied = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:copy");
  await page.getByRole("button", { name: "Save a copy" }).click();
  expect(await (copied.mock.calls[0]![0] as Blob).text()).toBe("One. TYPED\r\n");
  copied.mockRestore();
});

it("opens a linked file where its own choice is made", async () => {
  const onOpenFile = vi.fn();
  const { lease, hold } = await openChapter(onOpenFile);
  await hold(lease);
  await expect.element(page.getByText("File changed on disk")).toBeVisible();
  await page.getByRole("button", { name: "Open file in Source" }).click();
  expect(onOpenFile).toHaveBeenCalledWith("chapter.tex");
});
