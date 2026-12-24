import { describe, expect, it } from "vite-plus/test";

import { googleAccountUrl } from "./googleAccounts.ts";

describe("googleAccountUrl", () => {
  it.each([
    [
      "https://docs.google.com/document/u/1/d/abc/edit",
      "https://docs.google.com/document/d/abc/edit?authuser=ada%40example.com",
    ],
    [
      "https://drive.google.com/drive/u/2/folders/xyz?usp=sharing",
      "https://drive.google.com/drive/folders/xyz?usp=sharing&authuser=ada%40example.com",
    ],
    [
      "https://mail.google.com/mail/u/0/",
      "https://mail.google.com/mail/?authuser=ada%40example.com",
    ],
    [
      "https://docs.google.com/spreadsheets/d/abc/edit?authuser=1#gid=0",
      "https://docs.google.com/spreadsheets/d/abc/edit?authuser=ada%40example.com#gid=0",
    ],
  ])("names the account instead of a browser's account number: %s", (url, expected) => {
    expect(googleAccountUrl(url, "ada@example.com")).toBe(expected);
  });

  it("keeps a file whose id merely contains /u/", () => {
    expect(
      googleAccountUrl("https://docs.google.com/document/d/u/2x/edit", "ada@example.com"),
    ).toBe("https://docs.google.com/document/d/u/2x/edit?authuser=ada%40example.com");
  });
});
