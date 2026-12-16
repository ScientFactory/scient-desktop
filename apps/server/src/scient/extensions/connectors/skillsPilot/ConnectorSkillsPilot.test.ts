import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { controlFetch, STRICT_EGRESS_POLICY, type ConnectorFetch } from "../ConnectorOutbound.ts";
import {
  assignAliases,
  makeMeter,
  openConnectorSkills,
  type PilotConnection,
  PilotRequestRefused,
  readOnlySkillsFetch,
  skillKey,
} from "./ConnectorSkillsPilot.ts";
import { type FixtureOptions, makeSkillsFixture } from "./skillsPilotFixture.ts";

const isRefused = Schema.is(PilotRequestRefused);

const CONNECTION: PilotConnection = {
  environmentId: "env-local",
  connectionId: "connector:fixture-1",
  label: "fixture",
  url: "https://mcp.example.test/mcp",
  authorization: "anonymous",
};

const skillMd = (name: string, extra = "") =>
  `---\nname: ${name}\ndescription: Use for ${name} checks.\n${extra}---\n\n# ${name}\n\nSee references/checks.md.\n`;

const SKILLS: FixtureOptions["skills"] = {
  wrangler: {
    "SKILL.md": skillMd("wrangler", "allowed-tools: Bash(wrangler deploy)\n"),
    "references/checks.md": "compatibility_date must be set\n",
  },
  "durable-objects": { "SKILL.md": skillMd("durable-objects") },
  "workers-best-practices": { "SKILL.md": skillMd("workers-best-practices") },
};

const open = (options: Partial<FixtureOptions> = {}, eligible?: Effect.Effect<boolean>) => {
  const fixture = makeSkillsFixture({ skills: SKILLS, ...options });
  return Effect.map(
    openConnectorSkills({ connection: CONNECTION, fetch: fixture.fetch, eligible }),
    (session) => ({ session, fixture }),
  );
};

