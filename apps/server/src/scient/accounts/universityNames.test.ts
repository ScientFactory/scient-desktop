import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { universityLinks } from "@t3tools/shared/scientPaperLinks";
import { universityEntry } from "./universityNames.ts";

it.effect("a redirector can connect directly without changing how a paper opens", () =>
  Effect.gen(function* () {
    const domain = "example.edu";
    const row = { name: "Example", domain, entityId: "https://idp.example.edu/openathens" };
    const proxyUrl = "https://go.openathens.net/redirector/example.edu?url={url}";
    const details = { kind: "website" as const, sites: [domain], proxyUrl };
    const entry = yield* universityEntry(details, (q) => {
      expect(q).toBe(domain);
      return Effect.succeed([row]);
    });
    expect(new URL(entry!).hostname).toBe("my.openathens.net");
    expect(new URL(entry!).searchParams.get("entityID")).toBe(row.entityId);
    const paper = "https://www.nature.com/articles/example";
    expect(universityLinks(details, paper)).toEqual([
      { route: "library", url: proxyUrl.replace("{url}", encodeURIComponent(paper)) },
    ]);
    for (const candidates of [
      [],
      [row, { ...row, entityId: "https://other.example.edu/openathens" }],
      [{ ...row, domain: "other.edu" }],
    ]) {
      expect(yield* universityEntry(details, () => Effect.succeed(candidates))).toContain(
        "/redirector/example.edu",
      );
    }
  }),
);
