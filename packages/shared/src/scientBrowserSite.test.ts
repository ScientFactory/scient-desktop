import { describe, expect, it } from "@effect/vitest";

import { accountSite, browserSite } from "./scientBrowserSite.ts";

describe("browserSite", () => {
  it.each([
    ["https://203.0.113.7/admin", "ip"],
    ["http://[2001:db8::1]:8443/", "ip"],
    ["http://100.64.0.1/", "local"],
    ["http://100.127.255.254/", "local"],
    ["http://100.128.0.1/", "ip"],
    ["http://172.32.0.1/", "ip"],
    ["http://10.0.0.8/", "local"],
    ["http://[fd12::1]/", "local"],
    ["http://0x7f.1/", "local"],
  ])("names the numeric address %s as %s", (address, site) => {
    expect(browserSite(address)).toBe(site);
  });

  // A name whose last label is no public suffix only resolves on the computer's own network.
  it.each([
    "https://john.smith/",
    "https://thesis-draft.pdf/",
    "https://Lab-JaneDoe/",
    "https://server.corp/",
  ])("keeps %s on the computer as local", (address) => {
    expect(browserSite(address)).toBe("local");
  });

  // File-like names under a real top-level domain are public sites, and are sent as such.
  it.each(["report.zip", "notes.md", "thesis.mov"])("names %s as a public site", (host) => {
    expect(browserSite(`https://${host}/`)).toBe(host);
  });
});

describe("accountSite", () => {
  it.each([
    ["https://user:secret@IDP.cc.huji.ac.il./idp/login?next=/private#frag", "idp.cc.huji.ac.il"],
    ["idp.cc.huji.ac.il", "idp.cc.huji.ac.il"],
    [" portal.example.org/login ", "portal.example.org"],
    ["203.0.113.7", "ip"],
    ["[2001:db8::1]:8443", "ip"],
    ["http://192.168.1.4/router", "local"],
    ["localhost:3000", "local"],
    ["intranet", "local"],
    ["file:///Users/someone/report.html", "file"],
    ["chrome://settings", "internal"],
  ])("names %s as %s", (address, site) => {
    expect(accountSite(address)).toBe(site);
  });

  it.each([undefined, "", "https://", 42])("leaves %s out", (address) => {
    expect(accountSite(address)).toBeUndefined();
  });
});
