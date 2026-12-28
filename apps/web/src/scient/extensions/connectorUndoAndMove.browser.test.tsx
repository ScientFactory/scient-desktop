import "~/index.css";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  ConnectorId,
  type ConnectorSummary,
  type ConnectorTestResult,
  ExtensionsError,
} from "@t3tools/contracts/scient/extensions";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { ConnectorAccountKey } from "./ConnectorAccountKey";
import { EditHeadersDialog } from "./ConnectorHeaders";
import { ConnectorToolsSection } from "./ExtensionDetailPages";
import { useConnectorActions } from "./extensionActions";
import { removeConnector, testConnector, undoConnector, updateConnector } from "./extensionsState";

const state = vi.hoisted(() => ({
  toast: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  undo: vi.fn(),
  test: vi.fn(),
  canWrite: vi.fn(),
}));
vi.mock("./ExtensionsPage", async (importOriginal) => {
  const environment = {
    environmentId: "synthetic",
    canWrite: true,
    callbackOrigin: null,
    inventory: { removed: [] },
  };
  return {
    ...(await importOriginal<typeof import("./ExtensionsPage")>()),
    useExtensionsEnvironment: () => environment,
    useOptionalExtensionsEnvironment: () => environment,
  };
});
vi.mock("./extensionsState", async (importOriginal) => {
  const { Atom } = await import("effect/reactivity");
  const original = await importOriginal<typeof import("./extensionsState")>();
  return {
    ...original,
    actOnProviderPlugin: { ...original.actOnProviderPlugin, permissionAtom: () => Atom.make(true) },
  };
});
vi.mock("../../state/use-atom-command", () => ({
  useAtomCommand: (command: unknown) =>
    command === updateConnector
      ? state.update
      : command === removeConnector
        ? state.remove
        : command === undoConnector
          ? state.undo
          : command === testConnector
            ? state.test
            : vi.fn(),
}));
vi.mock("../../components/ui/toast", () => ({ toastManager: { add: state.toast } }));
vi.mock("../accounts/useAccounts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../accounts/useAccounts")>()),
  useAccounts: () => ({ data: { accounts: [], sameKeys: [] }, canWrite: state.canWrite() }),
}));

const ENVIRONMENT = EnvironmentId.make("synthetic");
const refusal = (message: string) =>
  AsyncResult.failure(Cause.fail(new ExtensionsError({ reason: "invalid-input", message })));

const linear = {
  connectorId: ConnectorId.make("con_linear0001"),
  displayName: "Linear",
  authRevision: 1,
  updatedAt: "2026-12-01T10:00:00.000Z",
  auth: { type: "oauth" },
} as unknown as ConnectorSummary;

function reset() {
  for (const mock of Object.values(state)) mock.mockReset();
}

it("leaves the stored address alone after Test finds a move, until Save new address", async () => {
  reset();
  const movedTo = "https://mcp.linear.example/mcp/";
  const moved: ConnectorTestResult = {
    connectorId: linear.connectorId,
    outcome: "unreachable",
    checkedAt: "2026-12-01T10:00:00.000Z",
    tools: [],
    movedTo,
  };
  state.test.mockResolvedValue({ _tag: "Success", value: moved });
  state.update.mockResolvedValue({ _tag: "Success", value: undefined });
  function Tools() {
    return <ConnectorToolsSection canTest actions={useConnectorActions(linear)} />;
  }
  await using screen = await render(<Tools />);
  await userEvent.click(screen.getByRole("button", { name: "See tools" }));
  await expect.element(screen.getByText(`Moved to ${movedTo}.`)).toBeVisible();
  expect(state.test).toHaveBeenCalledOnce();
  expect(state.update).not.toHaveBeenCalled();

  await userEvent.click(screen.getByRole("button", { name: "Save new address" }));
  await vi.waitFor(() => expect(state.update).toHaveBeenCalledOnce());
  expect(state.update.mock.calls[0]?.[0]).toMatchObject({
    input: { connectorId: linear.connectorId, url: movedTo },
  });
});

it("asks for a header key again after a refused save, and checks names before sending", async () => {
  reset();
  const onClose = vi.fn();
  const tenant = {
    ...linear,
    headers: [{ name: "x-tenant-key", secret: true }],
  } as unknown as ConnectorSummary;
  await using _screen = await render(
    <EditHeadersDialog environmentId={ENVIRONMENT} connector={tenant} onClose={onClose} />,
  );
  const key = page.getByLabelText("x-tenant-key value");
  const save = page.getByRole("button", { name: "Save" });
  await userEvent.fill(key, "new-tenant-key");
  await userEvent.click(page.getByRole("button", { name: "Add header" }));
  await userEvent.fill(page.getByLabelText("Header name").last(), "X Org");
  await userEvent.fill(page.getByLabelText("X Org value"), "acme");

  // A name the server would refuse stops here, so the typed key is still in the form.
  await userEvent.click(save);
  await expect
    .element(page.getByRole("alert"))
    .toHaveTextContent("Header names use letters, digits and dashes.");
  expect(state.update).not.toHaveBeenCalled();
  await expect.element(key).toHaveValue("new-tenant-key");

  const answer = Promise.withResolvers<unknown>();
  state.update.mockReturnValueOnce(answer.promise);
  await userEvent.fill(page.getByLabelText("Header name").last(), "Host");
  await userEvent.click(save);
  // The key left the form with the save, which is then refused. Saving now would keep the old
  // one, and so would spaces typed while the answer was on its way.
  await expect.element(key).toHaveValue("");
  await userEvent.fill(key, "  ");
  answer.resolve(refusal("Host can't be set here."));
  await expect.element(page.getByRole("alert")).toHaveTextContent("Host can't be set here.");
  await expect.element(key).toHaveAttribute("aria-invalid", "true");
  await expect.element(save).toBeDisabled();
  await userEvent.fill(key, "");
  await expect.element(key).toHaveAttribute("placeholder", "Enter the key again");
  await expect.element(save).toBeDisabled();

  state.update.mockResolvedValueOnce({ _tag: "Success", value: undefined });
  await userEvent.click(page.getByRole("button", { name: "Remove Host" }));
  await expect.element(save).toBeDisabled();
  await userEvent.fill(key, "new-tenant-key");
  await userEvent.click(save);
  await vi.waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  expect(state.update.mock.calls.map(([call]) => call.input.headers)).toEqual([
    [
      { name: "x-tenant-key", secret: true, value: "new-tenant-key" },
      { name: "Host", secret: false, value: "acme" },
    ],
    [{ name: "x-tenant-key", secret: true, value: "new-tenant-key" }],
  ]);
});

it("says why a typed connector key was refused, and takes none without write access", async () => {
  reset();
  const local = {
    ...linear,
    url: "http://127.0.0.1:8080/mcp",
    auth: { type: "credential", strategy: "bearer", storage: "owned" },
  } as unknown as ConnectorSummary;
  state.canWrite.mockReturnValue(true);
  state.update.mockResolvedValue(refusal("The service rejected this key."));
  await using screen = await render(
    <ConnectorAccountKey environmentId={ENVIRONMENT} connector={local} />,
  );
  const key = screen.getByLabelText("Key for Linear");
  await userEvent.fill(key, "wrong-key");
  await userEvent.click(document.body);
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The service rejected this key.");
  expect(state.update.mock.calls[0]?.[0]).toMatchObject({
    input: { connectorId: linear.connectorId, credentialValue: "wrong-key" },
  });

  state.canWrite.mockReturnValue(false);
  await screen.rerender(<ConnectorAccountKey environmentId={ENVIRONMENT} connector={local} />);
  await expect.element(key).toBeDisabled();
});
