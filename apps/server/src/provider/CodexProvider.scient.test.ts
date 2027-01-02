import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CodexSettings } from "@t3tools/contracts/settings";
import { getProviderOptionCurrentLabel } from "@t3tools/shared/model";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { checkCodexProviderStatus } from "./CodexProvider.ts";

/** Codex serves catalog entitlements by the spawn originator, so the fake records who asked. */
const FAKE_CODEX_APP_SERVER = String.raw`#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const record = (name, value) =>
  fs.writeFileSync(path.join(process.env.CODEX_HOME, name), JSON.stringify(value));
const originator = process.env.CODEX_INTERNAL_ORIGINATOR_OVERRIDE ?? "codex_cli_rs";
// The first answer is the catalog another client left in the shared cache. Codex then refreshes
// that cache with what this originator may use.
let refreshed = false;
const model = (slug, isDefault) => ({
  id: slug, model: slug, displayName: slug, description: "", hidden: false, isDefault,
  defaultReasoningEffort: "high",
  supportedReasoningEfforts: [{ reasoningEffort: "high", description: "" }],
  serviceTiers: [
    { id: "priority", name: "Fast", description: "" },
    ...(refreshed && originator !== "codex_cli_rs" ? [{ id: "ultrafast", name: "Ultrafast", description: "" }] : []),
  ],
});
const write = (message) => process.stdout.write(JSON.stringify(message) + "\n");
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  if (method === "initialize") {
    record("identity.json", { originator, clientInfo: params.clientInfo });
    write({ id, result: { userAgent: "codex/0.162.0", codexHome: process.env.CODEX_HOME, platformFamily: "unix", platformOs: "macos" } });
  } else if (method === "account/read") {
    write({ id, result: { account: { type: "chatgpt", email: "test@example.com", planType: "promax" }, requiresOpenaiAuth: false } });
  } else if (method === "skills/list") {
    write({ id, result: { data: [] } });
  } else if (method === "config/read") {
    record("config-request.json", params);
    const tier = process.env.FAKE_SERVICE_TIER;
    if (tier === undefined) write({ id, error: { code: -32601, message: "unsupported" } });
    else write({ id, result: { config: { service_tier: tier }, origins: {}, layers: null } });
  } else if (method === "model/list") {
    write({ id, result: { data: [model("gpt-6.1-sol", true), model("gpt-6-luna", false)], nextCursor: null } });
    refreshed = true;
    record("models_cache.json", { fetched_at: new Date().toISOString() });
  } else {
    write({ id, error: { code: -32601, message: "unsupported" } });
  }
});
`;

const decodeCodexSettings = Schema.decodeSync(CodexSettings);
const Identity = Schema.fromJsonString(
  Schema.Struct({
    originator: Schema.String,
    clientInfo: Schema.Struct({
      name: Schema.String,
      title: Schema.String,
      version: Schema.String,
    }),
  }),
);
const decodeIdentity = Schema.decodeSync(Identity);

it.layer(NodeServices.layer, { excludeTestServices: true })("Codex catalog discovery", (it) => {
  // Codex's global speed setting does not carry into Scient's picker.
  // A Codex without config/read still lists its models.
  it.effect.each(["fast", "priority", undefined])(
    "keeps the catalog's Standard tier when Codex's own config says %s",
    (tier) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "scient-codex-catalog-" });
        const binaryPath = path.join(dir, "codex");
        yield* fs.writeFileString(binaryPath, FAKE_CODEX_APP_SERVER);
        yield* fs.chmod(binaryPath, 0o755);
        const { CODEX_INTERNAL_ORIGINATOR_OVERRIDE: _ambient, ...environment } = process.env;

        const provider = yield* checkCodexProviderStatus(
          decodeCodexSettings({ binaryPath, homePath: dir }),
          undefined,
          { ...environment, ...(tier === undefined ? {} : { FAKE_SERVICE_TIER: tier }) },
        );

        // Observe the real child spawn and initialize frame, not a stand-in identity. Without the
        // originator, Codex withholds the tiers an account has.
        const { clientInfo, originator } = decodeIdentity(
          yield* fs.readFileString(path.join(dir, "identity.json")),
        );
        assert.equal(originator, "T3 Code");
        assert.include(clientInfo, { name: "t3code_desktop", title: "Scient Desktop" });
        assert.deepEqual(
          JSON.parse(yield* fs.readFileString(path.join(dir, "config-request.json"))),
          {
            includeLayers: false,
          },
        );
        assert.equal(provider.status, "ready");
        assert.deepEqual(
          provider.models.map((model) => [model.slug, model.isDefault === true]),
          [
            ["gpt-6.1-sol", true],
            ["gpt-6-luna", false],
          ],
        );
        for (const model of provider.models) {
          const descriptors = model.capabilities?.optionDescriptors ?? [];
          const serviceTier = descriptors.find((descriptor) => descriptor.id === "serviceTier");
          assert(serviceTier?.type === "select");
          assert.equal(getProviderOptionCurrentLabel(serviceTier), "Standard");
          assert.deepEqual(
            serviceTier.options.map((option) => option.id),
            ["default", "priority", "ultrafast"],
          );
          assert.deepEqual(
            serviceTier.options.filter((option) => option.isDefault).map((option) => option.id),
            ["default"],
          );
          assert.equal(
            descriptors.find((descriptor) => descriptor.id === "reasoningEffort")?.currentValue,
            "high",
          );
        }
      }).pipe(Effect.scoped),
  );
});
