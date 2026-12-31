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
import { page } from "vite-plus/test/browser";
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

const talkSwitch = () => section().getByRole("switch", { name: "Talk to Scient" });
const openMove = async () => {
  await button("Change").click();
  await button("Use another chat").click();
};

describe("Talk to Scient", () => {
  it("is one switch: on with the usual settings, and off", async () => {
    await using _ = await setup(off, (input) => (input.action === "start" ? on : undefined));
    await expect.element(talkSwitch()).not.toBeChecked();
    await expect.element(section().getByText(/with full access to this computer/)).toBeVisible();
    await talkSwitch().click();
    await expect.element(talkSwitch()).toBeChecked();
    await expect.element(section().getByText("Message Yourself")).toBeVisible();
    expect(calls()).toEqual([{ action: "inspect" }, { action: "start" }]);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });

  it("stays off and says why when it can't turn on", async () => {
    await using _ = await setup(off, (input) =>
      input.action === "start"
        ? { _tag: "Failure", cause: new WhatsAppError({ message: "Connect an agent first." }) }
        : undefined,
    );
    await talkSwitch().click();
    await expect.element(section().getByText("Connect an agent first.")).toBeVisible();
    await expect.element(talkSwitch()).not.toBeChecked();
  });

  it("shows itself turning on after a new link, without anyone asking", async () => {
    let asked = 0;
    await using _ = await setup(off, (input) =>
      input.action !== "inspect" ? undefined : ++asked < 2 ? { ...off, starting: true } : on,
    );
    await expect.element(section().getByText("Turning on…")).toBeVisible();
    await expect.element(talkSwitch()).not.toBeInTheDocument();
    await expect.element(talkSwitch(), { timeout: 5000 }).toBeChecked();
    expect(calls().every((c) => c.action === "inspect")).toBe(true);
  });

  it("moves the Scient chat to a new group and keeps the other settings", async () => {
    await using _ = await setup({ ...on, anywhere: true, memory: true });
    await openMove();
    await button("New Scient group").click();
    await button("Save changes").click();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(calls()).toEqual([
      { action: "inspect" },
      { action: "setup" },
      {
        action: "enable",
        chat: "new",
        threadId: "thread-b",
        anywhere: true,
        notify: true,
        memory: true,
        maintenance: false,
      },
    ]);
    // On the page the switches apply at once.
    await page.getByRole("switch", { name: "@scient anywhere" }).click();
    expect(calls().at(-1)).toEqual({ action: "settings", anywhere: false });
    await page.getByText("How to use Scient on WhatsApp").click();
    const guide = page.getByRole("dialog");
    await expect.element(guide.getByText(/If you add people, they see answers/)).toBeVisible();
    await expect.element(guide.getByText("@scient /connect")).toBeVisible();
  });

  it("finds groups only when asked", async () => {
    await using _ = await setup(on);
    await openMove();
    expect(calls().some((i) => i.action === "groups")).toBe(false);
    await button("Use an existing solo group").click();
    await button("Scient notes").click();
    expect(calls().at(-1)).toEqual({ action: "groups" });
    await expect.element(page.getByText(/Every new message/)).toBeVisible();
    await button("Save changes").click();
    expect(calls().at(-1)).toMatchObject({ action: "enable", chat: "120363000000000001@g.us" });
  });

  it("creates another assistant, with paid Fast only on capable models", async () => {
    await using _ = await setup(on);
    await openMove();
    await button("Create a new assistant").click();
    await page.getByRole("combobox", { name: "Project" }).click();
    await page.getByRole("option", { name: "WhatsApp" }).click();
    await page.getByRole("combobox", { name: "Agent" }).click();
    await page.getByRole("option", { name: "Claude" }).click();
    const speed = page.getByRole("combobox", { name: "Response speed" });
    await speed.click();
    expect(page.getByRole("option", { name: "Fast" }).elements()).toHaveLength(0);
    await page.getByRole("option", { name: "Use agent defaults" }).click();
    await page.getByRole("combobox", { name: "Agent" }).click();
    await page.getByRole("option", { name: "Codex" }).click();
    await speed.click();
    await page.getByRole("option", { name: "Fast" }).click();
    await expect.element(page.getByText("Fast mode may use more credits.")).toBeVisible();
    await expect.element(page.getByText(/With Full access/)).toBeVisible();
    await button("Save changes").click();
    expect(calls().at(-1)).toMatchObject({
      action: "enable",
      chat: "self",
      assistant: {
        projectId: null,
        speed: "fast",
        agentId: "codex",
        model: "gpt-6-luna",
        runtimeMode: "full-access",
      },
    });
    expect(calls().at(-1)).not.toHaveProperty("threadId");
  });

  it("searches every project's threads in bounded pages", async () => {
    await using _ = await setup(on, (input) =>
      input.action === "search" && !input.query
        ? {
            ...on,
            threads: Array.from({ length: 10 }, (_, i) => ({
              ...threads[0]!,
              id: String(i + input.offset),
              title: "Study " + (i + input.offset),
            })),
            more: input.offset < 9990,
          }
        : undefined,
    );
    await openMove();
    await page.getByRole("dialog").getByRole("button", { name: "Change", exact: true }).click();
    await expect.element(page.getByText("Study 9", { exact: true })).toBeVisible();
    expect(page.getByText(/^Study \d+$/).elements()).toHaveLength(10);
    await button("Next").click();
    await expect.element(page.getByText("Study 19", { exact: true })).toBeVisible();
    await page.getByRole("searchbox").fill("Survival");
    await page.getByText("Survival analysis").click();
    expect(calls().at(-1)).toEqual({ action: "search", offset: 0, query: "Survival" });
    await button("Save changes").click();
    expect(calls().at(-1)).toMatchObject({ action: "enable", threadId: "thread-a" });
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
