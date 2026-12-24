import { describe, expect, it } from "@effect/vitest";

import { detectSourceIdentifier } from "./identifierInput.ts";

const S2 = "649def34f8be52c8b66281af98ae884c09aef38b";

describe("connector identifiers", () => {
  it.each([
    ["W2741809807", "openalex", "W2741809807"],
    ["https://openalex.org/W2741809807", "openalex", "W2741809807"],
    ["https://api.openalex.org/works/w2741809807", "openalex", "W2741809807"],
    [
      `https://www.semanticscholar.org/paper/Attention-is-All-you-Need/${S2.toUpperCase()}`,
      "s2",
      S2,
    ],
    [`s2:${S2}`, "s2", S2],
    ["CorpusId:13756489", "s2", "CorpusId:13756489"],
  ])("reads %s as a %s identifier", (text, scheme, value) => {
    expect(detectSourceIdentifier(text)).toEqual({ scheme, value });
  });
});
