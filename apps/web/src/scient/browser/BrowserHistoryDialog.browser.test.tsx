import "../../index.css";

import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { describe, expect, it, vi } from "vite-plus/test";
import { page as screenPage } from "vite-plus/test/browser";

import { render } from "../../../test/render";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  remove: vi.fn(),
  clear: vi.fn(),
}));

vi.mock("./browserHistoryState", () => ({
  browserHistoryState: { list: mocks.list, remove: mocks.remove, clear: mocks.clear },
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) => command,
}));
vi.mock("~/browserFaviconStore", () => ({ useFaviconForThreadUrl: () => undefined }));

import { BrowserHistoryDialog } from "./BrowserHistoryDialog";

const threadRef: ScopedThreadRef = {
  environmentId: EnvironmentId.make("environment-1"),
  threadId: ThreadId.make("thread-1"),
};

const visit = (name: string, lastVisitedAt = 1_800_000_000_000) => ({
  url: `https://${name}.test/`,
  title: name,
  lastVisitedAt,
});

const success = (value: unknown) => ({ _tag: "Success" as const, value });
const failure = { _tag: "Failure" as const, cause: new Error("offline") };

function resetServer() {
  mocks.list.mockReset().mockResolvedValue(success({ pages: [visit("nature")] }));
  mocks.remove.mockReset().mockResolvedValue(success(undefined));
  mocks.clear.mockReset().mockResolvedValue(success(undefined));
}

function open() {
  const onOpenUrl = vi.fn();
  const onClose = vi.fn();
  return {
    onOpenUrl,
    onClose,
    view: (
      <BrowserHistoryDialog
        threadRef={threadRef}
        profileId="work"
        onOpenUrl={onOpenUrl}
        onClose={onClose}
      />
    ),
  };
}

describe("BrowserHistoryDialog", () => {
  it("shows the pages of the profile the tab moves to, and the old ones not for a moment", async () => {
    resetServer();
    const { view } = open();
    await using screen = await render(view);
    await expect.element(screenPage.getByText("nature")).toBeVisible();
    let answerHome: (value: unknown) => void = () => {};
    mocks.list.mockReturnValueOnce(new Promise((resolve) => (answerHome = resolve)));
    await screen.rerender(
      <BrowserHistoryDialog
        threadRef={threadRef}
        profileId="home"
        onOpenUrl={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    await expect.element(screenPage.getByText("nature")).not.toBeInTheDocument();
    expect(mocks.list).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: { profileId: "home" },
    });
    answerHome(success({ pages: [visit("science")] }));
    await expect.element(screenPage.getByText("science")).toBeVisible();
  });

  it("ignores an older search that answers last", async () => {
    resetServer();
    let answerFirst: (value: unknown) => void = () => {};
    mocks.list.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)));
    const { view } = open();
    await using _screen = await render(view);
    mocks.list.mockResolvedValue(success({ pages: [visit("science")] }));
    await screenPage.getByRole("searchbox").fill("sci");
    await expect.element(screenPage.getByText("science")).toBeVisible();

    answerFirst(success({ pages: [visit("stale")] }));
    await expect.element(screenPage.getByText("science")).toBeVisible();
    await expect.element(screenPage.getByText("stale")).not.toBeInTheDocument();
  });

  it("removes a page, and puts it back if that fails", async () => {
    resetServer();
    const { view } = open();
    await using _screen = await render(view);
    const removeButton = screenPage.getByRole("button", {
      name: "Remove nature.test from history",
    });
    mocks.remove.mockResolvedValueOnce(failure);
    await removeButton.click({ force: true });
    await vi.waitFor(() => expect(mocks.remove).toHaveBeenCalledOnce());
    await expect.element(screenPage.getByText("nature", { exact: true })).toBeVisible();

    await removeButton.click({ force: true });
    await expect.element(screenPage.getByText("nature", { exact: true })).not.toBeInTheDocument();
    expect(mocks.remove).toHaveBeenLastCalledWith({
      environmentId: threadRef.environmentId,
      input: { profileId: "work", urls: ["https://nature.test/"] },
    });
  });

  it("clears everything only after asking", async () => {
    resetServer();
    const { view } = open();
    await using _screen = await render(view);
    await screenPage.getByRole("button", { name: "Clear history" }).click();
    expect(mocks.clear).not.toHaveBeenCalled();
    await screenPage
      .getByRole("alertdialog")
      .getByRole("button", { name: "Clear history" })
      .click();

    await expect.element(screenPage.getByText("Pages you visit will appear here.")).toBeVisible();
    expect(mocks.clear).toHaveBeenCalledOnce();
  });
});
