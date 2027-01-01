import { describe, expect, it } from "vite-plus/test";

import { errorLabel, navigationCategory, upgradeRole } from "./browserLifecycleDiagnostics";
import { frameStep, sourcePlace } from "./browserStallReport";

const secret = "token=s3cr3t-value";
const opened = `http://localhost:63315/__vitest_test__/?sessionId=abc&${secret}`;

describe("browser lifecycle redaction", () => {
  it("labels errors by allowlisted code or class, never by message", () => {
    const cases: Array<[unknown, string]> = [
      [
        Object.assign(new Error(`reset at /Users/me ${secret}`), { code: "ECONNRESET" }),
        "ECONNRESET",
      ],
      [Object.assign(new Error("x"), { code: `/Users/me/${secret}` }), "Error"],
      [Object.assign(new Error("x"), { name: `Custom ${secret}` }), "other"],
      [secret, "other"],
    ];
    for (const [error, label] of cases) expect(errorLabel(error)).toBe(label);
  });

  it("keeps only a navigation category relative to the opened page", () => {
    expect(navigationCategory("about:blank", opened)).toBe("about-blank");
    expect(navigationCategory(`http://localhost:63315/__vitest_test__/?${secret}#x`, opened)).toBe(
      "same-document",
    );
    expect(navigationCategory(`http://localhost:63315/other?${secret}`, opened)).toBe(
      "same-origin",
    );
    expect(navigationCategory(`https://example.com/?${secret}`, opened)).toBe("other-origin");
    expect(navigationCategory("not a url", opened)).toBe("other-origin");
  });

  it("reads the browser API role and session, and nothing from other upgrades", () => {
    expect(upgradeRole(`/__vitest_browser_api__?type=orchestrator&sessionId=s1&${secret}`)).toEqual(
      { role: "orchestrator", sessionId: "s1" },
    );
    expect(upgradeRole(`/__vitest_browser_api__?type=evil&sessionId=s1`)).toEqual({
      role: "other",
      sessionId: null,
    });
    expect(upgradeRole(`/?token=${secret}`)).toEqual({ role: "other", sessionId: null });
  });

  it("places a stuck page by file, line and step, without the server's address or query", () => {
    expect(sourcePlace(`http://127.0.0.1:20562/src/a.tsx?${secret}`, 5)).toBe("/src/a.tsx:6");
    expect(sourcePlace("", 0)).toBe("(no file):1");
    const loading = `http://127.0.0.1:20562/?sessionId=s1&iframeId=%2Fsrc%2Fa.browser.test.tsx`;
    expect(frameStep("", loading)).toBe("loading /src/a.browser.test.tsx");
    expect(frameStep("a.browser.test.tsx > opens", loading)).toBe("a.browser.test.tsx > opens");
    expect(frameStep("", opened)).toBe("");
  });
});
