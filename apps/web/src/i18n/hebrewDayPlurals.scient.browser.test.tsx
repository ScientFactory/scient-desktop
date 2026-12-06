// Day counts in Hebrew take the language's own forms: one day is "יום", two days "יומיים",
// never "1 ימים" or "2 ימים".
import { useMessages } from "gt-react";
import { expect, it } from "vite-plus/test";

import { formatRelativeElapsed, formatRelativeTimeLabel } from "~/timestampFormat";
import { render } from "../../test/render";

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-06T12:00:00.000Z");

function DayLabels({ days }: { readonly days: number }) {
  const messages = useMessages();
  const elapsed = days * DAY_MS;
  return (
    <>
      <span data-testid="ago">
        {formatRelativeTimeLabel(new Date(NOW - elapsed).toISOString(), NOW, messages)}
      </span>
      <span data-testid="short">{formatRelativeElapsed(elapsed, messages).value}</span>
    </>
  );
}

it.each([
  [1, "לפני יום", "יום"],
  [2, "לפני יומיים", "יומיים"],
  [3, "לפני ⁨3⁩ ימים", "⁨3⁩ ימים"],
])("names %i days in Hebrew", async (days, ago, short) => {
  await using screen = await render(<DayLabels days={days} />, { locale: "he" });
  await expect.poll(() => screen.getByTestId("ago").element().textContent).toBe(ago);
  expect(screen.getByTestId("short").element().textContent).toBe(short);
});