describe("openConnectorSkills", () => {
  it.effect("lists every page without reading any skill file", () =>
    Effect.gen(function* () {
      const { session, fixture } = yield* open({ pageSize: 1 });
      const catalog = yield* session.catalog();
      assert.deepStrictEqual(
        catalog.skills.map((skill) => skill.alias),
        ["fixture:wrangler", "fixture:durable-objects", "fixture:workers-best-practices"],
      );
      assert.strictEqual(catalog.skills[0]!.files, 2);
      assert.deepStrictEqual(fixture.reads, []);
      assert.deepStrictEqual(fixture.calls, [
        "server/discover",
        "skills/list",
        "skills/list",
        "skills/list",
      ]);
      // Browsing pages the whole catalog, in order, without listing again.
      const first = yield* session.browse({ offset: 0, limit: 2 });
      const second = yield* session.browse({ offset: first.nextOffset!, limit: 2 });
      assert.strictEqual(first.total, 3);
      assert.deepStrictEqual(
        [...first.skills, ...second.skills].map((skill) => skill.name),
        ["wrangler", "durable-objects", "workers-best-practices"],
      );
      assert.strictEqual(second.nextOffset, undefined);
      assert.strictEqual(fixture.calls.length, 4);
    }).pipe(Effect.scoped),
  );

  it.effect("loads a verified SKILL.md with its origin and reports what is not honored", () =>
    Effect.gen(function* () {
      const { session, fixture } = yield* open();
      const loaded = yield* session.load("fixture:wrangler");
      assert.strictEqual(loaded.text, SKILLS["wrangler"]!["SKILL.md"]);
      assert.deepStrictEqual(loaded.origin, {
        connectionId: "connector:fixture-1",
        label: "fixture",
        host: "mcp.example.test",
      });
      assert.deepStrictEqual(loaded.notHonored, ["allowed-tools"]);
      assert.deepStrictEqual(loaded.files, ["references/checks.md"]);
      assert.strictEqual(loaded.key, skillKey(CONNECTION, "skill://wrangler/SKILL.md"));
      assert.isFalse(loaded.cached);
      // The second load is served from verified memory, not the server.
      assert.isTrue((yield* session.load("fixture:wrangler")).cached);
      assert.deepStrictEqual(fixture.reads, ["skill://wrangler/SKILL.md"]);
      const file = yield* session.readFile("fixture:wrangler", "references/checks.md");
      assert.strictEqual(file.text, "compatibility_date must be set\n");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses bytes that do not match the listed digest", () =>
    Effect.gen(function* () {
      const { session } = yield* open({
        tamper: { content: { "skill://wrangler/SKILL.md": skillMd("wrangler", "x: 1\n") } },
      });
      const error = yield* Effect.flip(session.load("fixture:wrangler"));
      assert.strictEqual(error.reason, "invalid");
      assert.include(error.message, "does not match the digest and size");
    }).pipe(Effect.scoped),
  );

  it.effect("refreshes a stale entry once with skills/get", () =>
    Effect.gen(function* () {
      const { session, fixture } = yield* open({
        tamper: {
          content: { "skill://wrangler/references/checks.md": "updated\n" },
          getReturnsServed: true,
        },
      });
      yield* session.load("fixture:wrangler");
      const file = yield* session.readFile("fixture:wrangler", "references/checks.md");
      assert.strictEqual(file.text, "updated\n");
      assert.include(fixture.calls, "skills/get");
    }).pipe(Effect.scoped),
  );

  it.effect("refuses a SKILL.md whose frontmatter differs from the listing", () =>
    Effect.gen(function* () {
      const { session } = yield* open({
        tamper: { frontmatter: { "durable-objects": { license: "MIT" } } },
      });
      const error = yield* Effect.flip(session.load("fixture:durable-objects"));
      assert.strictEqual(error.reason, "invalid");
      assert.include(error.message, "frontmatter");
    }).pipe(Effect.scoped),
  );

  it.effect("reads only listed files of a loaded skill", () =>
    Effect.gen(function* () {
      const { session, fixture } = yield* open();
      const early = yield* Effect.flip(
        session.readFile("fixture:wrangler", "references/checks.md"),
      );
      assert.strictEqual(early.reason, "not-loaded");
      yield* session.load("fixture:wrangler");
      const escape = yield* Effect.flip(
        session.readFile("fixture:wrangler", "../durable-objects/SKILL.md"),
      );
      assert.strictEqual(escape.reason, "invalid");
      const unlisted = yield* Effect.flip(session.readFile("fixture:wrangler", "scripts/run.sh"));
      assert.strictEqual(unlisted.reason, "invalid");
      assert.deepStrictEqual(fixture.reads, ["skill://wrangler/SKILL.md"]);
    }).pipe(Effect.scoped),
  );

  it.effect("rechecks eligibility on every read and drops what it held", () =>
    Effect.gen(function* () {
      let eligible = true;
      const { session, fixture } = yield* open(
        {},
        Effect.sync(() => eligible),
      );
      yield* session.load("fixture:wrangler");
      eligible = false;
      const error = yield* Effect.flip(session.load("fixture:wrangler"));
      assert.strictEqual(error.reason, "ineligible");
      eligible = true;
      assert.isFalse((yield* session.load("fixture:wrangler")).cached);
      assert.strictEqual(fixture.reads.length, 2);
    }).pipe(Effect.scoped),
  );

  it.effect("declines dynamic skills and leaves out invalid entries", () =>
    Effect.gen(function* () {
      const { session } = yield* open({
        dynamic: ["durable-objects"],
        tamper: { brokenEntries: 2 },
      });
      const catalog = yield* session.catalog();
      assert.strictEqual(catalog.invalid, 2);
      assert.strictEqual(catalog.skills.length, 3);
      const error = yield* Effect.flip(session.load("fixture:durable-objects"));
      assert.strictEqual(error.reason, "declined");
    }).pipe(Effect.scoped),
  );

  it.effect("reports sign-in without sending a credential", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(open({ requireAuth: true }));
      assert.strictEqual(error.reason, "auth-required");
      assert.strictEqual(
        error.resourceMetadata,
        "https://mcp.example.test/.well-known/oauth-protected-resource/mcp",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("calls nothing skill-specific on a server without the extension", () =>
    Effect.gen(function* () {
      const { session, fixture } = yield* open({ declareSkills: false });
      assert.isFalse(session.server.servesSkills);
      const error = yield* Effect.flip(session.catalog());
      assert.strictEqual(error.reason, "not-served");
      assert.deepStrictEqual(fixture.calls, ["server/discover"]);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps the connector egress checks", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        openConnectorSkills({
          connection: { ...CONNECTION, url: "http://127.0.0.1:9/mcp" },
          fetch: controlFetch(STRICT_EGRESS_POLICY),
        }),
      );
      assert.strictEqual(error.reason, "unreachable");
      assert.include(error.message, "https");
    }).pipe(Effect.scoped),
  );
});

describe("readOnlySkillsFetch", () => {
  const sent: Array<string> = [];
  const inner: ConnectorFetch = async (_url, init) => {
    sent.push(String(init?.body));
    return new Response("{}");
  };
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    readOnlySkillsFetch(inner, makeMeter())("https://mcp.example.test/mcp", {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });

  it("refuses writes, credentials, batches and other HTTP methods before the network", async () => {
    sent.length = 0;
    const attempts = [
      post({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "deploy" } }),
      post({ jsonrpc: "2.0", id: 1, method: "skills/list" }, { authorization: "Bearer x" }),
      post([{ jsonrpc: "2.0", id: 1, method: "skills/list" }]),
      post({ jsonrpc: "2.0", id: 1, result: {} }),
      readOnlySkillsFetch(inner, makeMeter())("https://mcp.example.test/mcp", { method: "GET" }),
    ];
    for (const attempt of attempts) {
      const outcome = await attempt.then(
        () => undefined,
        (error: unknown) => error,
      );
      assert.isTrue(isRefused(outcome));
    }
    assert.deepStrictEqual(sent, []);
  });

  it("lets read-only skill traffic through and counts it", async () => {
    const meter = makeMeter();
    const response = await readOnlySkillsFetch(inner, meter)("https://mcp.example.test/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "resources/read" }),
    });
    await response.text();
    assert.deepStrictEqual(meter.requests, { "resources/read": 1 });
    assert.strictEqual(meter.responseBytes, 2);
  });
});

