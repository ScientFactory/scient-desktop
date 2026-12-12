import {
  ArrowRightIcon,
  ArrowUpRightIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  PanelLeftIcon,
  PlayIcon,
  SplitIcon,
  SquareArrowOutUpRightIcon,
} from "lucide-react";
import { expect, it } from "vite-plus/test";

import { render } from "../../../test/render";
import { CollapsibleSectionHeader } from "../../components/ui/collapsible-section-header";
import "../../index.css";

/** Sets the interface direction on the document until disposed. */
function interfaceDirection(direction: "ltr" | "rtl") {
  document.documentElement.dir = direction;
  return {
    [Symbol.dispose]() {
      document.documentElement.removeAttribute("dir");
    },
  };
}

const chevron = (open: boolean, testId: string) => (
  <div className="group" data-panel-open={open ? "" : undefined}>
    <ChevronRightIcon
      data-testid={testId}
      className="group-data-panel-open:rotate-90 rtl:-scale-x-100 rtl:group-data-panel-open:scale-x-100"
    />
  </div>
);

// regression: 13c14d41edc fix(web): "Read more" arrows tilt toward the reading direction right to left
it.each(["ltr", "rtl"] as const)("mirrors directional icons and arrows only (%s)", async (dir) => {
  using _direction = interfaceDirection(dir);
  await using screen = await render(
    <>
      <ChevronRightIcon data-testid="chevron" />
      <PanelLeftIcon data-testid="panel" />
      <ArrowUpRightIcon data-testid="go-to" />
      <ExternalLinkIcon data-testid="external" />
      <SquareArrowOutUpRightIcon data-testid="open-out" />
      <PlayIcon data-testid="media" />
      <ChevronRightIcon data-testid="rotated" className="rotate-90" />
      <SplitIcon data-testid="fork" className="rotate-90" />
      <ArrowRightIcon data-testid="tilted" className="-rotate-45 rtl:-rotate-135" />
      <CollapsibleSectionHeader expanded={false}>Settled</CollapsibleSectionHeader>
      {chevron(false, "closed")}
      {chevron(true, "open")}
      <span data-testid="arrow" data-layout-arrow="">
        →
      </span>
      <div dir="ltr">
        {chevron(false, "closed-in-ltr-surface")}
        <span data-testid="kept" data-layout-arrow="">
          →
        </span>
      </div>
    </>,
  );

  const style = (id: string) => getComputedStyle(screen.getByTestId(id).element());
  const rtl = dir === "rtl";
  for (const id of ["chevron", "panel", "go-to", "external", "open-out", "arrow", "closed"]) {
    expect(style(id).scale, id).toBe(rtl ? "-1 1" : "none");
  }
  for (const id of ["media", "rotated", "kept", "closed-in-ltr-surface"]) {
    expect(style(id).scale, id).toBe("none");
  }
  expect(style("fork").rotate).toBe(rtl ? "-90deg" : "90deg");
  expect(style("tilted").rotate).toBe(rtl ? "-135deg" : "-45deg");
  const section = screen.container.querySelector(".lucide-chevron-down")!;
  expect(getComputedStyle(section).rotate).toBe(rtl ? "90deg" : "-90deg");
  expect(style("open").rotate).toBe("90deg");
  if (rtl) expect(style("open").scale).toBe("1");
});
