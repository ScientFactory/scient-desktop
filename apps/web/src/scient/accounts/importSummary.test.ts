import { describe, expect, it } from "vite-plus/test";

import { importShortfall } from "./importSummary";

const reasons = (
  appBoundEncryption: number,
  decryptFailed: number,
  { partitionUnsupported = 0, writeFailed = 0 } = {},
) => ({ appBoundEncryption, decryptFailed, partitionUnsupported, writeFailed });

describe("importShortfall", () => {
  it.each([
    ["every cookie protected", 0, reasons(3, 0), "appBoundEncryption"],
    ["only unreadable cookies", 0, reasons(0, 2), "readFailed"],
    ["some cookies written beside protected ones", 4, reasons(3, 0), undefined],
  ] as const)("%s", (_case, imported, skippedByReason, expected) => {
    const skipped = Object.values(skippedByReason).reduce((sum, count) => sum + count, 0);
    expect(importShortfall({ imported, skipped, skippedByReason })).toBe(expected);
  });
});
