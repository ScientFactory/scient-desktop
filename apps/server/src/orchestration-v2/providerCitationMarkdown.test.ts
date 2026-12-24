import { describe, expect, it } from "vite-plus/test";

import {
  extractCodexProseCitations,
  presentProviderCitationText,
  renderProviderCitationMarkdown,
} from "@scientfactory/conversation/provider-citation-markdown";

describe("provider citation Markdown", () => {
  const sources = [
    {
      id: "turn3view1",
      url: "https://example.com/guideline",
      title: 'Guideline "A"',
    },
    {
      id: "turn5view0",
      url: "https://example.org/reference",
      title: "Reference",
    },
  ] as const;

  it("uses stable ordinals and deduplicates repeated URLs", () => {
    const first = "\uE200cite\uE202turn3view1\uE202turn5view0\uE201";
    const second = "\uE200cite\uE202turn3view1\uE201";
    const text = `A${first} B${second}`;
    const secondStart = text.indexOf(second, 1);

    expect(
      renderProviderCitationMarkdown({
        text,
        citations: [
          { start: 1, end: 1 + first.length, sourceIds: ["turn3view1", "turn5view0"] },
          {
            start: secondStart,
            end: secondStart + second.length,
            sourceIds: ["turn3view1"],
          },
        ],
        sources,
      }),
    ).toBe(
      'A[1](<https://example.com/guideline> "Guideline \\"A\\"")[2](<https://example.org/reference> "Reference") B[1](<https://example.com/guideline> "Guideline \\"A\\"")',
    );
  });
});

describe("raw citation presentation", () => {
  const marker = "\uE200cite\uE202known\uE201";
  const missing = "\uE200cite\uE202absent\uE201";
  const provenance = {
    format: "codex-private-v1" as const,
    sources: [
      { id: "known", url: "https://example.test/evidence", title: "Evidence" },
      { id: "unsafe", url: "javascript:alert(1)" },
    ],
  };
  const present = (text: string) =>
    presentProviderCitationText({ text, citationPresentation: provenance, streaming: false });
  it("derives mixed safe links and unavailable fallback from current UTF-16 text", () => {
    const text = `שלום 😀 ${marker} ${missing} \uE200cite\uE202unsafe\uE201`;
    expect(present(text)).toBe(
      'שלום 😀 [1](<https://example.test/evidence> "Evidence") [citation unavailable] [citation unavailable]',
    );
    expect(present(`New ${missing}`)).toBe("New [citation unavailable]");
    expect(present(present(text))).toBe(present(text));
  });
  it("keeps code, HTML, math, metadata and destinations literal alongside prose", () => {
    const literal = [
      `---\nsource: ${marker}\n---`,
      "```md\n" + marker + "\n```",
      "``" + marker + " with ` embedded``",
      `<span>${marker}</span>`,
      `$${marker}$`,
      `[label](<https://example.test/${marker}>)`,
      `[ref]: <https://example.test/${marker}>`,
    ].join("\n\n");
    const text = `${literal}\n\nProse ${marker}`;
    expect(extractCodexProseCitations(text)).toHaveLength(1);
    expect(present(text)).toBe(
      `${literal}\n\nProse [1](<https://example.test/evidence> "Evidence")`,
    );
  });
  it("leaves absent provenance, streaming and malformed marker text unchanged", () => {
    for (const text of [
      marker,
      "\uE200cite\uE202\uE201",
      "\uE200cite\uE202incomplete",
      "ordinary Markdown [one](https://example.test)",
    ]) {
      expect(presentProviderCitationText({ text, streaming: false })).toBe(text);
      expect(
        presentProviderCitationText({ text, citationPresentation: provenance, streaming: true }),
      ).toBe(text);
    }
    expect(present("\uE200cite\uE202\uE201")).toBe("\uE200cite\uE202\uE201");
  });
});
