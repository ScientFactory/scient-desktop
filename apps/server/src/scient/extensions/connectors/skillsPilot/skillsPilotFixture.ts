// oxlint-disable effecttsgo/node-builtin-import -- The fixture digests file bytes synchronously.
/**
 * An in-memory MCP server (`2026-07-28`, stateless) serving skills the way Cloudflare's API server
 * does (cloudflare/mcp `src/skills/handlers.ts`): full manifests, one page unless `pageSize` is
 * set, public cache hints, no `directoryRead`. For the pilot's tests and its `--fixture-dir` mode;
 * no network. `tamper` serves bytes or entries that break the extension's rules.
 */
import * as NodeCrypto from "node:crypto";

import * as Result from "effect/Result";
import * as Yaml from "effect/encoding/Yaml";

import type { ConnectorFetch } from "../ConnectorOutbound.ts";

export interface FixtureOptions {
  /** Skill path (`<prefix>/<name>`) → file path relative to the skill → content. */
  readonly skills: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly pageSize?: number | undefined;
  /** Answer 401 with Cloudflare's `WWW-Authenticate` unless a bearer token is sent. */
  readonly requireAuth?: boolean | undefined;
  readonly declareSkills?: boolean | undefined;
  /** Skill paths whose entry is served with `resources: "dynamic"`. */
  readonly dynamic?: ReadonlyArray<string> | undefined;
  readonly tamper?:
    | {
        /** Served bytes differ from the listed digest for these URIs. */
        readonly content?: Readonly<Record<string, string>> | undefined;
        /** The listed frontmatter for these skill paths gains these fields. */
        readonly frontmatter?:
          | Readonly<Record<string, Readonly<Record<string, unknown>>>>
          | undefined;
        /** The listing lists this many extra entries with no SKILL.md in the manifest. */
        readonly brokenEntries?: number | undefined;
        /** `skills/get` returns the served bytes' true digests (a refreshed entry). */
        readonly getReturnsServed?: boolean | undefined;
      }
    | undefined;
}

export interface Fixture {
  readonly fetch: ConnectorFetch;
  /** Every JSON-RPC method received, in order. */
  readonly calls: Array<string>;
  /** Every URI read with `resources/read`, in order. */
  readonly reads: Array<string>;
}

const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const CACHE = { ttlMs: 60 * 60 * 1000, cacheScope: "public" } as const;
const SERVER_INFO = { name: "skills-fixture", version: "1" };

const sha256 = (text: string) =>
  `sha256:${NodeCrypto.createHash("sha256").update(text, "utf8").digest("hex")}`;

const frontmatterOf = (markdown: string): Record<string, unknown> => {
  const block = FRONTMATTER.exec(markdown)?.[1];
  if (block === undefined) throw new Error("SKILL.md has no frontmatter");
  const parsed = Yaml.parse(block);
  if (Result.isFailure(parsed)) throw new Error("SKILL.md frontmatter is not YAML");
  return JSON.parse(JSON.stringify(parsed.success)) as Record<string, unknown>;
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const makeSkillsFixture = (options: FixtureOptions): Fixture => {
  const calls: Array<string> = [];
  const reads: Array<string> = [];
  const files = new Map<string, string>();
  const tampered = options.tamper?.content ?? {};

  const entryFor = (path: string, served: boolean) => {
    const skill = options.skills[path]!;
    const uri = `skill://${path}/SKILL.md`;
    const frontmatter = {
      ...frontmatterOf(skill["SKILL.md"]!),
      ...options.tamper?.frontmatter?.[path],
    };
    const resources = (options.dynamic ?? []).includes(path)
      ? ("dynamic" as const)
      : Object.entries(skill).map(([file, content]) => {
          const fileUri = `skill://${path}/${file}`;
          const bytes = served ? (tampered[fileUri] ?? content) : content;
          return { uri: fileUri, digest: sha256(bytes), size: Buffer.byteLength(bytes, "utf8") };
        });
    return { uri, frontmatter, resources };
  };

  for (const [path, skill] of Object.entries(options.skills)) {
    for (const [file, content] of Object.entries(skill)) {
      const uri = `skill://${path}/${file}`;
      files.set(uri, tampered[uri] ?? content);
    }
  }

  const listing = () => {
    const entries: Array<unknown> = Object.keys(options.skills).map((path) =>
      entryFor(path, false),
    );
    for (let index = 0; index < (options.tamper?.brokenEntries ?? 0); index += 1) {
      entries.push({
        uri: `skill://broken-${index}/SKILL.md`,
        frontmatter: { name: `broken-${index}`, description: "No SKILL.md in its manifest." },
        resources: [],
      });
    }
    return entries;
  };

  const handle = (message: {
    readonly id?: unknown;
    readonly method?: unknown;
    readonly params?: Record<string, unknown>;
  }) => {
    const id = message.id;
    const reply = (result: Record<string, unknown>) =>
      json({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } });
    const invalid = (text: string) =>
      json({ jsonrpc: "2.0", id, error: { code: -32602, message: text } });
    const params = message.params ?? {};
    switch (message.method) {
      case "server/discover":
        return reply({
          supportedVersions: ["2026-07-28"],
          capabilities: {
            resources: {},
            ...(options.declareSkills === false
              ? {}
              : { extensions: { "io.modelcontextprotocol/skills": {} } }),
          },
          ttlMs: 0,
          cacheScope: "private",
          _meta: { "io.modelcontextprotocol/serverInfo": SERVER_INFO },
        });
      case "skills/list": {
        const all = listing();
        const size = options.pageSize ?? all.length;
        const start = typeof params.cursor === "string" ? Number(params.cursor) : 0;
        const next = start + size;
        return reply({
          skills: all.slice(start, next),
          ...(next < all.length ? { nextCursor: String(next) } : {}),
          ...CACHE,
        });
      }
      case "skills/get": {
        const uri = String(params.uri);
        const path = uri.startsWith("skill://") ? uri.slice(8, -"/SKILL.md".length) : "";
        if (options.skills[path] === undefined) return invalid(`No skill is served at ${uri}`);
        return reply({
          skill: entryFor(path, options.tamper?.getReturnsServed === true),
          ...CACHE,
        });
      }
      case "resources/read": {
        const uri = String(params.uri);
        reads.push(uri);
        const text = files.get(uri);
        if (text === undefined) {
          return json({
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: `No resource is served at ${uri}` },
          });
        }
        const mimeType = uri.endsWith(".md") ? "text/markdown" : "text/plain";
        return reply({ contents: [{ uri, mimeType, text }], ...CACHE });
      }
      default:
        return json({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${String(message.method)}` },
        });
    }
  };

  const fetch: ConnectorFetch = async (_url, init) => {
    const headers = new Headers(init?.headers);
    if (options.requireAuth === true && !headers.has("authorization")) {
      return new Response(null, {
        status: 401,
        headers: {
          "www-authenticate":
            'Bearer realm="OAuth", resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource/mcp", scope="user:read account:read"',
        },
      });
    }
    const raw = init?.body;
    const text =
      typeof raw === "string"
        ? raw
        : raw instanceof Uint8Array
          ? new TextDecoder().decode(raw)
          : "";
    const message = JSON.parse(text) as Parameters<typeof handle>[0];
    calls.push(String(message.method));
    return handle(message);
  };

  return { fetch, calls, reads };
};
