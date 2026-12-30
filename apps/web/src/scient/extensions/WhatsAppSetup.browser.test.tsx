import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppLinkState, WhatsAppStatus } from "@t3tools/contracts/scient/whatsapp";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import "~/index.css";

const mocks = vi.hoisted(() => ({
  startLink: vi.fn(),
  cancelLink: vi.fn(),
  unlinkWhatsApp: vi.fn(),
  talk: vi.fn(),
}));

const environmentId = EnvironmentId.make("whatsapp-test");
const localTarget = new PrimaryConnectionTarget({
  environmentId,
  label: "My computer",
  httpBaseUrl: "http://127.0.0.1:3000/",
  wsBaseUrl: "ws://127.0.0.1:3000/",
});

vi.mock("./ExtensionsPage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./ExtensionsPage")>()),
  MutedLine: ({ children }: { readonly children: ReactNode }) => <p>{children}</p>,
  useExtensionsEnvironment: () => ({ environmentId, canWrite: true }),
}));
vi.mock("../../state/environments", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../state/environments")>()),
  useEnvironmentHttpBaseUrl: () => localTarget.httpBaseUrl,
  useEnvironment: () => ({ label: localTarget.label, entry: { target: localTarget } }),
}));

const statusAtom = Atom.make<WhatsAppStatus | null>(null).pipe(Atom.keepAlive);
const scientAtom = Atom.make<WhatsAppStatus | null>(null).pipe(Atom.keepAlive);

vi.mock("./whatsAppState", async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  const { Atom } = await import("effect/reactivity");
  const { promiseCommandRun } = await import("../../../test/promiseCommandRun");
  const permission = Atom.make(true);
  const command = (label: string, submit: (target: unknown) => unknown) => ({
    label,
    permissionAtom: () => permission,
    run: promiseCommandRun((_registry: unknown, target: unknown) => submit(target)),
  });
  return {
    useWhatsAppStatus: (_environment: unknown, account?: "scient") => ({
      status: useAtomValue(account ? scientAtom : statusAtom),
      error: null,
    }),
    startWhatsAppLink: command("start-link", mocks.startLink),
    cancelWhatsAppLink: command("cancel-link", mocks.cancelLink),
    unlinkWhatsApp: command("unlink", mocks.unlinkWhatsApp),
  };
});

vi.mock("./whatsAppTalkState", async () => {
  const { Atom } = await import("effect/reactivity");
  const { promiseCommandRun } = await import("../../../test/promiseCommandRun");
  const permission = Atom.make(true);
  return {
    whatsAppTalk: {
      label: "talk",
      permissionAtom: () => permission,
      run: promiseCommandRun((_registry: unknown, target: unknown) => mocks.talk(target)),
    },
  };
});

import { ACCOUNT_SERVICES } from "./accountServices";
import { WhatsAppDetail } from "./WhatsAppSetup";

const whatsapp = ACCOUNT_SERVICES.find((service) => service.id === "whatsapp")!;

const deviceName = "My Computer";
const account = "+15550101000";
const linked = { _tag: "Linked", account, connection: "connected" } as const;
const target = { environmentId, input: {} };
const button = (name: string) => page.getByRole("button", { name, exact: true });

