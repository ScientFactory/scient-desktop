import { ConnectorId } from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import type { ConnectorRuntimeShape } from "../extensions/ExtensionsServices.ts";
import { mailboxCodeReader } from "./mailboxCodeSource.ts";

const connectorId = ConnectorId.make("con_outlook01");
const look = {
  sinceMs: Date.UTC(2026, 11, 8, 9, 59),
  service: ["example"],
  sites: ["https://example.com"],
  username: "me@example.org",
};
const answer = JSON.stringify({
  messages: [
    {
      id: "m1",
      subject: "Your Example sign-in code",
      from_email: "no-reply@example.com",
      received: "2026-12-08 10:00:00+00:00",
      preview: "Use 482913 to sign in.",
    },
  ],
});

/** A runtime with one connected connector named Outlook, whose tools are `listed`. */
const runtimeWith = (listed: { search: boolean }) => {
  const calls: Array<string> = [];
  const runtime = {
    list: () =>
      Effect.succeed({
        connectors: [
          { connectorId, serverName: "outlook-mcp", displayName: "Outlook", status: "connected" },
        ],
      }),
    callForCodes: (input: { readonly tool: string }) =>
      Effect.sync(() => {
        calls.push(input.tool);
        return listed.search ? { text: answer } : ("missing-tool" as const);
      }),
  } as unknown as ConnectorRuntimeShape;
  return { runtime, calls };
};

describe("a connected mailbox as a code source", () => {
  it.effect("reads codes from a connector that has Outlook's mail search", () =>
    Effect.gen(function* () {
      const { runtime, calls } = runtimeWith({ search: true });
      const reader = mailboxCodeReader(runtime);
      expect((yield* reader.sources).map(({ state }) => state)).toEqual(["ready"]);
      expect((yield* reader.read("mailbox:con_outlook01", look)).map(({ code }) => code)).toEqual([
        "482913",
      ]);
      expect(calls).toEqual(["outlook_search_mail"]);
    }),
  );

  it.effect("calls an Outlook-named connector without the mail search unsupported", () =>
    Effect.gen(function* () {
      const tools = { search: false };
      const { runtime } = runtimeWith(tools);
      const reader = mailboxCodeReader(runtime);
      expect(yield* reader.read("mailbox:con_outlook01", look)).toEqual([]);
      expect((yield* reader.sources).map(({ state }) => state)).toEqual(["unsupported"]);
      // Updated to one that has it: ready again after its next read.
      tools.search = true;
      yield* reader.read("mailbox:con_outlook01", look);
      expect((yield* reader.sources).map(({ state }) => state)).toEqual(["ready"]);
    }),
  );
});