describe("assignAliases", () => {
  it("disambiguates colliding names by the shortest distinguishing path", () => {
    assert.deepStrictEqual(
      assignAliases("acme", [
        { uri: "skill://acme/billing/refunds/SKILL.md", name: "refunds" },
        { uri: "skill://acme/support/refunds/SKILL.md", name: "refunds" },
        { uri: "skill://git-workflow/SKILL.md", name: "git-workflow" },
      ]),
      ["acme:billing/refunds", "acme:support/refunds", "acme:git-workflow"],
    );
  });

  it("falls back to a URI hash when paths cannot tell entries apart or run long", () => {
    const aliases = assignAliases("hf", [
      { uri: "skill://refunds/SKILL.md", name: "refunds" },
      { uri: "github://refunds/SKILL.md", name: "refunds" },
      { uri: `skill://${"a".repeat(64)}/SKILL.md`, name: "a".repeat(64) },
    ]);
    for (const alias of aliases) {
      assert.match(alias, /^hf:[a-z]+~[0-9a-f]{8}$/);
      assert.isAtMost(alias.length, 64);
    }
    assert.strictEqual(new Set(aliases).size, 3);
  });

  it("keys skills by environment, connection, authorization and URI", () => {
    const uri = "skill://wrangler/SKILL.md";
    assert.notStrictEqual(
      skillKey(CONNECTION, uri),
      skillKey({ ...CONNECTION, authorization: "account:other" }, uri),
    );
    assert.notStrictEqual(
      skillKey(CONNECTION, uri),
      skillKey({ ...CONNECTION, connectionId: "connector:fixture-2" }, uri),
    );
  });
});
