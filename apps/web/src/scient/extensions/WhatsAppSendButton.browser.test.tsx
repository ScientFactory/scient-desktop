import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  MessageId,
  ThreadId,
  WhatsAppError,
  type WhatsAppTalkCommand,
  type WhatsAppTalkStatus,
} from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";

const mocks = vi.hoisted(() => ({
  talk: vi.fn(),
  status: null as WhatsAppTalkStatus | null,
  refresh: vi.fn(),
}));

vi.mock("./whatsAppTalkState", async () => {
  const { promiseCommandRun } = await import("../../../test/promiseCommandRun");
  return {
    useWhatsAppTalkStatus: () => ({ talk: mocks.status, refresh: mocks.refresh }),
    whatsAppTalk: {
      label: "talk",
      run: promiseCommandRun((_registry: unknown, target: { input: WhatsAppTalkCommand }) =>
        mocks.talk(target.input),
      ),
    },
  };
});

import { WhatsAppSendButton } from "./WhatsAppSendButton";
import { WhatsAppSidebarView, whatsAppSidebarLayout, useWhatsAppSections } from "./WhatsAppSidebar";

const environmentId = EnvironmentId.make("whatsapp-send-test");
const home = ThreadId.make("thread-home");
const lab = ThreadId.make("thread-lab");
const ana = ThreadId.make("thread-ana");
const conversations = [
  { threadId: ana, name: "Ana", kind: "direct", chat: "ana@s.whatsapp.net" },
  { threadId: lab, name: "Lab group", kind: "group", chat: "lab@g.us" },
  { threadId: home, name: "Scient", kind: "home", chat: "home@g.us" },
] as const;
const status: WhatsAppTalkStatus = {
  enabled: true,
  chat: "home@g.us",
  homeProjectId: "whatsapp",
  conversations,
  threadIds: [home],
  notify: true,
  threads: [],
  chats: [],
};

async function show(threadId: ThreadId) {
  const registry = AtomRegistry.make();
  const view = await render(
    <RegistryContext value={registry}>
      <WhatsAppSendButton
        threadRef={{ environmentId, threadId }}
        messageId={MessageId.make("message-1")}
      />
    </RegistryContext>,
  );
  return {
    [Symbol.asyncDispose]: async () => {
      await view[Symbol.asyncDispose]();
      registry.dispose();
    },
  };
}

describe("Send to WhatsApp", () => {
  it("stays hidden until Talk is on with at least one chat", async () => {
    mocks.status = { ...status, enabled: false };
    await using _view = await show(lab);
    await expect
      .element(page.getByRole("button", { name: "Send to WhatsApp" }))
      .not.toBeInTheDocument();
  });

  it("names the chosen chat before sending this answer there", async () => {
    mocks.status = status;
    mocks.talk.mockReset();
    mocks.talk.mockResolvedValue(status);
    await using _view = await show(lab);
    await page.getByRole("button", { name: "Send to WhatsApp" }).click();
    const options = page
      .getByRole("radio")
      .elements()
      .map((option) => option.textContent);
    expect(options).toEqual(["Scient", "Lab group", "Ana"]);
    // A conversation's own chat is the default.
    await expect
      .element(page.getByRole("radio", { name: "Lab group" }))
      .toHaveAttribute("aria-checked", "true");
    await page.getByRole("radio", { name: "Ana" }).click();
    await page.getByRole("button", { name: "Send to Ana" }).click();
    await expect.poll(() => mocks.talk.mock.calls.length).toBe(1);
    expect(mocks.talk).toHaveBeenCalledWith({
      action: "share",
      chat: "ana@s.whatsapp.net",
      threadId: lab,
      messageId: "message-1",
    });
    await expect.element(page.getByRole("button", { name: "Send to Ana" })).not.toBeInTheDocument();
  });

  it("defaults to the home chat elsewhere and keeps the choice open after a failure", async () => {
    mocks.status = status;
    mocks.talk.mockReset();
    mocks.talk.mockResolvedValue({
      _tag: "Failure",
      cause: new WhatsAppError({ message: "WhatsApp is offline." }),
    });
    await using _view = await show(ThreadId.make("thread-elsewhere"));
    await page.getByRole("button", { name: "Send to WhatsApp" }).click();
    await page.getByRole("button", { name: "Send to Scient" }).click();
    await expect.element(page.getByText("WhatsApp is offline.")).toBeVisible();
    expect(mocks.talk).toHaveBeenCalledWith(expect.objectContaining({ chat: "home@g.us" }));
    await expect.element(page.getByRole("button", { name: "Send to Scient" })).toBeVisible();
  });
});

describe("WhatsApp sidebar", () => {
  const thread = (id: ThreadId, title: string, updatedAt: string) =>
    ({ id, title, updatedAt, environmentId }) as EnvironmentThreadShell;

  it("pins home, lists groups, folds direct chats and keeps other threads", async () => {
    const layout = whatsAppSidebarLayout(
      [
        thread(ana, "Ana", "2026-12-13T10:00:00Z"),
        thread(ThreadId.make("thread-new"), "Literature review", "2026-12-13T11:00:00Z"),
        thread(lab, "Lab group", "2026-12-13T09:00:00Z"),
        thread(home, "Scient", "2026-12-12T09:00:00Z"),
      ],
      conversations,
    );
    expect(layout.home?.id).toBe(home);
    expect(layout.groups.map((t) => t.id)).toEqual([lab]);
    expect(layout.direct.map((t) => t.id)).toEqual([ana]);
    expect(layout.unnamed).toEqual(["thread-new"]);
    function Sidebar() {
      const sections = useWhatsAppSections(layout);
      return (
        <WhatsAppSidebarView
          layout={{ ...layout, ...sections }}
          renderRow={(t) => <li key={t.id}>{t.title}</li>}
        />
      );
    }
    await using _view = await render(<Sidebar />);
    const rows = () =>
      [...document.querySelectorAll("[data-testid=whatsapp-sidebar] > li")].map(
        (row) => row.textContent,
      );
    await expect.element(page.getByText("Ana")).toBeVisible();
    expect(rows()).toEqual([
      "Scient",
      "Groups1",
      "Lab group",
      "Direct1",
      "Ana",
      "Other threads1",
      "Literature review",
    ]);
    await page.getByRole("button", { name: /Direct/ }).click();
    await expect.element(page.getByText("Ana")).not.toBeInTheDocument();
    expect(rows()).toContain("Lab group");
    await page.getByRole("button", { name: /Groups/ }).click();
    expect(rows()).not.toContain("Lab group");
  });
});
