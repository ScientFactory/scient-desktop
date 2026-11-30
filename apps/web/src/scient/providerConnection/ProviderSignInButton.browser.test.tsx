import "~/index.css";

import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ModelPickerOverlayContext, useModelPickerOverlay } from "./ModelPickerOverlayContext";
import { ProviderSignInButton } from "./ProviderSignInButton";
import type { ProviderLifecycleController } from "./useProviderLifecycleController";

const controller = vi.hoisted((): ProviderLifecycleController => ({
  startConnection: vi.fn(),
  cancelConnection: vi.fn(),
  submitAuthorizationCode: vi.fn(),
  disconnect: vi.fn(),
  signInKey: {
    environmentId: "environment-test",
    instanceId: "droid",
  } as ProviderLifecycleController["signInKey"],
  openAuthorizationPage: vi.fn(),
  planRuntime: vi.fn(),
  startRuntime: vi.fn(),
  cancelRuntime: vi.fn(),
  updateExternalRuntime: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("./useProviderLifecycleController", () => ({
  useProviderLifecycleController: () => controller,
}));
vi.mock("../../components/settings/CustomModelsPanel", () => ({
  CustomModelsContent: () => <p>Custom models form</p>,
}));

const DROID: ServerProvider = {
  instanceId: ProviderInstanceId.make("droid"),
  driver: ProviderDriverKind.make("droid"),
  displayName: "Droid",
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "warning",
  auth: { status: "unauthenticated", required: true },
  checkedAt: "2026-11-29T00:00:00Z",
  models: [],
  slashCommands: [],
  skills: [],
  connection: { methods: ["droid_device_pairing"], canDisconnect: false, operation: null },
};

/** Tracks the open card, as the model selector and the composer's setup note do. */
function Owner() {
  const { context } = useModelPickerOverlay(true);
  return (
    <ModelPickerOverlayContext value={context}>
      <p>Open card: {context.instanceId ?? "none"}</p>
      <ProviderSignInButton
        displayName="Droid"
        environmentId={EnvironmentId.make("environment-test")}
        provider={DROID}
      />
    </ModelPickerOverlayContext>
  );
}

const button = page.getByRole("button", { name: "Sign in to Droid" });
const card = page.getByRole("dialog", { name: "Droid" });

it("opens the provider's sign-in, and gives focus back on close", async () => {
  await using _screen = await render(<Owner />);
  await button.click();
  await expect.element(card.getByText("Sign in with Factory", { exact: true })).toBeVisible();
  await expect.element(page.getByText("Open card: droid")).toBeInTheDocument();

  await userEvent.keyboard("{Escape}");
  await expect.element(card).not.toBeInTheDocument();
  await expect.element(page.getByText("Open card: none")).toBeInTheDocument();
  await expect.element(button).toHaveFocus();
});

it("stays open for its owner after a dialog inside it closes", async () => {
  await using _screen = await render(<Owner />);
  await button.click();
  await card.getByRole("button", { name: "Connect models" }).click();
  const customModels = page.getByText("Custom models form");
  await expect.element(customModels).toBeVisible();

  await userEvent.keyboard("{Escape}");
  await expect.element(customModels).not.toBeInTheDocument();
  await expect.element(card).toBeVisible();
  await expect.element(page.getByText("Open card: droid")).toBeInTheDocument();
});
