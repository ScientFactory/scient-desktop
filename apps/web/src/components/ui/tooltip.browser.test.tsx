import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";
import {
  Combobox,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
} from "./combobox";
import { SharedTooltipProvider, SharedTooltipTrigger } from "./shared-tooltip";
import { Tooltip, TooltipPopup, TooltipScrollDismissArea, TooltipTrigger } from "./tooltip";

function TimelineAction({ shared }: { shared: boolean }) {
  if (shared) {
    return (
      <SharedTooltipProvider>
        <SharedTooltipTrigger label="Description" render={<button type="button" />}>
          Timeline action
        </SharedTooltipTrigger>
      </SharedTooltipProvider>
    );
  }
  return (
    <Tooltip>
      <TooltipTrigger>Timeline action</TooltipTrigger>
      <TooltipPopup>Description</TooltipPopup>
    </Tooltip>
  );
}

it("allows pointer selection in a path tooltip opened by a direct trigger", async () => {
  const path = "/tmp/reports/quarterly-summary.png";
  await using screen = await render(
    <div className="p-20">
      <Tooltip>
        <TooltipTrigger>Quarterly summary</TooltipTrigger>
        <TooltipPopup variant="path">{path}</TooltipPopup>
      </Tooltip>
    </div>,
  );

  await userEvent.hover(screen.getByRole("button", { name: "Quarterly summary" }));
  const filename = page.getByText("quarterly-summary.png", { exact: true });
  await expect.element(filename).toBeVisible();
  const popup = filename.element().closest<HTMLElement>('[data-slot="tooltip-popup"]')!;
  await userEvent.tripleClick(popup);
  expect(window.getSelection()?.toString()).toBe(path);
  await expect.element(filename).toBeVisible();

  await commands.resetPointer();
  await expect.element(filename).not.toBeInTheDocument();
});

it.each([
  { shared: false, focus: "mouse", keptOpen: false },
  { shared: false, focus: "keyboard", keptOpen: true },
  { shared: true, focus: "mouse", keptOpen: false },
  { shared: true, focus: "keyboard", keptOpen: true },
])(
  "scrolling with a $focus-focused hovered trigger (shared: $shared) keeps it open: $keptOpen",
  async (c) => {
    const onScroll = vi.fn();
    await using screen = await render(
      // SCIENT-FORK: Scient's Tailwind skips test files, so the sizes are inline.
      <TooltipScrollDismissArea
        data-testid="timeline"
        onScrollCapture={onScroll}
        style={{ height: 128, overflowY: "auto" }}
      >
        <TimelineAction shared={c.shared} />
        <div style={{ height: 384 }} />
      </TooltipScrollDismissArea>,
    );
    const trigger = screen.getByRole("button", { name: "Timeline action" });
    if (c.focus === "mouse") {
      // A press closes the tooltip; hovering again reopens it with mouse focus kept.
      await userEvent.click(trigger);
      await userEvent.unhover(trigger);
    } else {
      await userEvent.keyboard("{Tab}");
    }
    await userEvent.hover(trigger);
    await expect.element(trigger).toHaveFocus();
    await expect.element(page.getByText("Description")).toBeVisible();

    // One pixel keeps the pointer over the trigger, so only the scroll can close it.
    screen.getByTestId("timeline").element().scrollTop = 1;
    await vi.waitFor(() => expect(onScroll).toHaveBeenCalledOnce());

    if (c.keptOpen) await expect.element(page.getByText("Description")).toBeVisible();
    else await expect.element(page.getByText("Description")).not.toBeInTheDocument();
  },
);

