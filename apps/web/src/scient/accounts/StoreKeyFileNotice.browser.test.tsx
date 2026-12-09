import "~/index.css";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { StoreKeyFileNotice } from "./StoreKeyFileNotice";

it("warns only while the store key is kept in a plain file", async () => {
  await using screen = await render(<StoreKeyFileNotice protection="file" />);
  await expect
    .element(page.getByRole("note").getByText(/Anyone who can read your user files can decrypt/))
    .toBeVisible();
  await screen.rerender(<StoreKeyFileNotice protection="keychain" />);
  await expect.element(page.getByRole("note")).not.toBeInTheDocument();
});
