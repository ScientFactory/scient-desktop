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

const scaleOf = (testId: string) =>
  getComputedStyle(document.querySelector(`[data-testid="${testId}"]`)!).scale;

it("turns reading-direction icons around in a right-to-left interface only", async () => {
  const icons = (
    <>
      <ChevronRightIcon data-testid="chevron" />
      <PanelLeftIcon data-testid="panel" />
      <ArrowUpRightIcon data-testid="go-to" />
      <ExternalLinkIcon data-testid="external" />
      <SquareArrowOutUpRightIcon data-testid="open-out" />
      <PlayIcon data-testid="media" />
      <ChevronRightIcon data-testid="rotated" className="rotate-90" />
    </>
  );
  {
    using _direction = interfaceDirection("rtl");
    await using _screen = await render(icons);
    expect(["chevron", "panel", "go-to", "external", "open-out"].map(scaleOf)).toEqual(
      Array(5).fill("-1 1"),
    );
    expect([scaleOf("media"), scaleOf("rotated")]).toEqual(["none", "none"]);
  }
  using _direction = interfaceDirection("ltr");
  await using _screen = await render(icons);
  expect(scaleOf("chevron")).toBe("none");
});

// The fork mark is a split turned on its side: its stem starts the line and its branches point on.
it.each([
  ["ltr", "90deg"],
  ["rtl", "-90deg"],
] as const)("branches the fork mark along the reading direction (%s)", async (direction, turn) => {
  using _direction = interfaceDirection(direction);
  await using _screen = await render(<SplitIcon data-testid="fork" className="rotate-90" />);
  expect(getComputedStyle(document.querySelector('[data-testid="fork"]')!).rotate).toBe(turn);
});

// A disclosure chevron points back along the line when closed and down when open. Inside a
// left-to-right surface (the LaTeX and Compute editors) it follows that surface, not `<html>`.
it("turns a closed disclosure chevron around and lets the open one point down", async () => {
  using _direction = interfaceDirection("rtl");
  const chevron = (open: boolean, testId: string) => (
    <div className="group" data-panel-open={open ? "" : undefined}>
      <ChevronRightIcon
        data-testid={testId}
        className="group-data-panel-open:rotate-90 rtl:-scale-x-100 rtl:group-data-panel-open:scale-x-100"
      />
    </div>
  );
  await using _screen = await render(
    <>
      {chevron(false, "closed")}
      {chevron(true, "open")}
      <div dir="ltr">{chevron(false, "closed-in-ltr-surface")}</div>
    </>,
  );
  const open = getComputedStyle(document.querySelector('[data-testid="open"]')!);
  expect(scaleOf("closed")).toBe("-1 1");
  expect([open.scale, open.rotate]).toEqual(["1", "90deg"]);
  expect(scaleOf("closed-in-ltr-surface")).toBe("none");
});

// A down chevron turned a quarter turn to mark a closed section points along the line: to the right
// left to right, to the left right to left.
it.each([
  ["ltr", "-90deg"],
  ["rtl", "90deg"],
] as const)("turns a closed section's down chevron along the line (%s)", async (dir, rotate) => {
  using _direction = interfaceDirection(dir);
  await using screen = await render(
    <CollapsibleSectionHeader expanded={false}>Settled</CollapsibleSectionHeader>,
  );
  const chevron = screen.container.querySelector(".lucide-chevron-down")!;
  expect(getComputedStyle(chevron).rotate).toBe(rotate);
});

// An arrow character between two items ("head → base") turns around with the layout, like the
// arrow icons; under an explicit direction it follows the content, as icons do.
it("turns a layout arrow character around in a right-to-left interface only", async () => {
  const arrows = (
    <>
      <span data-testid="arrow" data-layout-arrow="">
        →
      </span>
      <span dir="ltr">
        <span data-testid="kept" data-layout-arrow="">
          →
        </span>
      </span>
    </>
  );
  {
    using _direction = interfaceDirection("rtl");
    await using _screen = await render(arrows);
    expect([scaleOf("arrow"), scaleOf("kept")]).toEqual(["-1 1", "none"]);
  }
  using _direction = interfaceDirection("ltr");
  await using _screen = await render(arrows);
  expect(scaleOf("arrow")).toBe("none");
});

// "Read more ↗" tilts a right arrow up; right to left it tilts to the other diagonal, as the
// arrow-up-right icon mirrors.
it.each([
  ["ltr", "-45deg"],
  ["rtl", "-135deg"],
] as const)("tilts a diagonal arrow toward the reading direction (%s)", async (direction, turn) => {
  using _direction = interfaceDirection(direction);
  await using _screen = await render(
    <ArrowRightIcon data-testid="tilted" className="-rotate-45 rtl:-rotate-135" />,
  );
  expect(getComputedStyle(document.querySelector('[data-testid="tilted"]')!).rotate).toBe(turn);
});
