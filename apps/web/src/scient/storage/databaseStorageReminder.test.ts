import { expect, it } from "vite-plus/test";

import { needsReclaimReminder } from "./databaseStorageReminder";

// regression: the reminder asked for a restart that a self-shrinking database does not need.
it.each([
  { incrementalVacuumEnabled: true, reminds: false },
  { incrementalVacuumEnabled: false, reminds: true },
])(
  "reminds=$reminds when incrementalVacuumEnabled=$incrementalVacuumEnabled",
  ({ incrementalVacuumEnabled, reminds }) => {
    const status = {
      databaseBytes: 10 * 1024 ** 3,
      reclaimableBytes: 2 * 1024 ** 3,
      incrementalVacuumEnabled,
      compactCommand: "scient doctor",
    };
    expect(needsReclaimReminder({ status })).toBe(reminds);
  },
);
