// oxlint-disable effecttsgo/node-builtin-import -- A developer CLI reads a fixture directory.
/**
 * Connector skills pilot as JSON evidence; never part of startup. `--url <mcp>` goes through the
 * connector egress checks with no credential; `--fixture-dir <dir>` serves local skills in memory.
 * Run from apps/server: node scripts/connector-skills-pilot.ts --url <public MCP URL>.
 */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import * as Effect from "effect/Effect";

import {
  controlFetch,
  egressPolicyFor,
} from "../src/scient/extensions/connectors/ConnectorOutbound.ts";
import {
  openConnectorSkills,
  type PilotConnection,
  timed,
} from "../src/scient/extensions/connectors/skillsPilot/ConnectorSkillsPilot.ts";
import { makeSkillsFixture } from "../src/scient/extensions/connectors/skillsPilot/skillsPilotFixture.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    url: { type: "string" },
    "fixture-dir": { type: "string" },
    label: { type: "string" },
    protocol: { type: "string", default: "2026-07-28" },
    load: { type: "string", multiple: true, default: [] },
    file: { type: "string", multiple: true, default: [] },
    print: { type: "boolean", default: false },
  },
});

/** Every file under `dir`, as paths relative to it. */
const walk = (dir: string, prefix = ""): Array<string> =>
  NodeFS.readdirSync(NodePath.join(dir, prefix), { withFileTypes: true }).flatMap((entry) => {
    const relative = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    return entry.isDirectory() ? walk(dir, relative) : [relative];
  });

/** Each directory under `root` holding a SKILL.md, with its text files. */
const readSkillsDir = (root: string) => {
  const skills: Record<string, Record<string, string>> = {};
  for (const entry of NodeFS.readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const dir = NodePath.join(root, entry.name);
    if (!NodeFS.existsSync(NodePath.join(dir, "SKILL.md"))) continue;
    skills[entry.name] = Object.fromEntries(
      walk(dir).map((file) => [file, NodeFS.readFileSync(NodePath.join(dir, file), "utf8")]),
    );
  }
  return skills;
};

const fixtureDir = values["fixture-dir"];
const url = values.url ?? "https://skills-fixture.invalid/mcp";
if (values.url === undefined && fixtureDir === undefined) {
  process.stderr.write("Pass --url <mcp server> or --fixture-dir <skills directory>.\n");
  process.exit(2);
}
const fetch =
  fixtureDir === undefined
    ? controlFetch(egressPolicyFor(url, { type: "url" }))
    : makeSkillsFixture({ skills: readSkillsDir(fixtureDir) }).fetch;
const label =
  values.label ??
  (fixtureDir === undefined
    ? (new URL(url).hostname.split(".").at(-2) ?? "public").replace(/[^a-z0-9-]/g, "-")
    : "fixture");
const connection: PilotConnection = {
  environmentId: "local",
  connectionId: `pilot:${label}`,
  label,
  url,
  authorization: "anonymous",
};

const program = Effect.gen(function* () {
  const opened = yield* timed(
    openConnectorSkills({
      connection,
      fetch,
      protocol: values.protocol === "2025-11-25" ? "2025-11-25" : "2026-07-28",
    }),
  );
  const session = opened.value;
  const listed = yield* timed(session.catalog());
  const catalogBytes = session.meter.responseBytes;
  const loads = [];
  for (const alias of values.load) {
    const result = yield* timed(Effect.result(session.load(alias)));
    loads.push(
      result.value._tag === "Success"
        ? {
            alias,
            ms: result.ms,
            uri: result.value.success.uri,
            digest: result.value.success.digest,
            size: result.value.success.size,
            notHonored: result.value.success.notHonored,
            files: result.value.success.files,
            ...(values.print ? { text: result.value.success.text } : {}),
          }
        : { alias, ms: result.ms, error: result.value.failure },
    );
  }
  const files = [];
  for (const spec of values.file) {
    const [alias = "", path = ""] = spec.split("=");
    const result = yield* timed(Effect.result(session.readFile(alias, path)));
    files.push(
      result.value._tag === "Success"
        ? {
            alias,
            path,
            ms: result.ms,
            uri: result.value.success.uri,
            size: result.value.success.size,
          }
        : { alias, path, ms: result.ms, error: result.value.failure },
    );
  }
  return {
    target: fixtureDir === undefined ? url : `fixture:${fixtureDir}`,
    server: session.server,
    openMs: opened.ms,
    catalog: {
      ms: listed.ms,
      count: listed.value.skills.length,
      invalid: listed.value.invalid,
      responseBytes: catalogBytes,
      skills: listed.value.skills.map((skill) => ({
        alias: skill.alias,
        uri: skill.uri,
        files: skill.files,
        bytes: skill.bytes,
        descriptionChars: skill.description.length,
        ...(skill.declined === undefined ? {} : { declined: skill.declined }),
      })),
    },
    loads,
    files,
    meter: session.meter,
  };
});

const exit = await Effect.runPromiseExit(Effect.scoped(program));
if (exit._tag === "Success") {
  process.stdout.write(`${JSON.stringify(exit.value, null, 2)}\n`);
} else {
  process.stdout.write(`${JSON.stringify({ target: url, failure: exit.cause }, null, 2)}\n`);
  process.exitCode = 1;
}
