import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { CommandBlock } from "./CommandBlock";

describe("CommandBlock", () => {
  it("names the button Copied while the checkmark shows", async () => {
    const writeText = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
    await using screen = await render(
      <CommandBlock command="curl -fsSL https://t3.codes/install.sh | sh" />,
      { router: false },
    );

    // SCIENT-FORK:START — a slow click can return after the label it set is gone.
    await Promise.all([
      expect.element(screen.getByRole("button", { name: "Copied" })).toBeInTheDocument(),
      userEvent.click(screen.getByRole("button", { name: "Copy command" })),
    ]);
    // SCIENT-FORK:END
    expect(writeText).toHaveBeenCalledWith("curl -fsSL https://t3.codes/install.sh | sh");
    writeText.mockRestore();
  });
});