it("closes a hovered tooltip when the combobox list scrolls under a stationary pointer", async () => {
  await using screen = await render(
    <Combobox>
      <ComboboxTrigger>Projects</ComboboxTrigger>
      <ComboboxPopup render={<TooltipScrollDismissArea holdPositionOnExit />}>
        <ComboboxSearchInput aria-label="Search projects" />
        <ComboboxList>
          <ComboboxItem value="project">
            <Tooltip>
              <TooltipTrigger render={<span />}>Remote project</TooltipTrigger>
              <TooltipPopup>Remote machine</TooltipPopup>
            </Tooltip>
          </ComboboxItem>
          {/* SCIENT-FORK:START — Scient's Tailwind skips test files, so size the spacer inline. */}
          <div style={{ height: 640 }} />
          {/* SCIENT-FORK:END */}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>,
  );
  await userEvent.click(screen.getByText("Projects"));
  const trigger = page.getByText("Remote project");
  await userEvent.hover(trigger);
  const tooltip = page.getByText("Remote machine");
  await expect.element(tooltip).toBeVisible();

  trigger.element().closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!.scrollTop = 1;
  await expect.element(tooltip).not.toBeInTheDocument();

  await userEvent.unhover(trigger);
  await userEvent.hover(trigger);
  await expect.element(tooltip).toBeVisible();
});

it("keeps a fading shared tooltip in place when the combobox list scrolls", async () => {
  await using screen = await render(
    <SharedTooltipProvider>
      <Combobox>
        <ComboboxTrigger>Projects</ComboboxTrigger>
        <ComboboxPopup render={<TooltipScrollDismissArea holdPositionOnExit />}>
          <ComboboxList>
            {/* SCIENT-FORK:START — Scient's Tailwind skips test files, so size the spacers inline. */}
            <div style={{ height: 80 }} />
            <ComboboxItem value="project">
              <SharedTooltipTrigger render={<span />} label="Project path">
                Project
              </SharedTooltipTrigger>
            </ComboboxItem>
            <div style={{ height: 640 }} />
            {/* SCIENT-FORK:END */}
          </ComboboxList>
        </ComboboxPopup>
      </Combobox>
    </SharedTooltipProvider>,
  );
  await userEvent.click(screen.getByText("Projects"));
  const trigger = page.getByText("Project", { exact: true });
  await userEvent.hover(trigger);
  const tooltip = page.getByText("Project path");
  await expect.element(tooltip).toBeVisible();
  const popup = tooltip.element().closest<HTMLElement>('[data-slot="tooltip-popup"]')!;
  // toBeVisible passes during the fade-in; a scroll then would fade out from near zero opacity.
  await vi.waitFor(() => expect(getComputedStyle(popup).opacity).toBe("1"));
  const opened = popup.getBoundingClientRect().top;

  // A few pixels keep the pointer over the trigger, so only the scroll closes the tooltip.
  const viewport = trigger.element().closest<HTMLElement>('[data-slot="scroll-area-viewport"]')!;
  viewport.scrollTop = 4;
  expect(viewport.scrollTop).toBe(4);
  let fadingSamples = 0;
  let movement = 0;
  await vi.waitFor(
    () => {
      if (popup.isConnected && Number(getComputedStyle(popup).opacity) > 0.05) {
        if (popup.hasAttribute("data-ending-style")) fadingSamples++;
        movement = Math.max(movement, Math.abs(popup.getBoundingClientRect().top - opened));
      }
      expect(popup.isConnected).toBe(false);
    },
    { interval: 5 },
  );

  expect(fadingSamples, "The tooltip faded out visibly").toBeGreaterThan(0);
  expect(movement, "The fading tooltip stays where it opened").toBeLessThan(1);
});

it("closes a nested tooltip when exiting both nested and enclosing triggers directly", async () => {
  await using screen = await render(
    <SharedTooltipProvider>
      <div className="flex flex-col gap-8 p-4">
        <SharedTooltipTrigger
          label="Thread details"
          side="right"
          render={<div className="flex w-60 items-center justify-between p-2" />}
        >
          <span>Thread title</span>
          <SharedTooltipTrigger label="Settle thread" render={<button type="button" />}>
            Settle
          </SharedTooltipTrigger>
        </SharedTooltipTrigger>
        <button type="button">Outside</button>
      </div>
    </SharedTooltipProvider>,
  );

  await userEvent.hover(screen.getByRole("button", { name: "Settle" }));
  await expect.element(page.getByText("Settle thread")).toBeVisible();

  await userEvent.hover(screen.getByRole("button", { name: "Outside" }));
  await expect.element(page.getByText("Settle thread")).not.toBeInTheDocument();
});
