import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as NodeURL from "node:url";
import * as NodeProcess from "node:process";

const root = NodeURL.fileURLToPath(new URL("../../../native/credentials/", import.meta.url));
export function credentialsRevision() {
  const hash = NodeCrypto.createHash("sha256");
  for (const file of [
    NodeURL.fileURLToPath(import.meta.url),
    NodePath.join(root, "entitlements.plist"),
    NodeURL.fileURLToPath(new URL("./sign-development-app.mjs", import.meta.url)),
    ...["Vault", "Protocol", "Service", "Session", "Client"].map((name) =>
      NodePath.join(root, name + ".swift"),
    ),
  ])
    hash.update(NodeFS.readFileSync(file));
  return hash.digest("hex");
}
export function buildCredentials(contents, arch, client) {
  if (!/^com\.scientfactory\.scient(?:\.next\.dev\.[\w.-]+)?$/u.test(client))
    throw new Error("Invalid Scient bundle identifier");
  const service = client + ".credentials";
  const bundle = NodePath.join(contents, "XPCServices", service + ".xpc", "Contents");
  const frameworks = NodePath.join(contents, "Frameworks");
  NodeFS.mkdirSync(NodePath.join(bundle, "MacOS"), { recursive: true });
  NodeFS.mkdirSync(frameworks, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(bundle, "Info.plist"),
    `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${service}</string>
<key>CFBundleExecutable</key><string>Scient Credentials</string>
<key>CFBundleName</key><string>Scient Credentials</string>
<key>CFBundlePackageType</key><string>XPC!</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>XPCService</key><dict><key>JoinExistingSession</key><true/><key>ServiceType</key><string>Application</string><key>RunLoopType</key><string>dispatch_main</string></dict>
</dict></plist>`,
  );
  const temp = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "scient-build-"));
  try {
    const identity = NodePath.join(temp, "Identity.swift");
    NodeFS.writeFileSync(
      identity,
      `enum Identity { static let client = "${client}"; static let service = "${service}" }`,
    );
    const targets = arch === "universal" ? ["arm64", "x86_64"] : [arch === "x64" ? "x86_64" : arch];
    for (const [name, output, options] of [
      [
        "Client",
        NodePath.join(frameworks, "ScientCredentials.dylib"),
        [
          "-emit-library",
          "-Xlinker",
          "-install_name",
          "-Xlinker",
          "@rpath/ScientCredentials.dylib",
        ],
      ],
      [
        "Service",
        NodePath.join(bundle, "MacOS", "Scient Credentials"),
        [NodePath.join(root, "Vault.swift"), NodePath.join(root, "Session.swift")],
      ],
    ]) {
      const slices = targets.map((target) => {
        const path = NodePath.join(temp, name + target);
        NodeChildProcess.execFileSync(
          "/usr/bin/xcrun",
          [
            "swiftc",
            "-O",
            "-swift-version",
            "5",
            "-parse-as-library",
            "-target",
            target + "-apple-macos13.0",
            identity,
            NodePath.join(root, "Protocol.swift"),
            NodePath.join(root, name + ".swift"),
            ...options,
            "-o",
            path,
          ],
          { stdio: "inherit" },
        );
        return path;
      });
      NodeChildProcess.execFileSync("/usr/bin/xcrun", [
        "lipo",
        "-create",
        ...slices,
        "-output",
        output,
      ]);
    }
  } finally {
    NodeFS.rmSync(temp, { recursive: true, force: true });
  }
}

if (NodeProcess.argv[1] === NodeURL.fileURLToPath(import.meta.url))
  buildCredentials(NodeProcess.argv[2], NodeProcess.argv[3], NodeProcess.argv[4]);
