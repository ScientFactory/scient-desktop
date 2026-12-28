import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it } from "vitest";

import { makeThreadFixture } from "../../test-fixtures";
import { placementRow } from "./placementRow";

const at = (hour: number) => `2026-12-24T${String(hour).padStart(2, "0")}:00:00.000Z`;
const run = (completedAt: string) =>
  ({ requestedAt: at(3), startedAt: at(3), completedAt }) as never;
const row = (patch: Partial<Parameters<typeof makeThreadFixture>[0]>) =>
  placementRow(
    {
      ...makeThreadFixture({ id: ThreadId.make("t") }),
      createdAt: at(1),
      updatedAt: at(20),
      latestUserMessageAt: null,
      latestRun: null,
      ...patch,
    } as Parameters<typeof placementRow>[0],
    "local:t",
    at(22),
    at(22),
  );

it("counts messages, runs, wakes and un-settling as activity, but not metadata updates", () => {
  expect(row({}).activityAt).toBe(Date.parse(at(1)));
  expect(row({ latestUserMessageAt: at(4) }).activityAt).toBe(Date.parse(at(4)));
  expect(row({ latestRun: run(at(9)) }).activityAt).toBe(Date.parse(at(9)));
  expect(row({ unsettledAt: at(10) }).activityAt).toBe(Date.parse(at(10)));
  expect(row({ snoozedUntil: at(11), snoozedAt: at(2) }).activityAt).toBe(Date.parse(at(11)));
});
it("a thread stays arranged until it is active after the drop", () => {
  expect(row({}).arranged).toBe(false);
  const dropped = { activeOrderKey: "m", activeOrderAt: at(5) };
  expect(row(dropped).arranged).toBe(true);
  expect(row({ ...dropped, latestRun: run(at(6)) }).arranged).toBe(false);
  // Older servers do not say when a thread was dropped.
  expect(row({ activeOrderKey: "m", latestRun: run(at(6)) }).arranged).toBe(true);
});
