import { ConnectorId } from "@t3tools/contracts/scient/extensions";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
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
const runtimeWith = (listed: { search: boolean; updatedAt?: string }) => {
  const calls: Array<string> = [];
  const runtime = {
    listStored: () =>
      Effect.sync(() => ({
        connectors: [
          {
            connectorId,
            serverName: "outlook-mcp",
            displayName: "Outlook",
            status: "connected",
            updatedAt: listed.updatedAt ?? "2026-12-08T09:00:00.000Z",
          },
        ],
      })),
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
      expect(
        ((yield* reader.read("mailbox:con_outlook01", look)) ?? []).map(({ code }) => code),
      ).toEqual(["482913"]);
      expect(calls).toEqual(["outlook_search_mail"]);
    }),
  );

  it.effect("offers the switch again once the connector changes or after a while", () =>
    Effect.gen(function* () {
      const tools = { search: false, updatedAt: "2026-12-08T09:00:00.000Z" };
      const { runtime } = runtimeWith(tools);
      const reader = mailboxCodeReader(runtime);
      yield* reader.read("mailbox:con_outlook01", look);
      expect((yield* reader.sources).map(({ state }) => state)).toEqual(["unsupported"]);
      // The person turns the mail tool on in the connector: it is edited, and ready again.
      tools.search = true;
      tools.updatedAt = "2026-12-08T09:05:00.000Z";
      expect((yield* reader.sources).map(({ state }) => state)).toEqual(["ready"]);

      // Unchanged connector (a program updated outside Scient): asked again after ten minutes.
      tools.search = false;
      yield* reader.read("mailbox:con_outlook01", look);
      expect((yield* reader.sources).map(({ state }) => state)).toEqual(["unsupported"]);
      yield* TestClock.adjust("9 minutes");
      expect((yield* reader.sources).map(({ state }) => state)).toEqual(["unsupported"]);
      yield* TestClock.adjust("1 minute");
      expect((yield* reader.sources).map(({ state }) => state)).toEqual(["ready"]);
    }),
  );

  it.effect("reports a mailbox that didn't answer as unread, not as empty", () =>
    Effect.gen(function* () {
      const runtime = {
        ...runtimeWith({ search: true }).runtime,
        callForCodes: () => Effect.undefined,
      } as unknown as ConnectorRuntimeShape;
      expect(yield* mailboxCodeReader(runtime).read("mailbox:con_outlook01", look)).toBeUndefined();
    }),
  );
});

it.effect("distinguishes missing searches and invalid replies from an empty search", () =>
  Effect.gen(function* () {
    const { runtime } = runtimeWith({ search: false });
    const id = "mailbox:con_outlook01";
    expect(yield* mailboxCodeReader(runtime).read(id, look)).toBeUndefined();
    for (const [text, expected] of [
      ["bad reply", undefined],
      ['{"error":"not signed in","messages":[]}', undefined],
      ['{"messages":[{"subject":"unexpected shape"}]}', undefined],
      ['{"messages":[]}', []],
    ] as const) {
      const reader = mailboxCodeReader({
        ...runtime,
        callForCodes: () => Effect.succeed({ text }),
      });
      expect(yield* reader.read(id, look)).toEqual(expected);
    }
  }),
);
