import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CliPasswordStoreInput } from "@t3tools/contracts/scient/accounts";
import { render } from "../../../test/render";
import { CliPasswordStoreRow } from "./CliPasswordStores";

const state = vi.hoisted(() => ({ inputs: [] as CliPasswordStoreInput[] }));
vi.mock("./useAccounts", () => ({
  usePasswordStorePermission: () => true,
  useAccountCommand: () => async (input: CliPasswordStoreInput) => {
    state.inputs.push(input);
    return {
      ok: true,
      value: {
        status: {
          state:
            input.action === "disconnect"
              ? "not-connected"
              : input.action === "connect"
                ? "unlocked"
                : "locked",
          connection: "synthetic-connection",
          email: "synthetic@example.invalid",
        },
        items: [
          { itemId: "synthetic-item", name: "Synthetic login", fields: ["password", "custom:api"] },
        ],
      },
    };
  },
}));
function setup() {
  state.inputs = [];
}
const environmentId = EnvironmentId.make("synthetic");
it("clears the private unlock input after connecting and reflects disconnect", async () => {
  setup();
  await using screen = await render(
    <CliPasswordStoreRow
      store="bitwarden"
      environmentId={environmentId}
      canWrite
      status={undefined}
    />,
  );
  await screen.getByRole("button", { name: "Connect", exact: true }).click();
  const privateInput = page.getByLabelText("Bitwarden master password");
  await privateInput.fill("synthetic-master");
  await screen.getByRole("button", { name: "Unlock", exact: true }).click();
  await expect.element(privateInput).toHaveValue("");
  await expect.element(screen.getByText("Connected · synthetic@example.invalid")).toBeVisible();
  await screen.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "Disconnect", exact: true }).click();
  await expect
    .element(screen.getByText("Connected · synthetic@example.invalid"))
    .not.toBeInTheDocument();
  expect(state.inputs.find((input) => input.action === "connect")?.password).toBe(
    "synthetic-master",
  );
});
