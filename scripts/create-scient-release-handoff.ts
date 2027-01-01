#!/usr/bin/env node
// oxlint-disable effecttsgo/node-builtin-import -- Standalone release attestation tool runs before an Effect application runtime exists.

import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import {
  assertScientReleaseChannelVersion,
  scientReleaseRepository,
} from "@t3tools/shared/scientRelease";

import { readWindowsSigningAttestation } from "./windows-publication-signing.ts";

interface ReleaseAsset {
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
}

function value(args: ReadonlyArray<string>, flag: string): string {
  const index = args.indexOf(flag);
  const result = index >= 0 ? args[index + 1]?.trim() : undefined;
  if (!result) throw new Error(`${flag} is required.`);
  return result;
}

function repository(args: ReadonlyArray<string>): string {
  const result = value(args, "--repository");
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(result)) {
    throw new Error(`Invalid release repository: '${result}'.`);
  }
  return result;
}

function sha256(path: string): string {
  return NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(path)).digest("hex");
}

export function createScientReleaseHandoff(args: ReadonlyArray<string>): string {
  const assetsDir = NodePath.resolve(value(args, "--assets-dir"));
  const version = value(args, "--version").replace(/^v/u, "");
  const channel = args.includes("--channel") ? value(args, "--channel") : "stable";
  assertScientReleaseChannelVersion(version, channel);
  const distributionRepository = scientReleaseRepository(version);
  const sourceRepository = repository(args);
  const sourceSha = value(args, "--source-sha");
  const sourceTree = value(args, "--source-tree");
  const output = NodePath.resolve(value(args, "--output"));
  // Later publications read this to learn which publisher installed Windows clients pin.
  const windows = args.includes("--windows-signing")
    ? readWindowsSigningAttestation(
        JSON.parse(NodeFS.readFileSync(value(args, "--windows-signing"), "utf8")) as unknown,
      )
    : null;
  const excluded = new Set([NodePath.basename(output), "SHA256SUMS.txt"]);
  const assets: ReleaseAsset[] = NodeFS.readdirSync(assetsDir)
    .filter((name) => !excluded.has(name))
    .map((name) => {
      const path = NodePath.join(assetsDir, name);
      const stat = NodeFS.statSync(path);
      if (!stat.isFile()) throw new Error(`Release asset '${name}' is not a file.`);
      return { name, size: stat.size, sha256: sha256(path) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  if (assets.length === 0) throw new Error("No release assets were found.");

  NodeFS.writeFileSync(
    NodePath.join(assetsDir, "SHA256SUMS.txt"),
    `${assets.map((asset) => `${asset.sha256}  ${asset.name}`).join("\n")}\n`,
  );
  NodeFS.writeFileSync(
    output,
    `${JSON.stringify(
      {
        schemaVersion: 1,
        product: "Scient",
        version,
        tag: `v${version}`,
        distribution: { repository: distributionRepository, channel },
        ...(windows === null
          ? {}
          : {
              windows: windows.signed
                ? { signed: true, publisherName: windows.publisherName }
                : { signed: false },
            }),
        source: {
          repository: sourceRepository,
          commit: sourceSha,
          tree: sourceTree,
        },
        assets,
      },
      null,
      2,
    )}\n`,
  );
  return output;
}

const isMain = process.argv[1]
  ? NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
  : false;
if (isMain) {
  try {
    process.stdout.write(`${createScientReleaseHandoff(process.argv.slice(2))}\n`);
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
