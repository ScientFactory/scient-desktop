import { describe, expect, it } from "vite-plus/test";

import { googleAccountUrl, googleRequest } from "./googleAccounts.ts";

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

describe("Google pages eligible for recovery", () => {
  it.each([
    "docs.google.com/document/u/1/d/abc/edit?usp=sharing&authuser=ada%40example.com#heading=h.a",
    "docs.google.com/spreadsheets/d/abc/edit?authuser=ada@example.com#gid=0&range=A1:B3",
    "drive.google.com/drive/u/0/folders/abc?authuser=ada@example.com",
    "drive.google.com/file/d/abc/view?authuser=ada@example.com",
    "mail.google.com/mail/u/0/?authuser=ada@example.com#inbox",
    "calendar.google.com/calendar/u/2/r/month?authuser=ada@example.com",
    "meet.google.com/?authuser=ada@example.com",
    ...[
      "colab.research.google.com/drive/demo",
      "console.cloud.google.com/home/dashboard",
      "notebooklm.google.com/notebook/demo",
      "docs.google.com/forms/d/e/abc/viewform",
      "classroom.google.com/c/abc",
      "calendar.google.com/calendar/r/week/2026/12/28",
      "drive.google.com/drive/recent",
      "drive.google.com./drive/starred",
      "mail.google.com/mail/#label/team",
      "mail.google.com/mail/#search/team",
      "keep.google.com/#home",
      "scholar.google.com/citations?user=abc",
    ].map((path) => {
      const url = new URL("https://" + path);
      url.searchParams.set("authuser", "ada@example.com");
      return url.href.slice("https://".length);
    }),
    "scholar.google.com/scholar?authuser=ada@example.com&q=synthetic",
  ])("accepts an ordinary view of %s", (path) => {
    expect(googleRequest(new URL("https://" + path))).toEqual({
      email: "ada@example.com",
      retry: true,
    });
  });
  it.each([
    "http://docs.google.com/document/d/abc/edit",
    "https://user@docs.google.com/document/d/abc/edit",
    "https://docs.google.com:8443/document/d/abc/edit",
    "https://docs.google.com.example.org/document/d/abc/edit",
    "https://accounts.google.com/ServiceLogin",
    "https://sites.google.com/document/d/abc/edit",
    "https://docs.google.com/document/d/abc/copy",
    "https://docs.google.com/document/d/abc/export",
    "https://docs.google.com/document/d/abc/edit?code=one-use",
    "https://docs.google.com/document/d/abc/edit?authuser=0",
    "https://docs.google.com/document/d/abc/edit?continue=somewhere",
    "https://drive.google.com/drive/folders/abc?state=synthetic",
    "https://mail.google.com/mail/u/0/?view=cm",
    "https://calendar.google.com/calendar/event?action=TEMPLATE",
    "https://scholar.google.com/scholar?token=synthetic",
  ])("doesn't retry %s", (url) => {
    const page = new URL(url);
    page.searchParams.append("authuser", "ada@example.com");
    expect(googleRequest(page)?.retry).not.toBe(true);
  });
});
