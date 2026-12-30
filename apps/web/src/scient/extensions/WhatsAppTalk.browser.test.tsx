import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  WhatsAppError,
  type WhatsAppTalkCommand,
  type WhatsAppTalkStatus,
} from "@t3tools/contracts/scient/whatsapp";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import "~/index.css";

const mocks = vi.hoisted(() => ({ talk: vi.fn() }));

const environmentId = EnvironmentId.make("whatsapp-talk-test");

vi.mock("./ExtensionsPage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ExtensionsPage")>()),
  MutedLine: ({ children }: { readonly children: ReactNode }) => <p>{children}</p>,
  useExtensionsEnvironment: () => ({ environmentId, canWrite: true }),
}));

vi.mock("./whatsAppTalkState", async () => {
  const { Atom } = await import("effect/reactivity");
  const { promiseCommandRun } = await import("../../../test/promiseCommandRun");
  const permission = Atom.make(true);
  return {
    whatsAppTalk: {
      label: "talk",
      permissionAtom: () => permission,
      run: promiseCommandRun((_registry: unknown, target: { input: WhatsAppTalkCommand }) =>
        mocks.talk(target.input),
      ),
    },
  };
});

import { WhatsAppTalkSection } from "./WhatsAppTalk";

const threads = [
  {
    id: "thread-a",
    title: "Survival analysis",
    project: "Cohort study",
    projectId: "cohort",
    agent: "Claude",
    permissions: "Full access",
  },
  {
    id: "thread-b",
    title: "Draft the methods",
    project: "Paper",
    projectId: "paper",
    agent: "Codex",
    permissions: "Ask before edits",
  },
];
const chats = [
  { id: "self", name: "Message yourself" },
  { id: "120363000000000001@g.us", name: "Scient notes" },
];
const off: WhatsAppTalkStatus = {
  enabled: false,
  notify: false,
  threads: [],
  chats: chats.slice(0, 1),
};
const options = {
  projects: [
    { id: "cohort", name: "Cohort study" },
    { id: "paper", name: "Paper" },
  ],
  agents: [
    { id: "codex", name: "Codex", model: "gpt-6-luna", fast: true },
    { id: "claude", name: "Claude", model: "Opus" },
  ],
};
const on: WhatsAppTalkStatus = {
  enabled: true,
  chat: "self",
  threadId: ThreadId.make("thread-b"),
  conversations: [
    { chat: "self", name: "Message Yourself", kind: "home", threadId: ThreadId.make("thread-b") },
    { chat: "lab@g.us", name: "Lab", kind: "group", threadId: ThreadId.make("thread-a") },
  ],
  notify: true,
  threads,
  chats,
};

const button = (name: string) => page.getByRole("button", { name, exact: true });
const section = () => page.getByRole("region", { name: "Talk to Scient" });

