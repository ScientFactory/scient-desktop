import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WhatsAppError,
  type WhatsAppTalkCommand,
  type WhatsAppTalkStatus,
} from "@t3tools/contracts/scient/whatsapp";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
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