async function setup(initial: WhatsAppLinkState = { _tag: "Unlinked" }) {
  for (const command of [mocks.startLink, mocks.cancelLink, mocks.unlinkWhatsApp, mocks.talk])
    command.mockReset();
  mocks.talk.mockResolvedValue({
    enabled: false,
    threadIds: [],
    notify: false,
    threads: [],
    chats: [{ id: "self", name: "Message yourself" }],
  });

  const stack = new AsyncDisposableStack();
  const registry = AtomRegistry.make();
  stack.defer(() => registry.dispose());
  const update = (state: WhatsAppLinkState) =>
    act(() => registry.set(statusAtom, { state, deviceName, platformSupported: true }));
  const updateNumber = (state: WhatsAppLinkState) =>
    act(() => registry.set(scientAtom, { state, deviceName, platformSupported: true }));
  try {
    await update(initial);
    const screen = stack.use(
      await render(
        <RegistryContext value={registry}>
          <WhatsAppDetail service={whatsapp} />
        </RegistryContext>,
        { router: "/settings/extensions/item/account/whatsapp" },
      ),
    );
    return { screen, update, updateNumber, [Symbol.asyncDispose]: () => stack.disposeAsync() };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

describe("WhatsApp setup", () => {
  it("goes from Link straight to the code, and shows nothing else meanwhile", async () => {
    await using fixture = await setup();
    await fixture.updateNumber({ _tag: "Unlinked" });
    const second = page.getByRole("region", { name: "Scient's own number" });
    await expect.element(second).toBeVisible();
    expect(page.getByRole("region", { name: "Talk to Scient" }).query()).toBeNull();
    await button("Link").click();
    expect(mocks.startLink).toHaveBeenCalledExactlyOnceWith(target);
    await fixture.update({ _tag: "AwaitingScan", qr: "code", issuedAt: 0 });
    await expect.element(page.getByRole("img", { name: "WhatsApp code" })).toBeInTheDocument();
    await expect.element(second).not.toBeInTheDocument();
    await button("Cancel").click();
    expect(mocks.cancelLink).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("goes on to the Talk setup after linking, and not when the page opens linked", async () => {
    await using fixture = await setup({ _tag: "Syncing", messagesSynced: 0 });
    await fixture.update(linked);
    const dialog = page.getByRole("dialog", { name: "Talk to Scient" });
    await expect.element(dialog).toBeVisible();
    expect(mocks.talk).toHaveBeenCalledWith({ environmentId, input: { action: "setup" } });
  });

  it("shows the linked account and confirms before unlinking", async () => {
    await using fixture = await setup(linked);
    await expect.element(fixture.screen.getByText(`Linked to ${account}`)).toBeVisible();
    await expect.element(button("Set up")).toBeVisible();
    expect(mocks.talk).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { action: "inspect" },
    });
    await button("Unlink").click();
    const confirm = page.getByRole("alertdialog", { name: "Unlink WhatsApp?" });
    await expect.element(confirm).toBeVisible();
    expect(mocks.unlinkWhatsApp).not.toHaveBeenCalled();

    await confirm.getByRole("button", { name: "Unlink", exact: true }).click();
    expect(mocks.unlinkWhatsApp).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("gives Scient its own number and confirms whose it is", async () => {
    await using fixture = await setup(linked);
    await fixture.updateNumber({ _tag: "Unlinked" });
    const section = page.getByRole("region", { name: "Scient's own number" });
    await section.getByRole("button", { name: "Set up" }).click();
    expect(mocks.startLink).not.toHaveBeenCalled();
    await section.getByRole("button", { name: "Continue" }).click();
    const scient = { environmentId, input: { account: "scient" } };
    expect(mocks.startLink).toHaveBeenCalledExactlyOnceWith(scient);

    // While Scient proves the number itself, there is nothing to do.
    const off = { enabled: false, notify: false, threads: [], chats: [] };
    const account2 = { account: "+15550102000", on: false };
    mocks.talk.mockResolvedValue({ ...off, number: account2 });
    await fixture.updateNumber({ ...linked, account: account2.account });
    await expect.element(section.getByText("Connecting it to you…")).toBeVisible();
    const confirm = "https://wa.me/15550102000?text=Connect";
    mocks.talk.mockResolvedValue({
      ...off,
      number: { ...account2, confirm, problem: "same-number" },
    });
    await expect
      .element(section.getByRole("img", { name: "Confirm the number" }), { timeout: 5000 })
      .toBeInTheDocument();
    await expect.element(section.getByText(/That came from Scient's own account/)).toBeVisible();

    // The owner's message arrives: the page notices by itself.
    const number = { account: "+15550102000", on: true, owner: account };
    mocks.talk.mockResolvedValue({ ...off, enabled: true, number });
    const answer = section.getByRole("switch", { name: "Answer from this number" });
    await expect.element(answer, { timeout: 5000 }).toBeChecked();
    mocks.talk.mockResolvedValue({ ...off, enabled: true, number: { ...number, on: false } });
    await answer.click();
    expect(mocks.talk).toHaveBeenCalledWith({
      environmentId,
      input: { action: "number", on: false },
    });
    await expect.element(section.getByText("Scient answers from your number.")).toBeVisible();
  });
});
