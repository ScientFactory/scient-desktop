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
  const mine = () => page.getByRole("button", { name: /^From your number/ });
  const scients = () => page.getByRole("button", { name: /^From its own number/ });
  const code = () => page.getByRole("img", { name: "WhatsApp code" });

  it("offers both numbers as equals, and goes from the choice straight to its code", async () => {
    await using fixture = await setup();
    await fixture.updateNumber({ _tag: "Unlinked" });
    await expect.element(scients()).toBeVisible();
    expect(mocks.startLink).not.toHaveBeenCalled();
    await mine().click();
    expect(mocks.startLink).toHaveBeenCalledExactlyOnceWith(target);
    await expect.element(scients()).not.toBeInTheDocument();
    await fixture.update({ _tag: "AwaitingScan", qr: "code", issuedAt: 0 });
    await expect.element(code()).toBeInTheDocument();
    await button("Back").click();
    expect(mocks.cancelLink).toHaveBeenCalledExactlyOnceWith(target);
    await fixture.update({ _tag: "Unlinked" });
    await scients().click();
    expect(mocks.startLink).toHaveBeenLastCalledWith({
      environmentId,
      input: { account: "scient" },
    });
  });

  it("replaces an expired code while its card is open, and not after Back", async () => {
    await using fixture = await setup();
    await fixture.updateNumber({ _tag: "Unlinked" });
    const expired = { _tag: "Failed", reason: "scan-timed-out", message: "expired" } as const;
    await mine().click();
    await fixture.update({ _tag: "AwaitingScan", qr: "code", issuedAt: 0 });
    await fixture.update(expired);
    await expect.poll(() => mocks.startLink.mock.calls.length).toBe(2);
    await expect.element(mine()).not.toBeInTheDocument();
    await fixture.update({ _tag: "AwaitingScan", qr: "code 2", issuedAt: 0 });
    await button("Back").click();
    await fixture.update(expired);
    await expect.element(page.getByText("The code expired.")).toBeVisible();
    await expect.element(mine()).toBeEnabled();
    expect(mocks.startLink).toHaveBeenCalledTimes(2);
  });

  it("asks once more after a hiccup, then says it failed", async () => {
    await using fixture = await setup();
    await fixture.updateNumber({ _tag: "Unlinked" });
    const failed = () => ({ _tag: "Failed", reason: "failed", message: "Try again." }) as const;
    await mine().click();
    await fixture.update({ _tag: "Installing" });
    await fixture.update(failed());
    await expect.element(page.getByText("Getting WhatsApp ready…")).toBeVisible();
    await expect.poll(() => mocks.startLink.mock.calls.length).toBe(2);
    await fixture.update(failed());
    await expect.element(page.getByText("Try again.")).toBeVisible();
    await expect.element(mine()).toBeEnabled();
    expect(mocks.startLink).toHaveBeenCalledTimes(2);
  });

  it("does not ask again after a scan that failed", async () => {
    await using fixture = await setup();
    await fixture.updateNumber({ _tag: "Unlinked" });
    await mine().click();
    await fixture.update({ _tag: "AwaitingScan", qr: "code", issuedAt: 0 });
    await fixture.update({ _tag: "Syncing", messagesSynced: 0 });
    await fixture.update({ _tag: "Failed", reason: "failed", message: "Try again." });
    await expect.element(page.getByText("Try again.")).toBeVisible();
    await expect.element(mine()).toBeEnabled();
    expect(mocks.startLink).toHaveBeenCalledOnce();
  });

  it("says what linking your number allows, then shows Talk without a setup", async () => {
    await using fixture = await setup({ _tag: "AwaitingScan", qr: "code", issuedAt: 0 });
    await expect.element(page.getByText(/with full access to this computer/)).toBeVisible();
    await fixture.update({ _tag: "Syncing", messagesSynced: 0 });
    await fixture.update(linked);
    await expect
      .element(page.getByRole("region", { name: "Talk to Scient" }).getByRole("switch"))
      .toBeVisible();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.talk).toHaveBeenCalledExactlyOnceWith({
      environmentId,
      input: { action: "inspect" },
    });
  });

  it("looks again when yours joins Scient's number", async () => {
    await using fixture = await setup();
    const inspected = {
      ...(await mocks.talk()),
      enabled: true,
      chat: "self",
      number: { account: "+15550102000", owner: account },
    };
    mocks.talk.mockReset();
    mocks.talk.mockResolvedValue(inspected);
    await fixture.updateNumber({ ...linked, account: "+15550102000" });
    await expect.element(page.getByText(/no tag needed/)).toBeVisible();
    await expect.element(page.getByText(/Tag Scient in any group it's in/)).toBeVisible();
    await button("Add your number").click();
    await fixture.update({ _tag: "AwaitingScan", qr: "code", issuedAt: 0 });
    await expect.element(code()).toBeInTheDocument();
    await fixture.update(linked);
    await expect.element(page.getByText(/and from yours elsewhere\. Reply/)).toBeVisible();
  });

  it("shows the linked account and confirms before unlinking", async () => {
    await using fixture = await setup(linked);
    await expect.element(fixture.screen.getByText("+1-5550101000")).toBeVisible();
    await expect.element(page.getByRole("switch", { name: "Talk to Scient" })).toBeVisible();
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
    const section = page.getByRole("region", { name: "Numbers" });
    await section.getByRole("button", { name: "Add Scient's own number" }).click();
    const scient = { environmentId, input: { account: "scient" } };
    expect(mocks.startLink).toHaveBeenCalledExactlyOnceWith(scient);
    // Scient may confirm the number itself, so this is the last step before Talk turns on.
    await fixture.updateNumber({ _tag: "AwaitingScan", qr: "code", issuedAt: 0 });
    await expect.element(section.getByText(/with full access to this computer/)).toBeVisible();

    // While Scient proves the number itself, there is nothing to do.
    const off = { enabled: false, notify: false, threads: [], chats: [] };
    const account2 = { account: "+15550102000" };
    mocks.talk.mockResolvedValue({ ...off, number: account2 });
    await fixture.updateNumber({ ...linked, account: account2.account });
    await expect.element(section.getByText("Connecting it to you…")).toBeVisible();
    const confirm = "https://wa.me/15550102000?text=K7P4QM";
    mocks.talk.mockResolvedValue({
      ...off,
      number: { ...account2, confirm, problem: "same-number" },
    });
    await expect
      .element(section.getByRole("img", { name: "Confirm the number" }), { timeout: 5000 })
      .toBeInTheDocument();
    await expect.element(section.getByText(/That came from Scient's own account/)).toBeVisible();
    // The same code and where to send it, for whoever would rather not scan.
    await expect.element(section.getByText("K7P4QM", { exact: true })).toBeVisible();
    await expect.element(section.getByRole("button", { name: "Copy code" })).toBeVisible();
    await expect.element(section.getByRole("button", { name: "Copy number" })).toBeVisible();
    await expect.element(section.getByText("+1-5550102000").last()).toBeVisible();

    // The owner's message arrives: the page notices by itself.
    const number = { account: "+15550102000", owner: account };
    mocks.talk.mockResolvedValue({ ...off, enabled: true, number });
    // Talk came on with it, so there is nothing to set up.
    await expect
      .element(page.getByRole("switch", { name: "Talk to Scient" }), { timeout: 5000 })
      .toBeChecked();
    await expect.element(section.getByText("K7P4QM")).not.toBeInTheDocument();
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
  });
});
