import { it, expect } from "vite-plus/test";
import { matchingSource } from "./linkSource.ts";
it("matches normalized scholarly identifiers without picking an ambiguous record", () => {
  const row = {
    url: null,
    title: "A study of sleep patterns",
    identifiers: [
      { scheme: "doi", value: "10.1234/ABC" },
      { scheme: "arxiv", value: "2401.00001" },
    ],
  };
  for (const url of [
    "https://dx.doi.org/10.1234%2Fabc",
    "https://www.arxiv.org/abs/2401.00001v2",
  ]) {
    const query = { url, title: "A study of sleep patterns: a review", doi: "" };
    expect(matchingSource([row], query)).toBe(row);
    expect(matchingSource([row, row], query)).toBeNull();
    expect(matchingSource([row], { ...query, title: "Temperature of deep sea water" })).toBeNull();
  }
  // The same address is not enough either when the card shows another paper.
  const page = { url: "https://papers.example.org/p/12", title: row.title, identifiers: [] };
  expect(matchingSource([page], { url: page.url, doi: "", title: "" })).toBe(page);
  expect(
    matchingSource([page], { url: page.url, doi: "", title: "Temperature of deep sea water" }),
  ).toBeNull();
});
