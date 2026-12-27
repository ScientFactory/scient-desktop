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
  // PubMed's records and reference managers name PubMed Central numbers differently.
  for (const identifier of [
    { scheme: "pmc", value: "PMC10063605" },
    { scheme: "pmcid", value: "PMC10063605" },
    { scheme: "PMCID", value: "10063605" },
  ]) {
    const central = { ...row, identifiers: [identifier] };
    const url = "https://pmc.ncbi.nlm.nih.gov/articles/PMC10063605/";
    expect(matchingSource([central], { url, doi: "", title: "" })).toBe(central);
    expect(
      matchingSource([central], { url: url.replace("605/", "606/"), doi: "", title: "" }),
    ).toBeNull();
  }
  // The same address is not enough either when the card shows another paper.
  const page = { url: "https://papers.example.org/p/12", title: row.title, identifiers: [] };
  expect(matchingSource([page], { url: page.url, doi: "", title: "" })).toBe(page);
  expect(
    matchingSource([page], { url: page.url, doi: "", title: "Temperature of deep sea water" }),
  ).toBeNull();
});
