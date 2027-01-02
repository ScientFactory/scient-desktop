import { describe, expect, it } from "vite-plus/test";

import { normalizePreviewUrl, resolveAddressBarInput } from "./preview.ts";

describe("resolveAddressBarInput (Scient)", () => {
  it("opens a pasted paper ID where that kind of ID lives", () => {
    expect(resolveAddressBarInput("10.1056/NEJMoa2606998")).toBe(
      "https://doi.org/10.1056/NEJMoa2606998",
    );
    expect(resolveAddressBarInput(" doi:10.1016/j.cell.2023.01.001 ")).toBe(
      "https://doi.org/10.1016/j.cell.2023.01.001",
    );
    expect(
      resolveAddressBarInput(
        "10.1002/(SICI)1097-0258(19980815/30)17:15/16<1661::AID-SIM968>3.0.CO;2-2",
      ),
    ).toBe(
      "https://doi.org/10.1002/(SICI)1097-0258(19980815/30)17:15/16%3C1661::AID-SIM968%3E3.0.CO;2-2",
    );
    expect(resolveAddressBarInput("2401.12345")).toBe("https://arxiv.org/abs/2401.12345");
    expect(resolveAddressBarInput("arXiv:2401.12345v2")).toBe("https://arxiv.org/abs/2401.12345v2");
    expect(resolveAddressBarInput("arXiv:hep-th/9901001")).toBe(
      "https://arxiv.org/abs/hep-th/9901001",
    );
    expect(resolveAddressBarInput("PMID: 12345678")).toBe(
      "https://pubmed.ncbi.nlm.nih.gov/12345678/",
    );
    expect(resolveAddressBarInput("pmc1234567")).toBe(
      "https://pmc.ncbi.nlm.nih.gov/articles/PMC1234567/",
    );
    // A DOI link stays the link it is.
    expect(resolveAddressBarInput("https://doi.org/10.1056/x")).toBe("https://doi.org/10.1056/x");
  });

  it("searches for incomplete paper identifiers and opens domain names", () => {
    expect(resolveAddressBarInput("10.1056")).toBe("https://duckduckgo.com/?q=10.1056");
    expect(resolveAddressBarInput("10.5281/")).toBe("https://duckduckgo.com/?q=10.5281%2F");
    expect(resolveAddressBarInput("//10.5281/")).toBe("https://10.0.20.161/");
    expect(resolveAddressBarInput("10.5281:8443/")).toBe("https://10.0.20.161:8443/");
    expect(resolveAddressBarInput("v1.2")).toBe("https://duckduckgo.com/?q=v1.2");
    expect(resolveAddressBarInput("123456")).toBe("https://duckduckgo.com/?q=123456");
    expect(resolveAddressBarInput("nejm.org/doi/x")).toBe("https://nejm.org/doi/x");
    expect(resolveAddressBarInput("münchen.de")).toBe("https://xn--mnchen-3ya.de/");
  });
});

describe("normalizePreviewUrl (Scient)", () => {
  it.each([
    "file:///Users/me/report.html",
    "/Users/me/report.html",
    "C:\\Users\\me\\report.html",
    "c:/Users/me/report.html",
    "\\\\server\\share\\report.html",
    "~/report.html",
    "./report.html",
    "../site/index.html",
  ])("never reads a local file's path as a site's address: %s", (path) => {
    expect(() => normalizePreviewUrl(path)).toThrow(
      expect.objectContaining({
        reason: "unsupported-protocol",
        protocol: "file:",
        message: expect.stringMatching(/html_preview.*scient_file_open.*http/s),
      }),
    );
    // The reason is shown to agents and logged, so it never repeats the path.
    expect(() => normalizePreviewUrl(path)).not.toThrow(/report|Users|site/);
  });

  it("still opens hosts, ports and protocol-relative addresses", () => {
    expect(normalizePreviewUrl("//example.com/a")).toBe("https://example.com/a");
    expect(normalizePreviewUrl("c:8080/a")).toBe("https://c:8080/a");
    expect(normalizePreviewUrl("devbox/a")).toBe("https://devbox/a");
    expect(normalizePreviewUrl("localhost:5173/src/../a")).toBe("http://localhost:5173/a");
  });
});
