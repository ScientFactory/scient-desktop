import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { AssetCopyRequest } from "./contracts.ts";

const decodeAssetCopyRequest = Schema.decodeUnknownSync(AssetCopyRequest);

describe("asset copy contracts", () => {
  it.each(["../report.pdf", "folder/report.pdf", "folder\\report.pdf", "bad\0name.pdf"])(
    "rejects an unsafe suggested filename: %s",
    (suggestedFileName) => {
      expect(() =>
        decodeAssetCopyRequest({
          url: "https://assets.scient.test/report.pdf",
          suggestedFileName,
        }),
      ).toThrow();
    },
  );
});
