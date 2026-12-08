import { describe, expect, it } from "vite-plus/test";

import { withoutBidiControls } from "./textDirection";

describe("withoutBidiControls", () => {
  it("drops the isolates and marks around a translated variable", () => {
    expect(withoutBidiControls("עותק של \u2068Ocean\u2069")).toBe("עותק של Ocean");
    expect(withoutBidiControls("\u2066a\u2067b\u200Ec\u200F")).toBe("abc");
    expect(withoutBidiControls("Ocean copy")).toBe("Ocean copy");
  });
});
