// oxlint-disable effecttsgo/node-builtin-import -- native codesign verification runs only on signed macOS builds.
import { SCIENT_DESKTOP_IDENTITY } from "@t3tools/shared/scientDesktopIdentity";
import { publicationDigest } from "@t3tools/shared/scientPublicationArtifact";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { sign as signApplication, type SignOptions } from "@electron/osx-sign";

import { MAC_PREVIEW_BUNDLE } from "./lib/conversation-preview-build.ts";

const previewEntitlements = NodePath.resolve(
  import.meta.dirname,
  "../native/conversation-preview/macos/ScientConversationQuickLook.entitlements",
);
const previewExecutableName = "ScientConversationQuickLook";
const publicationEntitlements = NodePath.resolve(
  import.meta.dirname,
  "../native/file-exchange/entitlements.mac.plist",
);
const updateHelperEntitlements = NodePath.resolve(
  import.meta.dirname,
  "../native/mac-update-helper/entitlements.mac.plist",
);

function publicationPath(app: string): string {
  return NodePath.resolve(app, "Contents/Resources/file-exchange/scient-file-publication");
}

function updateHelperPath(app: string): string {
  return NodePath.resolve(app, "Contents/Resources/update-helper/scient-update-helper");
}

export function verifySignedMacUpdateHelper(app: string): void {
  const helper = updateHelperPath(app);
  if (!NodeFS.existsSync(helper)) return;
  const result = NodeChildProcess.spawnSync("codesign", ["--verify", "--strict", helper], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (result.status !== 0 || signingTeam(helper) !== signingTeam(app)) {
    throw new Error("macOS update helper signature does not match the app.");
  }
}

export function verifySignedFilePublication(app: string): void {
  const helper = publicationPath(app);
  if (!NodeFS.existsSync(helper)) {
    if (process.env.SCIENT_FILE_PUBLICATION_EXPECTED === "1")
      throw new Error("Missing required file publication helper in packaged app.");
    return;
  }
  const result = NodeChildProcess.spawnSync("codesign", ["--verify", "--strict", helper], {
    encoding: "utf8",
    timeout: 10_000,
  });
  if (result.status !== 0 || signingTeam(helper) !== signingTeam(app))
    throw new Error("File publication helper signature does not match the app.");
}

function previewPaths(app: string): { extension: string; executable: string } {
  const extension = NodePath.resolve(app, "Contents", "PlugIns", MAC_PREVIEW_BUNDLE);
  return {
    extension,
    executable: NodePath.join(extension, "Contents", "MacOS", previewExecutableName),
  };
}

export function conversationPreviewSignOptions(options: SignOptions): SignOptions {
  const { extension, executable } = previewPaths(options.app);
  if (!NodeFS.existsSync(extension)) return options;
  if (!NodeFS.existsSync(executable)) {
    throw new Error(`Missing conversation Quick Look executable: ${executable}`);
  }
  const priorOptionsForFile = options.optionsForFile;
  return {
    ...options,
    binaries: [...new Set([...(options.binaries ?? []), extension])],
    optionsForFile: (filePath, context) => {
      return NodePath.resolve(filePath) === extension || NodePath.resolve(filePath) === executable
        ? { entitlements: previewEntitlements }
        : (priorOptionsForFile?.(filePath, context) ?? {});
    },
  };
}

function verifyPreviewEntitlements(target: string, team: string, bundleId: string): void {
  const signed = NodeChildProcess.spawnSync(
    "codesign",
    ["-d", "--entitlements", "-", "--xml", target],
    { encoding: "utf8" },
  );
  if (signed.status !== 0 || !signed.stdout) {
    throw new Error(`Cannot inspect signed conversation Quick Look entitlements: ${target}`);
  }
  const converted = NodeChildProcess.spawnSync("plutil", ["-convert", "json", "-o", "-", "-"], {
    encoding: "utf8",
    input: signed.stdout,
  });
  if (converted.status !== 0) {
    throw new Error(`Invalid signed conversation Quick Look entitlements: ${target}`);
  }
  let entitlements: unknown;
  try {
    entitlements = JSON.parse(converted.stdout);
  } catch {
    throw new Error(`Invalid signed conversation Quick Look entitlements: ${target}`);
  }
  if (!entitlements || typeof entitlements !== "object" || Array.isArray(entitlements)) {
    throw new Error(`Unsafe signed conversation Quick Look entitlements: ${target}`);
  }
  const values = entitlements as Record<string, unknown>;
  const applicationId = `${team}.${bundleId}`;
  const safe =
    values["com.apple.security.app-sandbox"] === true &&
    values["com.apple.security.files.user-selected.read-only"] === true &&
    Object.entries(values).every(([key, value]) => {
      switch (key) {
        case "com.apple.security.app-sandbox":
        case "com.apple.security.files.user-selected.read-only":
          return value === true;
        case "application-identifier":
        case "com.apple.application-identifier":
          return value === applicationId;
        case "com.apple.developer.team-identifier":
          return value === team;
        case "com.apple.security.get-task-allow":
          return value === false;
        default:
          return false;
      }
    });
  if (!safe) {
    throw new Error(`Unsafe signed conversation Quick Look entitlements: ${target}`);
  }
}

function signingTeam(bundle: string): string {
  const result = NodeChildProcess.spawnSync("codesign", ["-dv", "--verbose=4", bundle], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`Cannot inspect macOS signature: ${bundle}`);
  const team = /(?:^|\n)TeamIdentifier=([^\n]+)/u.exec(`${result.stdout}${result.stderr}`)?.[1];
  if (!team || team === "not set") throw new Error(`Missing signing team for ${bundle}`);
  return team;
}

function bundleIdentifier(bundle: string): string {
  return NodeChildProcess.execFileSync(
    "plutil",
    [
      "-extract",
      "CFBundleIdentifier",
      "raw",
      "-o",
      "-",
      NodePath.join(bundle, "Contents", "Info.plist"),
    ],
    { encoding: "utf8" },
  ).trim();
}

export function verifySignedConversationPreview(app: string): void {
  const { extension, executable } = previewPaths(app);
  if (!NodeFS.existsSync(extension)) {
    if (process.env.SCIC_PREVIEW_EXPECTED === "1") {
      throw new Error(`Missing qualified conversation Quick Look extension: ${extension}`);
    }
    return;
  }
  const parentId = bundleIdentifier(app);
  const childId = bundleIdentifier(extension);
  if (
    !childId.startsWith(`${parentId}.`) ||
    (process.env.SCIC_PREVIEW_EXPECTED_BUNDLE_ID &&
      childId !== process.env.SCIC_PREVIEW_EXPECTED_BUNDLE_ID)
  ) {
    throw new Error(
      `Conversation Quick Look bundle ID ${childId} is not the expected child of ${parentId}.`,
    );
  }
  for (const bundle of [executable, extension, app]) {
    const result = NodeChildProcess.spawnSync("codesign", ["--verify", "--strict", bundle], {
      encoding: "utf8",
    });
    if (result.status !== 0)
      throw new Error(`macOS signature verification failed for ${bundle}: ${result.stderr}`);
  }
  const extensionTeam = signingTeam(extension);
  if (extensionTeam !== signingTeam(executable) || extensionTeam !== signingTeam(app)) {
    throw new Error(
      "The conversation Quick Look extension and parent app have different signing teams.",
    );
  }
  verifyPreviewEntitlements(executable, extensionTeam, childId);
  verifyPreviewEntitlements(extension, extensionTeam, childId);
}

const DATA_DIRECTORIES = [
  "/Contents/Resources/server-compile-cache/",
  "/Contents/Resources/app.asar.unpacked/apps/server/dist/client/assets/",
];

// Thin and universal Mach-O magic numbers in either byte order.
const MACH_O_MAGICS = new Set([
  0xfeedface, 0xcefaedfe, 0xfeedfacf, 0xcffaedfe, 0xcafebabe, 0xbebafeca, 0xcafebabf, 0xbfbafeca,
]);

function isMachO(file: string): boolean {
  const descriptor = NodeFS.openSync(file, "r");
  try {
    const magic = Buffer.alloc(4);
    return (
      NodeFS.readSync(descriptor, magic, 0, 4, 0) === 4 && MACH_O_MAGICS.has(magic.readUInt32BE())
    );
  } finally {
    NodeFS.closeSync(descriptor);
  }
}

// osx-sign gives every binary-looking file its own timestamped signature. The app's signature
// already seals its resources, so hundreds of data files only cost about 35s per build.
function isSealedDataFile(file: string): boolean {
  return DATA_DIRECTORIES.some((directory) => file.includes(directory)) && !isMachO(file);
}

export default async function sign(options: SignOptions): Promise<void> {
  const helper = publicationPath(options.app);
  if (NodeFS.existsSync(helper)) {
    if (!options.identity)
      throw new Error("Signing the publication helper requires an explicit identity.");
    NodeChildProcess.execFileSync("codesign", [
      "--force",
      "--sign",
      options.identity,
      "--options",
      "runtime",
      "--entitlements",
      publicationEntitlements,
      ...(options.identity === "-" ? [] : ["--timestamp"]),
      ...(options.keychain ? ["--keychain", options.keychain] : []),
      helper,
    ]);
    const receipt = NodePath.join(NodePath.dirname(helper), "publication-artifact.json");
    NodeFS.writeFileSync(
      receipt,
      JSON.stringify({
        ...JSON.parse(NodeFS.readFileSync(receipt, "utf8")),
        sha256: publicationDigest(NodeFS.readFileSync(helper)),
      }) + "\n",
    );
  }
  const updateHelper = updateHelperPath(options.app);
  const hasUpdateHelper = NodeFS.existsSync(updateHelper);
  if (hasUpdateHelper) {
    if (!options.identity)
      throw new Error("Signing the macOS update helper requires an explicit identity.");
    NodeChildProcess.execFileSync("codesign", [
      "--force",
      "--sign",
      options.identity,
      "--options",
      "runtime",
      "--entitlements",
      updateHelperEntitlements,
      ...(options.identity === "-" ? [] : ["--timestamp"]),
      ...(options.keychain ? ["--keychain", options.keychain] : []),
      updateHelper,
    ]);
    const receipt = NodePath.join(NodePath.dirname(updateHelper), "helper-artifact.json");
    if (NodeFS.existsSync(receipt)) {
      NodeFS.writeFileSync(
        receipt,
        JSON.stringify({
          ...JSON.parse(NodeFS.readFileSync(receipt, "utf8")),
          sha256: publicationDigest(NodeFS.readFileSync(updateHelper)),
        }) + "\n",
      );
    }
  }
  const configured = conversationPreviewSignOptions(options);
  if (!NodeFS.existsSync(helper) && process.env.SCIENT_FILE_PUBLICATION_EXPECTED === "1")
    throw new Error("Missing required file publication helper in packaged app.");
  const { ignore } = configured;
  const publicationHelper = NodeFS.existsSync(helper);
  await signApplication({
    ...configured,
    optionsForFile: (file, context) =>
      file.includes(".credentials.xpc/") || file.endsWith(".credentials.xpc")
        ? {
            hardenedRuntime: true,
            entitlements: NodePath.resolve(
              import.meta.dirname,
              "../native/credentials/entitlements.plist",
            ),
          }
        : (configured.optionsForFile?.(file, context) ?? {}),
    // Seal the final receipt without signing the helpers a second time.
    ignore: (file) =>
      (publicationHelper && NodePath.resolve(file) === helper) ||
      (hasUpdateHelper && NodePath.resolve(file) === updateHelper) ||
      isSealedDataFile(file) ||
      (typeof ignore === "function"
        ? ignore(file)
        : [ignore ?? []].flat().some((pattern) => file.match(pattern) !== null)),
    batchCodesignCalls: true,
  });
  const appId = SCIENT_DESKTOP_IDENTITY.appId;
  const identifier = appId + ".credentials";
  const service = NodePath.join(options.app, "Contents/XPCServices", identifier + ".xpc");
  const bridge = NodePath.join(options.app, "Contents/Frameworks/ScientCredentials.dylib");
  if (bundleIdentifier(options.app) !== appId || bundleIdentifier(service) !== identifier)
    throw new Error("Unexpected Scient Credentials identity.");
  const team = signingTeam(options.app);
  // Match Protocol.swift against the signed code. Info.plist alone cannot prove XPC will accept it.
  for (const [file, id] of [
    [options.app, appId],
    [service, identifier],
  ] as const) {
    NodeChildProcess.execFileSync("codesign", [
      "--verify",
      "--strict",
      "--test-requirement",
      `=anchor apple generic and identifier ${JSON.stringify(id)} and certificate leaf[subject.OU] = ${JSON.stringify(team)}`,
      file,
    ]);
  }
  NodeChildProcess.execFileSync("codesign", ["--verify", "--strict", bridge]);
  if (signingTeam(service) !== team || signingTeam(bridge) !== team)
    throw new Error("Scient Credentials signature does not match the app.");
  verifySignedConversationPreview(options.app);
  verifySignedFilePublication(options.app);
  verifySignedMacUpdateHelper(options.app);
}
