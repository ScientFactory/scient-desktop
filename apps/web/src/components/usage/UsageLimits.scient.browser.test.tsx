import { DirectionProvider } from "@base-ui/react/direction-provider";
import { ProviderDriverKind } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { LimitWindows } from "./UsageLimits";

const now = Date.parse("2026-12-08T12:00:00Z");
// Half the limit left, 26 minutes of a 100-minute window left: the tick sits at 26% from the start.
const window = {
  id: "session",
  kind: "session",
  label: "Session",
  usedPercent: 50,
  windowDurationMins: 100,
  resetsAt: new Date(now + 26 * 60_000).toISOString(),
} as const;

it.each(["ltr", "rtl"] as const)(
  "in a %s layout, the pace tick and its gap sit 26 percent along from the edge the fill grows from",
  async (dir) => {
    await using screen = await render(
      <DirectionProvider direction={dir}>
        <div dir={dir} style={{ width: 600 }}>
          <LimitWindows driver={ProviderDriverKind.make("codex")} windows={[window]} now={now} />
        </div>
      </DirectionProvider>,
      { locale: dir === "rtl" ? "he" : "en" },
    );
    const bar = screen.container.querySelector<HTMLElement>('[role="img"][tabindex="0"]')!;
    const tick = bar.querySelector<HTMLElement>("span[aria-hidden]")!;
    const fill = bar.querySelector<HTMLElement>("[style*='width: 50%']")!;
    const barBox = bar.getBoundingClientRect();
    const fillBox = fill.getBoundingClientRect();
    const tickBox = tick.getBoundingClientRect();
    const fromStart = (x: number) => (dir === "rtl" ? barBox.right - x : x - barBox.left);

    // The fill starts at the bar's start edge, and the tick 26% along from that same edge.
    expect(fromStart(dir === "rtl" ? fillBox.right : fillBox.left)).toBeCloseTo(0, 0);
    expect(fromStart(tickBox.left + tickBox.width / 2)).toBeCloseTo(barBox.width * 0.26, 0);

    // The gap is cut around the tick: just beside it the fill does not show, a little further it does.
    const tickX = tickBox.left + tickBox.width / 2;
    const y = fillBox.top + fillBox.height / 2;
    for (const side of [-1, 1]) {
      expect(document.elementFromPoint(tickX + side * 2.5, y)).not.toBe(fill);
      expect(document.elementFromPoint(tickX + side * 6, y)).toBe(fill);
    }
  },
);
