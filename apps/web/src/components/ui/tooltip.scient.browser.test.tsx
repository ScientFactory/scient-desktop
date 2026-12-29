import { expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import { SharedTooltipProvider, SharedTooltipTrigger } from "./shared-tooltip";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./tooltip";

it.each([false, true])(
  "positions labels without sliding between buttons (shared: %s)",
  async (shared) => {
    const names = ["Search", "Bookmarks"];
    await using screen = await render(
      <SharedTooltipProvider>
        <div style={{ display: "flex", gap: 100, padding: 48 }}>
          {names.map((name) =>
            shared ? (
              <SharedTooltipTrigger
                key={name}
                label={name + " hint"}
                render={<button type="button" />}
              >
                {name}
              </SharedTooltipTrigger>
            ) : (
              <Tooltip key={name}>
                <TooltipTrigger>{name}</TooltipTrigger>
                <TooltipPopup>{name} hint</TooltipPopup>
              </Tooltip>
            ),
          )}
        </div>
      </SharedTooltipProvider>,
    );
    for (const name of names) {
      const button = screen.getByRole("button", { name, exact: true });
      await userEvent.hover(button);
      const hint = page.getByText(name + " hint", { exact: true });
      await expect.element(hint).toBeVisible();
      const positioner = hint.element().closest('[data-slot="tooltip-positioner"]')!;
      // The popup can fade. Its position must be final as soon as it opens.
      expect(getComputedStyle(positioner).transitionProperty).toBe("none");
      const label = positioner.getBoundingClientRect();
      const target = button.element().getBoundingClientRect();
      expect(Math.abs(label.left + label.width / 2 - target.left - target.width / 2)).toBeLessThan(
        1,
      );
    }
  },
);