/** Answers each command with `answer(input)`, or `status` when it returns nothing. */
async function setup(
  status: WhatsAppTalkStatus,
  answer: (input: WhatsAppTalkCommand) => unknown = () => undefined,
) {
  mocks.talk.mockReset();
  let current = status;
  mocks.talk.mockImplementation(async (input: WhatsAppTalkCommand) => {
    const answered = answer(input);
    if (answered !== undefined) return answered;
    if (input.action === "setup") return { ...current, ...options };
    if (input.action === "settings") {
      const { action: _action, workspace: _workspace, ...settings } = input;
      current = { ...current, ...settings };
    }
    const change = (chat: string, next: object) => {
      current = {
        ...current,
        conversations: (current.conversations ?? []).map((c) =>
          c.chat === chat ? { ...c, ...next } : c,
        ),
      };
    };
    if (input.action === "chat") {
      const { action: _action, chat, ...next } = input;
      change(chat, next);
    }
    if (input.action === "connect") change(input.chat, { threadId: input.threadId, linked: true });
    if (input.action === "findChats")
      return { ...current, chats: [{ id: "lab@g.us", name: "Lab" }] };
    if (input.action === "people")
      return {
        ...current,
        people: [
          { jid: "1@lid", name: "Dana" },
          { jid: "2@lid", name: "Omer" },
        ],
      };
    if (input.action === "groups") return { ...current, chats };
    if (input.action === "search")
      return { ...current, threads: threads.filter((t) => t.title.includes(input.query)) };
    if (input.action === "enable")
      current = {
        ...current,
        enabled: true,
        chat: input.chat === "new" ? "123456@g.us" : input.chat,
        anywhere: input.anywhere ?? false,
        chats:
          input.chat === "self"
            ? current.chats
            : [
                ...current.chats,
                { id: input.chat === "new" ? "123456@g.us" : input.chat, name: "Scient" },
              ],
        threads: input.assistant
          ? [
              {
                ...threads[0]!,
                id: "new",
                title: "WhatsApp assistant",
                permissions: "Full access",
              },
            ]
          : threads,
        threadId: ThreadId.make(input.assistant ? "new" : input.threadId!),
        conversations: [
          {
            chat: input.chat === "new" ? "123456@g.us" : input.chat,
            name: input.chat === "self" ? "Message Yourself" : "Scient",
            kind: "home",
            threadId: ThreadId.make(input.assistant ? "new" : input.threadId!),
          },
        ],
        notify: input.notify,
      };
    if (input.action === "disable") current = { ...current, enabled: false };
    return current;
  });
  const stack = new AsyncDisposableStack();
  const registry = AtomRegistry.make();
  stack.defer(() => registry.dispose());
  try {
    stack.use(
      await render(
        <RegistryContext value={registry}>
          <WhatsAppTalkSection environmentId={environmentId} ownLinked />
        </RegistryContext>,
      ),
    );
    await expect.element(section()).toBeVisible();
    return { [Symbol.asyncDispose]: () => stack.disposeAsync() };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

const calls = () => mocks.talk.mock.calls.map(([input]) => input as WhatsAppTalkCommand);

const firstDigit = () => page.getByRole("textbox", { name: "Verification code", exact: true });
function pasteCode(text: string) {
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", text);
  document.activeElement!.dispatchEvent(
    new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
  );
}

describe("Talk to Scient", () => {
  it("opts in to daily review only with chat memory in the managed workspace", async () => {
    await using _fixture = await setup(off);
    await button("Set up").click();
    await button("Customize").click();
    const daily = page.getByRole("switch", { name: "Daily review" });
    await expect.element(daily).toHaveAttribute("aria-checked", "false");
    await daily.click();
    const memory = page.getByRole("switch", { name: "Chat memory" });
    await memory.click();
    expect(daily.elements()).toHaveLength(0);
    await memory.click();
    await button("Send verification code").click();
    pasteCode("482913");
    await expect
      .poll(() => calls().at(-1))
      .toMatchObject({ action: "enable", memory: true, maintenance: true });
  });

  it("offers paid Fast only on capable models and verifies the selected memory preference", async () => {
    await using _fixture = await setup(off);
    await button("Set up").click();
    await page.getByRole("switch", { name: "Chat memory" }).click();
    await button("Customize").click();
    const speed = page.getByRole("combobox", { name: "Response speed" });
    await expect.element(speed).toHaveTextContent("Balanced");
    await page.getByRole("combobox", { name: "Agent" }).click();
    await page.getByRole("option", { name: "Claude" }).click();
    await speed.click();
    expect(page.getByRole("option", { name: "Fast" }).elements()).toHaveLength(0);
    await page.getByRole("option", { name: "Use agent defaults" }).click();
    await page.getByRole("combobox", { name: "Agent" }).click();
    await page.getByRole("option", { name: "Codex" }).click();
    await speed.click();
    await page.getByRole("option", { name: "Fast" }).click();
    await expect.element(page.getByText("Fast mode may use more credits.")).toBeVisible();
    await button("Send verification code").click();
    await expect.element(firstDigit()).toHaveFocus();
    pasteCode("482913");
    await expect
      .poll(() => calls().at(-1))
      .toMatchObject({ action: "enable", memory: false, assistant: { speed: "fast" } });
  });

  it("lets you type, correct and paste a six-digit code before confirming", async () => {
    await using _fixture = await setup(off);
    await button("Set up").click();
    await button("Customize").click();
    await button("Message Yourself").click();
    await button("Send verification code").click();
    await expect.element(firstDigit()).toHaveFocus();
    const slots = page.getByRole("textbox", { name: /Verification code/ }).elements();
    expect(slots).toHaveLength(6);
    await expect.element(firstDigit()).toHaveAttribute("autocomplete", "one-time-code");
    await userEvent.keyboard("0a23{Backspace}4{Enter}");
    expect(slots.map((slot) => (slot as HTMLInputElement).value).join("")).toBe("024");
    expect(document.activeElement).toBe(slots[3]);
    await expect.element(button("Turn on")).toBeDisabled();
    await button("Send a new code").click();
    await expect.element(firstDigit()).toHaveFocus();
    await expect.element(firstDigit()).toHaveValue("");
    await userEvent.keyboard("99");
    pasteCode(
      "✦ *Scient*\nEnter 083215 in Scient to enable this conversation. This code expires in five minutes.",
    );
    await expect.poll(() => calls().filter((i) => i.action === "enable").length).toBe(1);
    await expect
      .element(page.getByRole("switch", { name: "Talk to Scient" }))
      .toHaveAttribute("aria-checked", "true");
    expect(calls().at(-1)).toMatchObject({ action: "enable", code: "083215" });
  });

  it("refocuses after rejection and ignores timestamps when pasting WhatsApp messages", async () => {
    await using _fixture = await setup(off, (input) =>
      input.action === "enable" && input.code === "111111"
        ? { _tag: "Failure", cause: new WhatsAppError({ message: "Incorrect code." }) }
        : undefined,
    );
    await button("Set up").click();
    await button("Customize").click();
    await button("Message Yourself").click();
    await button("Send verification code").click();
    await firstDigit().fill("111111");
    await expect.poll(() => calls().at(-1)?.action).toBe("enable");
    await expect.element(page.getByText("Incorrect code.")).toBeVisible();
    await expect.element(firstDigit()).toHaveFocus();
    await expect.element(firstDigit()).toHaveValue("");
    pasteCode("111111 222222");
    await expect.element(button("Turn on")).toBeDisabled();
    pasteCode(
      "[10:31, 13/12/2026] Me: ✦ *Scient*\nEnter 083215 in Scient to enable this conversation.",
    );
    await expect.poll(() => calls().at(-1)?.action).toBe("enable");
    expect(calls().at(-1)).toMatchObject({ action: "enable", code: "083215" });
  });

  it("saves without a code once the number was verified", async () => {
    await using _ = await setup({ ...on, verified: true });
    await button("Change").click();
    await button("Use another chat").click();
    await button("Save changes").click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(calls().map((c) => c.action)).toEqual(["inspect", "setup", "enable"]);
    expect(calls().at(-1)).toMatchObject({ chat: "self", threadId: "thread-b", notify: true });
    expect(calls().at(-1)).not.toHaveProperty("code");
  });

  it("changes a chat's thread and settings at once, each only when chosen", async () => {
    await using _ = await setup(on);
    await button("Settings for Lab").click();
    const dialog = page.getByRole("dialog");
    await expect.element(dialog.getByText("Survival analysis")).toBeVisible();
    await dialog.getByRole("button", { name: "Change" }).click();
    await page.getByRole("searchbox").fill("Draft");
    await dialog.getByText("Draft the methods").click();
    expect(calls().at(-1)).toEqual({ action: "connect", chat: "lab@g.us", threadId: "thread-b" });
    await expect.element(button("Disconnect")).toBeVisible();
    await page.getByRole("combobox", { name: "Scient answers" }).click();
    await page.getByRole("option", { name: "When it can help" }).click();
    expect(calls().at(-1)).toEqual({ action: "chat", chat: "lab@g.us", answers: "helpful" });
    // Choosing people changes nothing until someone is chosen.
    await page.getByRole("combobox", { name: "Who can ask" }).click();
    await page.getByRole("option", { name: "People you choose" }).click();
    expect(calls().at(-1)).toEqual({ action: "people", chat: "lab@g.us" });
    await dialog.getByText("Dana").click();
    expect(calls().at(-1)).toEqual({
      action: "chat",
      chat: "lab@g.us",
      people: [{ jid: "1@lid", name: "Dana" }],
    });
    // From everyone straight to some: the list shows, and nothing changes until a pick.
    await page.getByRole("combobox", { name: "Who can ask" }).click();
    await page.getByRole("option", { name: "Everyone in this chat" }).click();
    await page.getByRole("combobox", { name: "Who can ask" }).click();
    await page.getByRole("option", { name: "People you choose" }).click();
    await dialog.getByText("Dana").click();
    expect(calls().at(-1)).toMatchObject({ people: [{ name: "Dana" }] });
    await button("Done").click();
    await expect
      .element(section().getByText(/Paper.*Answers when it can help.*2 people can ask/))
      .toBeVisible();
  });

  it("connects any chat to a thread in any project", async () => {
    await using _ = await setup(on);
    await button("Connect a chat").click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Lab" }).click();
    await dialog.getByText("Draft the methods").click();
    await expect.element(dialog).not.toBeInTheDocument();
    expect(calls().at(-1)).toEqual({ action: "connect", chat: "lab@g.us", threadId: "thread-b" });
  });

  it("defaults to a dedicated assistant and verifies before creating anything", async () => {
    await using _fixture = await setup(off);
    await expect.element(button("Set up")).toBeVisible();
    expect(calls()).toEqual([{ action: "inspect" }]);
    await button("Set up").click();
    await button("Customize").click();
    await button("Message Yourself").click();
    await expect.element(page.getByText("New WhatsApp assistant")).toBeVisible();
    await expect.element(page.getByText(/With Full access/)).toBeVisible();
    expect(calls()).toEqual([{ action: "inspect" }, { action: "setup" }]);
    expect(page.getByRole("checkbox").elements()).toHaveLength(0);
    await page.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "Cohort study" }).click();
    await page.getByRole("combobox", { name: "Agent" }).click();
    await page.getByRole("option", { name: "Claude" }).click();
    await expect
      .element(page.getByRole("switch", { name: "Notifications" }))
      .toHaveAttribute("aria-checked", "true");
    await button("Send verification code").click();
    expect(calls().at(-1)).toEqual({
      action: "test",
      chat: "self",
      anywhere: true,
    });
    await expect.element(button("Turn on")).toBeDisabled();
    await expect.element(page.getByText(/The last digit turns on/)).toBeVisible();
    pasteCode(" 482913 ");
    await expect.poll(() => calls().at(-1)?.action).toBe("enable");
    expect(calls().at(-1)).toEqual({
      action: "enable",
      chat: "self",
      anywhere: true,
      code: "482913",
      notify: true,
      assistant: {
        projectId: "cohort",
        agentId: "claude",
        model: "Opus",
        runtimeMode: "full-access",
      },
      memory: true,
      maintenance: false,
    });
    await expect
      .element(page.getByRole("switch", { name: "Talk to Scient" }))
      .toHaveAttribute("aria-checked", "true");
  });

  it("searches every project in bounded pages and starts from an existing thread", async () => {
    await using _fixture = await setup(off, (input) =>
      input.action === "search" && !input.query
        ? {
            ...off,
            threads: Array.from({ length: 10 }, (_, i) => ({
              ...threads[0]!,
              id: String(i + input.offset),
              title: "Study " + (i + input.offset),
            })),
            more: input.offset < 9990,
          }
        : undefined,
    );
    await button("Set up").click();
    await button("Customize").click();
    await button("Message Yourself").click();
    await button("Use an existing thread").click();
    await expect.element(page.getByText("Study 9", { exact: true })).toBeVisible();
    expect(page.getByText(/^Study \d+$/).elements()).toHaveLength(10);
    await button("Next").click();
    await expect.element(page.getByText("Study 19", { exact: true })).toBeVisible();
    await page.getByRole("searchbox").fill("Survival");
    await page.getByText("Survival analysis").click();
    expect(calls().at(-1)).toEqual({ action: "search", offset: 0, query: "Survival" });
    await page.getByRole("switch", { name: "Notifications" }).click();
    await button("Send verification code").click();
    await firstDigit().fill("482913");
    await expect.poll(() => calls().at(-1)?.action).toBe("enable");
    expect(calls().at(-1)).toEqual({
      action: "enable",
      chat: "self",
      anywhere: true,
      code: "482913",
      notify: false,
      memory: true,
      maintenance: false,
      threadId: "thread-a",
    });
    await page.getByText("How to use Scient on WhatsApp").click();
    await expect.element(page.getByRole("dialog").getByText("@scient /connect")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("defaults to a new verified group, keeps anywhere separate and only creates on confirmation", async () => {
    await using _fixture = await setup(off);
    await button("Set up").click();
    await button("Customize").click();
    await expect.element(button("New Scient group")).toHaveAttribute("aria-pressed", "true");
    const toggle = page.getByRole("switch", { name: "@scient anywhere" });
    await expect.element(toggle).toHaveAttribute("aria-checked", "true");
    await button("Send verification code").click();
    expect(calls()).toEqual([
      { action: "inspect" },
      { action: "setup" },
      { action: "test", chat: "new", anywhere: true },
    ]);
    await expect.element(page.getByText(/The last digit creates/)).toBeVisible();
    await expect.element(button("Create group and turn on")).toBeDisabled();
    await firstDigit().fill("482913");
    await expect.poll(() => calls().at(-1)?.action).toBe("enable");
    expect(calls().at(-1)).toMatchObject({
      action: "enable",
      chat: "new",
      anywhere: true,
    });
    await expect.element(section().getByText(/WhatsApp assistant/)).toBeVisible();
    await expect.element(toggle).toHaveAttribute("aria-checked", "true");
    // On the page the switches apply at once.
    await toggle.click();
    expect(calls().at(-1)).toEqual({ action: "settings", anywhere: false });
    await expect.element(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    expect(calls().at(-1)).toEqual({ action: "settings", anywhere: true });
  });
  it("discovers groups only on demand and requires a fresh code when changing chat", async () => {
    await using _fixture = await setup(off);
    await button("Set up").click();
    await button("Customize").click();
    await button("Message Yourself").click();
    await button("Send verification code").click();
    await button("Back").click();
    expect(calls().some((i) => i.action === "groups")).toBe(false);
    await button("Use an existing solo group").click();
    await button("Scient notes").click();
    expect(calls().at(-1)).toEqual({ action: "groups" });
    await expect.element(page.getByText(/Every new message/)).toBeVisible();
    await button("Send verification code").click();
    expect(calls().at(-1)).toEqual({
      action: "test",
      chat: "120363000000000001@g.us",
      anywhere: true,
    });
    await expect.element(button("Turn on")).toBeDisabled();
  });

  it("sets up with no projects, hides internal model IDs and submits typed digits once", async () => {
    const model = "scient_01234/long%2Fmodel";
    await using _fixture = await setup(off, (input) =>
      input.action === "setup"
        ? { ...off, projects: [], agents: [{ id: "scient_01234", name: "Scient", model }] }
        : undefined,
    );
    await button("Set up").click();
    await expect.element(page.getByText(/WhatsApp project · Scient · Full access/)).toBeVisible();
    expect(page.getByRole("combobox").elements()).toHaveLength(0);
    await button("Continue").click();
    await expect.element(firstDigit()).toHaveFocus();
    expect(document.body.textContent).not.toContain("scient_01234");
    await userEvent.keyboard("01234");
    expect(calls().at(-1)?.action).toBe("test");
    await userEvent.keyboard("5");
    await expect.poll(() => calls().at(-1)?.action).toBe("enable");
    expect(calls().filter((i) => i.action === "enable")).toEqual([
      {
        action: "enable",
        chat: "new",
        anywhere: true,
        code: "012345",
        notify: true,
        memory: true,
        maintenance: false,
        assistant: {
          projectId: null,
          speed: "balanced",
          agentId: "scient_01234",
          model,
          runtimeMode: "full-access",
        },
      },
    ]);
  });

  it("offers the previous assistant on relink and submits its reviewed permissions", async () => {
    await using _fixture = await setup(off, (input) =>
      input.action === "setup"
        ? {
            ...off,
            ...options,
            suggestedThreadId: ThreadId.make("thread-a"),
            threads: [threads[0]],
          }
        : undefined,
    );
    await button("Set up").click();
    await expect.element(page.getByText("Survival analysis")).toBeVisible();
    await button("Continue").click();
    await expect.element(firstDigit()).toHaveFocus();
    pasteCode("482913");
    await expect.poll(() => calls().at(-1)?.action).toBe("enable");
    expect(calls().at(-1)).toMatchObject({ threadId: "thread-a" });
    expect(calls().at(-1)).not.toHaveProperty("assistant");
  });

  it("offers existing threads if no agent supports Full access", async () => {
    await using _fixture = await setup(off, (input) =>
      input.action === "setup" ? { ...off, projects: options.projects, agents: [] } : undefined,
    );
    await button("Set up").click();
    await expect.element(page.getByText(/Choose an agent that supports/)).toBeVisible();
    await expect.element(button("Use an existing thread")).toBeEnabled();
    await expect.element(button("Send verification code")).toBeDisabled();
  });

  it("tells new setups where answers appear and lets them turn off @scient anywhere first", async () => {
    await using _fixture = await setup(off);
    await button("Set up").click();
    const anywhere = page.getByRole("dialog").getByRole("switch", { name: "@scient anywhere" });
    await expect.element(anywhere).toHaveAttribute("aria-checked", "true");
    await expect
      .element(page.getByRole("dialog").getByText(/Scient answers there from your number/))
      .toBeVisible();
    await expect.element(page.getByRole("dialog").getByText(/within 3 minutes/)).toBeVisible();
    await anywhere.click();
    await button("Continue").click();
    expect(calls().at(-1)).toEqual({
      action: "test",
      chat: "new",
    });
    pasteCode("482913");
    await expect.poll(() => calls().at(-1)?.action).toBe("enable");
    expect(calls().at(-1)).not.toHaveProperty("anywhere");
    await expect.element(section().getByText(/Solo group/)).not.toBeInTheDocument();
    await expect
      .element(section().getByRole("switch", { name: "Answer where you ask" }))
      .not.toBeInTheDocument();
    await page.getByText("How to use Scient on WhatsApp").click();
    const guide = page.getByRole("dialog");
    await expect.element(guide.getByText(/If you add people, they see answers/)).toBeVisible();
    await expect.element(guide.getByText(/Notifications bring scheduled results/)).toBeVisible();
    await expect.element(guide.getByText(/Keep the group private/)).not.toBeInTheDocument();
  });
  it("reports real server warnings and keeps the on state after a failed disable", async () => {
    await using _fixture = await setup(
      { ...on, problem: "A chosen thread was archived." },
      (input) =>
        input.action === "disable"
          ? { _tag: "Failure", cause: new WhatsAppError({ message: "WhatsApp is offline." }) }
          : undefined,
    );
    await expect.element(section().getByText("A chosen thread was archived.")).toBeVisible();
    await page.getByRole("switch", { name: "Talk to Scient" }).click();
    await expect.element(section().getByText("WhatsApp is offline.")).toBeVisible();
    await expect
      .element(section().getByRole("switch", { name: "Talk to Scient" }))
      .toHaveAttribute("aria-checked", "true");
  });
});
