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
    useWhatsAppStatus: () => ({ status: useAtomValue(statusAtom), error: null }),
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
    return { screen, update, [Symbol.asyncDispose]: () => stack.disposeAsync() };
  } catch (error) {
    await stack.disposeAsync();
    throw error;
  }
}

describe("WhatsApp setup", () => {
  it("starts linking only after the person confirms the risks", async () => {
    await using _fixture = await setup();
    expect(page.getByRole("region", { name: "Talk to Scient" }).query()).toBeNull();
    await button("Link").click();
    const warning = page.getByRole("dialog", { name: "Before you link" });
    await expect.element(warning).toBeVisible();
    await expect.element(warning.getByText(/temporarily restricted/)).toBeVisible();
    expect(mocks.startLink).not.toHaveBeenCalled();

    await warning.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect.element(warning).not.toBeInTheDocument();
    expect(mocks.startLink).not.toHaveBeenCalled();

    await button("Link").click();
    await warning.getByRole("button", { name: "Link WhatsApp", exact: true }).click();
    expect(mocks.startLink).toHaveBeenCalledExactlyOnceWith(target);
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
});
