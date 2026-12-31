import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import { afterEach, assert, describe, it } from "vite-plus/test";

import {
  acquireHomeLock,
  assertHomeCheckout,
  claimHomeStart,
  cookieDatabasePath,
  captureIdentity,
  DEV_IDENTITY_ENV,
  homeIsLocked,
  keepLocalAccounts,
  DEV_IDENTITY_MARKER,
  describeImport,
  ensurePortableVault,
  importDevIdentity,
  makeChromiumCookieDecrypter,
  makePortableVault,
  homeAppIsRunning,
  prepareHomeStart,
  previewPartitionDirectory,
  reencryptSecret,
  retireCopiedOAuthGrants,
  scrubAccountsState,
  stopBorrowing,
  seedDevIdentityHome,
  setupHomeCheckout,
  sharedSignInProblem,
  manageDevTrust,
  syncProtectedCheckout,
  vaultProtection,
} from "./dev-identity.mjs";

const temporaryRoots = [];
afterEach(() => {
  for (const root of temporaryRoots.splice(0))
    NodeFS.rmSync(root, { recursive: true, force: true });
});

const scratch = () => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "dev-identity-"));
  temporaryRoots.push(root);
  return root;
};

const write = (path, data) => {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  NodeFS.writeFileSync(path, data);
};
const readJson = (path) => JSON.parse(NodeFS.readFileSync(path, "utf8"));

const encrypt = (key, name, value) => {
  const nonce = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(name));
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), ciphertext]);
};
const decrypt = (key, name, blob) => {
  const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, blob.subarray(1, 13));
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(blob.subarray(13, 29));
  return Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()]);
};

/** A connector credential record as AccountsConnectorCredentials writes it. */
const connectorEnvelope = (kind, material, connectorId = "con_test") => ({
  format: 1,
  version: 1,
  owner: { type: "connector", connectorId },
  kind,
  label: "test",
  material: Buffer.from(
    typeof material === "string" ? material : JSON.stringify(material),
  ).toString("base64"),
});

const PROTOCOL_LINE = "export const DEV_IDENTITY_PROTOCOL = 4;\n";
const noOpenFiles = () => [];
const homeAt = (root) => ({ root, stateDir: NodePath.join(root, "scient-next-dev") });

/** The home's registered checkout, its app data a link to the home, as `setup` leaves it. */
function linkHomeCheckout(root, home) {
  const checkout = NodePath.join(root, "scient-desktop-identity");
  write(NodePath.join(checkout, "scripts", "dev-identity.mjs"), PROTOCOL_LINE);
  NodeFS.mkdirSync(home.root, { recursive: true });
  NodeFS.symlinkSync(home.root, NodePath.join(checkout, ".scient-next"));
  write(NodePath.join(home.root, "dev-identity-home.json"), JSON.stringify({ checkout }));
  return checkout;
}

/** A home whose vault is file-protected, as `seed` leaves it. */
function makeFileVaultHome(root) {
  const home = homeAt(root);
  const secrets = NodePath.join(home.stateDir, "secrets");
  const vault = makePortableVault();
  write(NodePath.join(secrets, "accounts-master-key.bin"), vault.key);
  write(NodePath.join(secrets, "accounts-vault.bin"), vault.sentinel);
  write(
    NodePath.join(secrets, "accounts-state.bin"),
    encrypt(vault.key, "accounts-state", Buffer.from("{}")),
  );
  write(
    NodePath.join(secrets, "custom-model-11111111-1111-4111-8111-111111111111.bin"),
    Buffer.concat([
      Buffer.from([0xff]),
      encrypt(
        vault.key,
        "custom-model-11111111-1111-4111-8111-111111111111",
        Buffer.from("sk-test"),
      ),
    ]),
  );
  write(NodePath.join(secrets, "provider-env-codex-OPENAI_API_KEY.bin"), "plain-value");
  write(NodePath.join(secrets, "server-signing-key.bin"), "home-only");
  write(NodePath.join(secrets, "provider-auth-abc.bin"), "rotating");
  write(
    NodePath.join(home.stateDir, "settings.json"),
    JSON.stringify({
      customModels: [{ id: "m" }],
      providerInstances: { codex: { enabled: true } },
      defaultTheme: "dark",
      projectSettingsOverrides: { "project-1": {} },
    }),
  );
  write(
    NodePath.join(home.stateDir, "scient-extensions.json"),
    JSON.stringify({ formatVersion: 3 }),
  );
  write(NodePath.join(home.stateDir, "connectors", "mine", "connector.json"), "{}");
  write(NodePath.join(home.stateDir, "keybindings.json"), "[]");
  write(
    NodePath.join(home.stateDir, "client-settings.json"),
    JSON.stringify({ browserProfiles: [{ id: "work" }] }),
  );
  write(NodePath.join(home.stateDir, "environment-id"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\n");
  return { home, vault };
}

function makeCookieDatabase(path, rows, version = 24) {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  const database = new NodeSqlite.DatabaseSync(path);
  database.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
  database.exec(
    "CREATE TABLE cookies (host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB)",
  );
  database.prepare("INSERT INTO meta VALUES ('version', ?)").run(String(version));
  const insert = database.prepare("INSERT INTO cookies VALUES (?, ?, ?, ?)");
  for (const row of rows)
    insert.run(row.host, row.name, row.value ?? "", row.encrypted ?? Buffer.alloc(0));
  database.close();
}

const readCookies = (path) => {
  const database = new NodeSqlite.DatabaseSync(path, { readOnly: true });
  try {
    return database
      .prepare("SELECT name, value, length(encrypted_value) AS sealed FROM cookies ORDER BY name")
      .all();
  } finally {
    database.close();
  }
};

describe("importDevIdentity", () => {
  it("starts on its own when there is no home or the home's key is in the Keychain", async () => {
    const root = scratch();
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    assert.equal(
      (
        await importDevIdentity({
          targetStateDir: target,
          home: homeAt(NodePath.join(root, "none")),
        })
      ).status,
      "no-home",
    );

    const home = homeAt(NodePath.join(root, "home"));
    write(NodePath.join(home.stateDir, "secrets", "accounts-vault.bin"), Buffer.from([1, 2, 3]));
    write(NodePath.join(target, "secrets", "accounts-state.bin"), "candidate-own");
    const result = await importDevIdentity({ targetStateDir: target, home });
    assert.equal(result.status, "home-vault-not-portable");
    assert.equal(
      NodeFS.readFileSync(NodePath.join(target, "secrets", "accounts-state.bin"), "utf8"),
      "candidate-own",
    );
    assert.match(describeImport(result), /pnpm dev:identity seed/u);
    assert.equal(
      (
        await importDevIdentity({
          targetStateDir: target,
          home,
          environment: { [DEV_IDENTITY_ENV]: "off" },
        })
      ).status,
      "disabled",
    );
  });

  it("copies the identity families as sets and leaves the install's own secrets", async () => {
    const root = scratch();
    const { home, vault } = makeFileVaultHome(NodePath.join(root, "home"));
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const secrets = NodePath.join(target, "secrets");
    // A candidate that once made its own Keychain vault and model key.
    write(NodePath.join(secrets, "accounts-vault.bin"), Buffer.from([1, 9, 9]));
    write(
      NodePath.join(secrets, "accounts-value-22222222-2222-4222-8222-222222222222.bin"),
      "stale",
    );
    write(NodePath.join(secrets, "custom-model-old.bin"), "stale");
    write(NodePath.join(secrets, "server-signing-key.bin"), "candidate-own");

    const result = await importDevIdentity({ targetStateDir: target, home });

    assert.equal(result.status, "imported");
    assert.deepEqual(NodeFS.readdirSync(secrets).sort(), [
      "accounts-master-key.bin",
      "accounts-state.bin",
      "accounts-vault.bin",
      "custom-model-11111111-1111-4111-8111-111111111111.bin",
      "provider-env-codex-OPENAI_API_KEY.bin",
      "server-signing-key.bin",
    ]);
    assert.equal(
      NodeFS.readFileSync(NodePath.join(secrets, "server-signing-key.bin"), "utf8"),
      "candidate-own",
    );
    assert.equal(vaultProtection(target), "file");
    // The candidate's Keychain vault held nothing of its own, so it gets a new file key.
    const copiedKey = NodeFS.readFileSync(NodePath.join(secrets, "accounts-master-key.bin"));
    assert.equal(copiedKey.length, 32);
    assert.notDeepEqual(copiedKey, vault.key);
    const model = "custom-model-11111111-1111-4111-8111-111111111111";
    assert.equal(
      decrypt(
        copiedKey,
        model,
        NodeFS.readFileSync(NodePath.join(secrets, `${model}.bin`)).subarray(1),
      ).toString(),
      "sk-test",
    );
    assert.equal(
      decrypt(
        copiedKey,
        "accounts-state",
        NodeFS.readFileSync(NodePath.join(secrets, "accounts-state.bin")),
      ).toString(),
      "{}",
    );
    assert.equal(
      NodeFS.statSync(NodePath.join(secrets, "accounts-master-key.bin")).mode & 0o777,
      0o600,
    );
  });

  it("brings the whole profile on the first start and only the identity afterwards", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const target = NodePath.join(root, "candidate", "scient-next-dev");

    const first = await importDevIdentity({ targetStateDir: target, home });
    assert.equal(first.firstStart, true);
    assert.deepEqual(readJson(NodePath.join(target, "settings.json")), {
      customModels: [{ id: "m" }],
      providerInstances: { codex: { enabled: true } },
      defaultTheme: "dark",
    });
    assert.ok(NodeFS.existsSync(NodePath.join(target, "keybindings.json")));
    assert.ok(NodeFS.existsSync(NodePath.join(target, "connectors", "mine", "connector.json")));
    assert.deepEqual(readJson(NodePath.join(target, "client-settings.json")), {
      browserProfiles: [{ id: "work" }],
    });
    assert.equal(readJson(NodePath.join(target, DEV_IDENTITY_MARKER)).status, "imported");

    // The dev app changes its theme and the home changes a model; the next start keeps the theme.
    write(
      NodePath.join(target, "settings.json"),
      JSON.stringify({
        ...readJson(NodePath.join(target, "settings.json")),
        defaultTheme: "light",
        threadSections: ["x"],
      }),
    );
    write(
      NodePath.join(home.stateDir, "settings.json"),
      JSON.stringify({ customModels: [{ id: "n" }], defaultTheme: "dark" }),
    );
    NodeFS.rmSync(NodePath.join(home.stateDir, "connectors"), { recursive: true });

    const second = await importDevIdentity({ targetStateDir: target, home });
    assert.equal(second.firstStart, false);
    assert.deepEqual(readJson(NodePath.join(target, "settings.json")), {
      customModels: [{ id: "n" }],
      defaultTheme: "light",
      threadSections: ["x"],
    });
    assert.equal(NodeFS.existsSync(NodePath.join(target, "connectors")), false);
  });

  it("never imports into the home itself, even through the checkout's symlink", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const checkout = linkHomeCheckout(root, home);
    const leftover = NodePath.join(home.stateDir, "dev-identity-staging", "cookies-x", "Cookies");
    write(leftover, "plain jar from a seed that stopped");
    const result = await importDevIdentity({
      targetStateDir: NodePath.join(checkout, ".scient-next", "scient-next-dev"),
      home,
    });
    assert.equal(result.status, "home");
    assert.equal(NodeFS.existsSync(leftover), false);
  });

  it("refuses a second checkout whose app data is the home", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    linkHomeCheckout(root, home);
    const other = NodePath.join(root, "other", "scient-desktop-identity");
    NodeFS.mkdirSync(other, { recursive: true });
    NodeFS.symlinkSync(home.root, NodePath.join(other, ".scient-next"));
    assert.throws(
      () =>
        assertHomeCheckout({
          checkoutRoot: other,
          stateRoot: NodePath.join(other, ".scient-next"),
          home,
        }),
      /only its own checkout/u,
    );
    const error = await importDevIdentity({
      targetStateDir: NodePath.join(other, ".scient-next", "scient-next-dev"),
      home,
    }).catch((cause) => cause);
    assert.equal(error?.fatal, true);
    // An ordinary checkout is left alone.
    assertHomeCheckout({
      checkoutRoot: root,
      stateRoot: NodePath.join(root, "candidate"),
      home,
    });
  });

  it("sees the protected folders through a differently cased path", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const installedState = NodePath.join(root, "installed", "userdata");
    NodeFS.mkdirSync(installedState, { recursive: true });
    const alias = NodePath.join(root, "INSTALLED", "userdata");
    // Only meaningful where the file system ignores case, as macOS does by default.
    if (!NodeFS.existsSync(alias)) return;
    const result = await importDevIdentity({
      targetStateDir: NodePath.join(alias, "scient-next-dev"),
      home,
      installed: { stateDir: installedState },
    });
    assert.equal(result.status, "refused-target");
    assert.deepEqual(NodeFS.readdirSync(installedState), []);
  });

  it("copies a connector folder again only when it changed on either side", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const from = (...parts) => NodePath.join(home.stateDir, "connectors", ...parts);
    const packages = [".venv", "lib", "python3.13", "site-packages"];
    write(from("big", "server.py"), "1");
    write(from("big", ...packages, "tool-1.0.dist-info", "RECORD"), "1");
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const to = (...parts) => NodePath.join(target, "connectors", ...parts);
    const start = () => importDevIdentity({ targetStateDir: target, home });
    const inode = (name) => NodeFS.statSync(to(name)).ino;
    await start();
    const first = { big: inode("big"), mine: inode("mine") };

    // Running a connector leaves Python caches behind; they are no reason to copy it again.
    write(to("big", "__pycache__", "server.pyc"), "cache");
    await start();
    assert.deepEqual({ big: inode("big"), mine: inode("mine") }, first);

    write(to("big", "server.py"), "edited here");
    await start();
    assert.notEqual(inode("big"), first.big);
    assert.equal(inode("mine"), first.mine);
    assert.equal(NodeFS.readFileSync(to("big", "server.py"), "utf8"), "1");

    // A package update in the home shows as a new name in its package list.
    write(from("big", ...packages, "tool-1.1.dist-info", "RECORD"), "1");
    NodeFS.rmSync(from("mine"), { recursive: true });
    await start();
    assert.ok(NodeFS.existsSync(to("big", ...packages, "tool-1.1.dist-info", "RECORD")));
    assert.equal(NodeFS.existsSync(to("mine")), false);

    // Leftovers of a copy that died are neither copied as connectors nor kept.
    write(from("big.dev-identity-staged", "server.py"), "partial");
    write(to("lost.dev-identity-staged", "server.py"), "partial");
    await start();
    assert.deepEqual(NodeFS.readdirSync(to()), ["big"]);
    assert.equal(NodeFS.readFileSync(to("big", "server.py"), "utf8"), "1");

    // On a case-insensitive volume the old spelling must not remove the new copy.
    NodeFS.renameSync(from("big"), from("Big"));
    await start();
    assert.equal(NodeFS.readFileSync(to("Big", "server.py"), "utf8"), "1");
  });

  it("places website sign-ins in the profiles a new dev app will open, once", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const homeEnvironment = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const partitions = NodePath.join(home.stateDir, "electron-userdata", "Partitions");
    makeCookieDatabase(
      NodePath.join(partitions, previewPartitionDirectory(homeEnvironment), "Cookies"),
      [{ host: ".example.org", name: "session", value: "default-profile" }],
    );
    makeCookieDatabase(
      NodePath.join(partitions, previewPartitionDirectory(homeEnvironment, "work"), "Cookies"),
      [{ host: ".example.org", name: "session", value: "work-profile" }],
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");

    const result = await importDevIdentity({ targetStateDir: target, home });
    const environmentId = NodeFS.readFileSync(
      NodePath.join(target, "environment-id"),
      "utf8",
    ).trim();
    assert.match(environmentId, /^[0-9a-f-]{36}$/u);
    assert.notEqual(environmentId, homeEnvironment);
    assert.equal(result.websiteProfiles, 2);
    const targetPartitions = NodePath.join(target, "electron-userdata", "Partitions");
    assert.deepEqual(
      readCookies(
        NodePath.join(targetPartitions, previewPartitionDirectory(environmentId), "Cookies"),
      ),
      [{ name: "session", value: "default-profile", sealed: 0 }],
    );
    assert.deepEqual(
      readCookies(
        NodePath.join(
          targetPartitions,
          previewPartitionDirectory(environmentId, "work"),
          "Cookies",
        ),
      ),
      [{ name: "session", value: "work-profile", sealed: 0 }],
    );

    // Sign-ins made inside the dev app are not replaced on the next start.
    NodeFS.rmSync(NodePath.join(partitions, previewPartitionDirectory(homeEnvironment)), {
      recursive: true,
    });
    makeCookieDatabase(
      NodePath.join(partitions, previewPartitionDirectory(homeEnvironment), "Cookies"),
      [{ host: ".example.org", name: "session", value: "changed-at-home" }],
    );
    const again = await importDevIdentity({ targetStateDir: target, home });
    assert.equal(again.websiteProfiles, 0);
    assert.deepEqual(
      readCookies(
        NodePath.join(targetPartitions, previewPartitionDirectory(environmentId), "Cookies"),
      ),
      [{ name: "session", value: "default-profile", sealed: 0 }],
    );
  });
});

describe("previewPartitionDirectory", () => {
  it("keeps the default profile's bare environment id and namespaces named profiles", () => {
    const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const digest = (scope) =>
      NodeCrypto.createHash("sha256").update(scope).digest("hex").slice(0, 20);
    assert.equal(previewPartitionDirectory(id), `scient-next-preview-${digest(id)}`);
    assert.equal(previewPartitionDirectory(id, "default"), `scient-next-preview-${digest(id)}`);
    assert.equal(
      previewPartitionDirectory(id, "work"),
      `scient-next-preview-profile-${digest(JSON.stringify([id, "work"]))}`,
    );
  });
});

describe("seedDevIdentityHome", () => {
  function makeInstalledApp(root) {
    const stateDir = NodePath.join(root, "userdata");
    const userData = NodePath.join(root, "Application Support", "scient-next");
    const key = NodeCrypto.randomBytes(32);
    const secrets = NodePath.join(stateDir, "secrets");
    write(
      NodePath.join(secrets, "accounts-vault.bin"),
      Buffer.concat([Buffer.from([1]), encrypt(key, "accounts-vault", Buffer.alloc(0))]),
    );
    write(
      NodePath.join(secrets, "accounts-state.bin"),
      encrypt(key, "accounts-state", Buffer.from('{"accounts":[]}')),
    );
    const valueName = "accounts-value-33333333-3333-4333-8333-333333333333";
    write(
      NodePath.join(secrets, `${valueName}.bin`),
      encrypt(key, valueName, Buffer.from("password")),
    );
    write(
      NodePath.join(secrets, "custom-model-44444444-4444-4444-8444-444444444444.bin"),
      Buffer.concat([
        Buffer.from([0xff]),
        encrypt(key, "custom-model-44444444-4444-4444-8444-444444444444", Buffer.from("sk-live")),
      ]),
    );
    write(NodePath.join(secrets, "overleaf-git-token-b3ZlcmxlYWYuY29t.bin"), "olp_token");
    write(NodePath.join(secrets, "server-signing-key.bin"), "production-only");
    write(
      NodePath.join(stateDir, "settings.json"),
      JSON.stringify({ customModels: [{ id: "m" }], threadSections: ["t"] }),
    );
    write(NodePath.join(stateDir, "client-settings.json"), JSON.stringify({ language: "en" }));
    write(NodePath.join(stateDir, "environment-id"), "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\n");
    const cookieSecret = "cookie-secret";
    const cookieKey = NodeCrypto.pbkdf2Sync(cookieSecret, "saltysalt", 1003, 16, "sha1");
    const sealCookie = (host, value) => {
      const cipher = NodeCrypto.createCipheriv("aes-128-cbc", cookieKey, Buffer.alloc(16, 0x20));
      const plain = Buffer.concat([
        NodeCrypto.createHash("sha256").update(host).digest(),
        Buffer.from(value),
      ]);
      return Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()]);
    };
    makeCookieDatabase(
      NodePath.join(
        userData,
        "Partitions",
        previewPartitionDirectory("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"),
        "Cookies",
      ),
      [
        {
          host: ".journal.org",
          name: "a-session",
          encrypted: sealCookie(".journal.org", "signed-in"),
        },
        { host: ".plain.org", name: "b-plain", value: "kept" },
        { host: ".broken.org", name: "c-broken", encrypted: Buffer.from("v10garbage") },
      ],
    );
    const installed = {
      stateDir,
      userData,
      vaultKeychainAccount: "vault-account",
      cookieKeychains: [
        { service: "Scient Safe Storage", account: "Scient" },
        { service: "scient-next Safe Storage", account: "scient-next Key" },
      ],
    };
    const readKeychain = async (service, account) =>
      service === "Scient Accounts" && account === "vault-account"
        ? key.toString("base64")
        : service === "scient-next Safe Storage" && account === "scient-next Key"
          ? cookieSecret
          : null;
    return { installed, readKeychain, key };
  }

  const fingerprint = (root) => {
    const hash = NodeCrypto.createHash("sha256");
    const walk = (dir) => {
      for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        const path = NodePath.join(dir, entry.name);
        hash.update(path);
        if (entry.isDirectory()) walk(path);
        else hash.update(NodeFS.readFileSync(path));
      }
    };
    walk(root);
    return hash.digest("hex");
  };

  it("re-encrypts the installed app's accounts under a portable key and never writes to it", async () => {
    const root = scratch();
    const { installed, readKeychain } = makeInstalledApp(NodePath.join(root, "installed"));
    const before = fingerprint(NodePath.join(root, "installed"));
    const home = homeAt(NodePath.join(root, "home"));

    const report = await seedDevIdentityHome({
      home,
      installed,
      readKeychain,
      isRunning: () => false,
    });

    assert.equal(fingerprint(NodePath.join(root, "installed")), before);
    assert.deepEqual(report.skipped, []);
    assert.equal(report.secrets, 4);
    assert.equal(vaultProtection(home.stateDir), "file");
    const secrets = NodePath.join(home.stateDir, "secrets");
    const key = NodeFS.readFileSync(NodePath.join(secrets, "accounts-master-key.bin"));
    assert.equal(
      decrypt(
        key,
        "accounts-vault",
        NodeFS.readFileSync(NodePath.join(secrets, "accounts-vault.bin")).subarray(1),
      ).length,
      0,
    );
    assert.equal(
      decrypt(
        key,
        "accounts-state",
        NodeFS.readFileSync(NodePath.join(secrets, "accounts-state.bin")),
      ).toString(),
      '{"accounts":[]}',
    );
    const valueName = "accounts-value-33333333-3333-4333-8333-333333333333";
    assert.equal(
      decrypt(
        key,
        valueName,
        NodeFS.readFileSync(NodePath.join(secrets, `${valueName}.bin`)),
      ).toString(),
      "password",
    );
    const sealed = NodeFS.readFileSync(
      NodePath.join(secrets, "custom-model-44444444-4444-4444-8444-444444444444.bin"),
    );
    assert.equal(sealed[0], 0xff);
    assert.equal(
      decrypt(
        key,
        "custom-model-44444444-4444-4444-8444-444444444444",
        sealed.subarray(1),
      ).toString(),
      "sk-live",
    );
    assert.equal(
      NodeFS.readFileSync(
        NodePath.join(secrets, "overleaf-git-token-b3ZlcmxlYWYuY29t.bin"),
        "utf8",
      ),
      "olp_token",
    );
    assert.equal(NodeFS.existsSync(NodePath.join(secrets, "server-signing-key.bin")), false);
    assert.deepEqual(readJson(NodePath.join(home.stateDir, "settings.json")), {
      customModels: [{ id: "m" }],
    });
    assert.deepEqual(readJson(NodePath.join(home.stateDir, "client-settings.json")), {
      language: "en",
    });

    const homeEnvironment = NodeFS.readFileSync(
      NodePath.join(home.stateDir, "environment-id"),
      "utf8",
    ).trim();
    assert.equal(report.websiteProfiles, 1);
    assert.deepEqual(
      readCookies(
        NodePath.join(
          home.stateDir,
          "electron-userdata",
          "Partitions",
          previewPartitionDirectory(homeEnvironment),
          "Cookies",
        ),
      ),
      [
        { name: "a-session", value: "signed-in", sealed: 0 },
        { name: "b-plain", value: "kept", sealed: 0 },
      ],
    );

    // A dev app then gets the seeded accounts without any Keychain access.
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    assert.equal((await importDevIdentity({ targetStateDir: target, home })).status, "imported");
    assert.equal(vaultProtection(target), "file");
  });

  it("keeps agent access disabled even when replacing other preferences", async () => {
    assert.equal(
      keepLocalAccounts({ agentAccess: true }, { agentAccess: false }).agentAccess,
      false,
    );
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const targetStateDir = NodePath.join(root, "candidate", "scient-next-dev");
    const local = NodePath.join(targetStateDir, "settings.json");
    write(
      local,
      JSON.stringify({ enableAgentBrowserAccess: false, enableAgentDeviceAccess: false }),
    );
    write(
      NodePath.join(home.stateDir, "settings.json"),
      JSON.stringify({ enableAgentBrowserAccess: true, enableAgentDeviceAccess: true }),
    );
    await importDevIdentity({
      targetStateDir,
      home,
      environment: { [DEV_IDENTITY_ENV]: "replace-preferences" },
    });
    assert.equal(readJson(local).enableAgentBrowserAccess, false);
    assert.equal(readJson(local).enableAgentDeviceAccess, false);
  });

  it("rewraps one captured snapshot and leaves a seeded home intact on cancelled refresh", async () => {
    const root = scratch();
    const { installed, key } = makeInstalledApp(NodePath.join(root, "installed"));
    const home = homeAt(NodePath.join(root, "home"));
    NodeFS.rmSync(NodePath.join(installed.stateDir, "environment-id"));
    const pending = "secret-request-1234567890abcdef1234567890abcdef";
    write(
      NodePath.join(installed.stateDir, "secrets", pending + ".bin"),
      Buffer.concat([
        Buffer.from([0xff]),
        encrypt(key, pending, Buffer.from("only this conversation")),
      ]),
    );
    let calls = 0;
    const options = {
      home,
      installed,
      isRunning: () => false,
      readKeychain: () => assert.fail("No Node Keychain request"),
      transfer: (records, destination, account) => {
        calls++;
        assert.equal(
          account,
          NodeCrypto.createHash("sha256").update(installed.stateDir).digest("hex"),
        );
        assert.notDeepEqual(destination, key);
        assert.equal(Object.hasOwn(records, pending), false);
        assert.equal(Object.keys(records).length, 4);
        assert.ok(records["accounts-vault"]);
        return Object.fromEntries(
          Object.entries(records).map(([name, bytes]) => [
            name,
            encrypt(destination, name, decrypt(key, name, Buffer.from(bytes, "base64"))).toString(
              "base64",
            ),
          ]),
        );
      },
    };
    await seedDevIdentityHome(options);
    assert.equal(calls, 1);
    await seedDevIdentityHome({ ...options, refresh: true });
    assert.equal(calls, 2);
    assert.equal(
      NodeFS.existsSync(NodePath.join(home.stateDir, "secrets", pending + ".bin")),
      false,
    );
    assert.equal(vaultProtection(home.stateDir), "file");
    const before = fingerprint(home.stateDir);
    await NodeAssert.rejects(
      seedDevIdentityHome({
        ...options,
        refresh: true,
        transfer: () => {
          calls++;
          throw new Error("cancelled");
        },
      }),
      /cancelled/,
    );
    assert.equal(calls, 3);
    assert.equal(fingerprint(home.stateDir), before);
  });

  it("upgrades a legacy home only on explicit preference replacement and reports stale imports", async () => {
    const root = scratch();
    const { installed, readKeychain } = makeInstalledApp(NodePath.join(root, "installed"));
    const home = homeAt(NodePath.join(root, "home"));
    const options = { home, installed, readKeychain, isRunning: () => false };
    await NodeAssert.rejects(seedDevIdentityHome({ ...options, refresh: true }), /seeded/);
    await seedDevIdentityHome(options);
    const marker = NodePath.join(home.stateDir, DEV_IDENTITY_MARKER);
    write(
      marker,
      JSON.stringify({ seededFrom: installed.stateDir, seededAt: "2020-01-01T00:00:00Z" }),
    );
    const targetStateDir = NodePath.join(root, "old", "scient-next-dev");
    assert.match(
      describeImport(await importDevIdentity({ targetStateDir, home })),
      /dev:identity refresh/,
    );
    const client = NodePath.join(home.stateDir, "client-settings.json");
    write(
      NodePath.join(installed.stateDir, "client-settings.json"),
      JSON.stringify({ language: "fr" }),
    );
    await seedDevIdentityHome({ ...options, refresh: true });
    assert.equal(readJson(client).language, "en");
    await seedDevIdentityHome({ ...options, refresh: true, replacePreferences: true });
    assert.equal(readJson(client).language, "fr");
    const candidateMarker = NodePath.join(targetStateDir, DEV_IDENTITY_MARKER);
    write(candidateMarker, JSON.stringify({ status: "imported" }));
    const candidate = NodePath.join(targetStateDir, "client-settings.json");
    await importDevIdentity({ targetStateDir, home });
    assert.equal(readJson(candidate).language, "en");
    await importDevIdentity({
      targetStateDir,
      home,
      environment: { [DEV_IDENTITY_ENV]: "replace-preferences" },
    });
    assert.equal(readJson(candidate).language, "fr");
  });

  it("only asks for Safe Storage for missing jars with encrypted cookies", async () => {
    const root = scratch();
    const { installed, readKeychain } = makeInstalledApp(NodePath.join(root, "installed"));
    const home = homeAt(NodePath.join(root, "home"));
    const calls = [];
    const options = {
      home,
      installed,
      isRunning: () => false,
      readKeychain: async (service, account) => {
        calls.push(service);
        return readKeychain(service, account);
      },
    };
    await seedDevIdentityHome(options);
    assert.ok(calls.includes("scient-next Safe Storage"));
    calls.length = 0;
    await seedDevIdentityHome({ ...options, force: true });
    assert.deepEqual(calls, ["Scient Accounts"]);
    NodeFS.rmSync(NodePath.join(installed.stateDir, "environment-id"));
    calls.length = 0;
    await seedDevIdentityHome({ ...options, force: true });
    assert.deepEqual(calls, ["Scient Accounts"]);
  });

  it("refreshes providers, saved passwords and unchanged preferences, keeping candidate edits", async () => {
    const root = scratch();
    const { installed, readKeychain, key } = makeInstalledApp(NodePath.join(root, "installed"));
    const home = homeAt(NodePath.join(root, "home"));
    const options = { home, installed, readKeychain, isRunning: () => false };
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const server = NodePath.join(installed.stateDir, "settings.json");
    const client = NodePath.join(installed.stateDir, "client-settings.json");
    write(
      server,
      JSON.stringify({ defaultTheme: "light", providerInstances: { p: { enabled: true } } }),
    );
    write(
      client,
      JSON.stringify({ language: "en", zoom: 1, browserProfiles: [{ id: "p", name: "Old" }] }),
    );
    await seedDevIdentityHome(options);
    await importDevIdentity({ targetStateDir: target, home });
    const local = NodePath.join(target, "client-settings.json");
    write(local, JSON.stringify({ ...readJson(local), zoom: 2 }));
    write(
      client,
      JSON.stringify({ language: "fr", zoom: 3, browserProfiles: [{ id: "p", name: "New" }] }),
    );
    write(
      server,
      JSON.stringify({ defaultTheme: "dark", providerInstances: { q: { enabled: true } } }),
    );
    const name = "accounts-value-33333333-3333-4333-8333-333333333333";
    write(
      NodePath.join(installed.stateDir, "secrets", name + ".bin"),
      encrypt(key, name, Buffer.from("rotated")),
    );
    const before = fingerprint(installed.stateDir);
    await seedDevIdentityHome({ ...options, refresh: true });
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(readJson(local), {
      language: "fr",
      zoom: 2,
      browserProfiles: [{ id: "p", name: "New" }],
    });
    assert.deepEqual(readJson(NodePath.join(target, "settings.json")), readJson(server));
    const folder = NodePath.join(target, "secrets");
    assert.equal(
      decrypt(
        NodeFS.readFileSync(NodePath.join(folder, "accounts-master-key.bin")),
        name,
        NodeFS.readFileSync(NodePath.join(folder, name + ".bin")),
      ).toString(),
      "rotated",
    );
    assert.equal(fingerprint(installed.stateDir), before);
  });

  /** A seeded home and a way to start one dev app, with the installed app's files at hand. */
  async function seededCandidate(prepare = () => {}) {
    const root = scratch();
    const app = makeInstalledApp(NodePath.join(root, "installed"));
    const { installed, readKeychain, key } = app;
    const file = (...parts) => NodePath.join(installed.stateDir, ...parts);
    prepare({ file, key });
    const home = homeAt(NodePath.join(root, "home"));
    const refresh = (options = { refresh: true }) =>
      seedDevIdentityHome({ home, installed, readKeychain, isRunning: () => false, ...options });
    await refresh({});
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const start = () => importDevIdentity({ targetStateDir: target, home, installed });
    return { installed, key, file, home, refresh, target, start };
  }

  it("reads the installed app's settings at every start, without a refresh", async () => {
    const { installed, file, target, start } = await seededCandidate(({ file }) => {
      write(
        file("settings.json"),
        JSON.stringify({ favorites: ["old"], defaultTheme: "dark", retired: 1, tuned: 1 }),
      );
      write(
        file("client-settings.json"),
        JSON.stringify({
          language: "en",
          zoom: 1,
          browserDefaultProfileId: "gone",
          browserProfiles: [{ id: "gone" }, { id: "edited", name: "A" }, { id: "kept" }],
        }),
      );
    });
    await start();
    const settings = NodePath.join(target, "settings.json");
    const client = NodePath.join(target, "client-settings.json");
    // The dev app changes a few of its own.
    write(settings, JSON.stringify({ ...readJson(settings), tuned: 2, favorites: ["mine"] }));
    const own = readJson(client);
    write(
      client,
      JSON.stringify({
        ...own,
        zoom: 2,
        browserProfiles: [
          ...own.browserProfiles.map((profile) =>
            profile.id === "edited" ? { ...profile, name: "B" } : profile,
          ),
          { id: "only-here" },
        ],
      }),
    );
    // The installed app moves on: new values, a dropped setting, two deleted profiles.
    write(
      file("settings.json"),
      JSON.stringify({ favorites: ["new"], defaultTheme: "light", tuned: 3 }),
    );
    write(
      file("client-settings.json"),
      JSON.stringify({ language: "he", zoom: 3, browserProfiles: [{ id: "kept" }] }),
    );
    const before = fingerprint(installed.stateDir);

    const result = await start();

    // Model settings always match the installed app; other settings changed here stay.
    assert.deepEqual(readJson(settings), {
      favorites: ["new"],
      defaultTheme: "light",
      tuned: 2,
    });
    assert.deepEqual(readJson(client), {
      language: "he",
      zoom: 2,
      browserProfiles: [{ id: "edited", name: "B" }, { id: "kept" }, { id: "only-here" }],
    });
    assert.equal(result.refreshNotice, undefined);
    assert.equal(fingerprint(installed.stateDir), before);
  });

  it("holds a model or provider back until a refresh brings its key", async () => {
    const credential = "55555555-5555-4555-8555-555555555555";
    const connection = (id, extra) => ({ id, name: `Model ${id}`, credentialId: null, ...extra });
    const withKey = (value) => ({ environment: [{ name: "KEY", valueRedacted: true, value }] });
    const slot = (id) =>
      `provider-env-${Buffer.from(id).toString("base64url")}-${Buffer.from("KEY").toString("base64url")}.bin`;
    const { file, key, refresh, target, start } = await seededCandidate(({ file }) => {
      write(file("secrets", slot("known")), "first");
      write(
        file("settings.json"),
        JSON.stringify({
          customModels: { revision: 1, connections: [connection("free")] },
          providerInstances: { known: withKey("") },
        }),
      );
    });
    await start();
    write(
      file("settings.json"),
      JSON.stringify({
        customModels: {
          revision: 2,
          connections: [
            connection("free"),
            connection("keyed", { credentialId: credential }),
            connection("linked", { accountId: "acc_new" }),
          ],
        },
        providerInstances: { known: withKey(""), fresh: withKey(""), plain: { enabled: true } },
      }),
    );
    write(file("secrets", slot("fresh")), "second");
    const record = `custom-model-${credential}`;
    write(
      file("secrets", `${record}.bin`),
      Buffer.concat([Buffer.from([0xff]), encrypt(key, record, Buffer.from("sk-new"))]),
    );

    const held = await start();
    const settings = () => readJson(NodePath.join(target, "settings.json"));
    const connections = () => settings().customModels.connections.map(({ id }) => id);
    assert.deepEqual(connections(), ["free"]);
    assert.deepEqual(Object.keys(settings().providerInstances), ["known", "plain"]);
    assert.match(held.refreshNotice, /Model keyed, Model linked, fresh waiting for a key/u);
    assert.match(describeImport(held), /dev:identity refresh --apply/u);
    assert.equal(held.newNotice, true);
    // The same news is not shown again at the next start.
    assert.equal((await start()).newNotice, false);

    write(
      file("secrets", "accounts-state.bin"),
      encrypt(
        key,
        "accounts-state",
        Buffer.from(JSON.stringify({ accounts: [{ summary: { accountId: "acc_new" } }] })),
      ),
    );
    await refresh();
    const after = await start();
    assert.deepEqual(connections(), ["free", "keyed", "linked"]);
    assert.deepEqual(Object.keys(settings().providerInstances), ["known", "fresh", "plain"]);
    assert.equal(after.refreshNotice, undefined);
  });

  it("asks for a refresh when a saved key changed, not when the app was merely used", async () => {
    const { file, start } = await seededCandidate();
    const later = new Date("2099-01-01T00:00:00Z");
    NodeFS.utimesSync(file("secrets", "accounts-state.bin"), later, later);
    assert.equal((await start()).refreshNotice, undefined);
    const value = "accounts-value-33333333-3333-4333-8333-333333333333.bin";
    NodeFS.utimesSync(file("secrets", value), later, later);
    const first = await start();
    assert.match(first.refreshNotice, /1 saved password or key changed/u);
    assert.equal(first.newNotice, true);
    assert.equal((await start()).newNotice, false);
    // The same key again reads the same, and is still news.
    const again = new Date("2099-02-01T00:00:00Z");
    NodeFS.utimesSync(file("secrets", value), again, again);
    assert.equal((await start()).newNotice, true);
  });

  it("notices a connector set up differently, not one that merely ran", async () => {
    const connector = (extra) => ({
      connectorId: "con_1",
      url: "https://one.example/mcp",
      status: "connected",
      auth: { type: "none" },
      ...extra,
    });
    const save = (file, extra) =>
      write(
        file("scient-extensions.json"),
        JSON.stringify({ formatVersion: 3, connectors: [connector(extra)] }),
      );
    const local = (directory) => ({ local: { owned: true, directory } });
    const { file, start } = await seededCandidate(({ file }) =>
      save(file, local(file("connectors", "one"))),
    );
    assert.equal((await start()).refreshNotice, undefined);
    save(file, { ...local(file("connectors", "one")), status: "error", updatedAt: "later" });
    assert.equal((await start()).refreshNotice, undefined);
    save(file, { ...local(file("connectors", "one")), url: "https://two.example/mcp" });
    assert.match((await start()).refreshNotice, /1 connector added or changed/u);
    save(file, { ...local(file("connectors", "one")), enabled: false });
    assert.match((await start()).refreshNotice, /1 connector added or changed/u);
    write(file("scient-extensions.json"), JSON.stringify({ formatVersion: 3, connectors: [] }));
    assert.match((await start()).refreshNotice, /1 connector removed/u);
    assert.equal((await start()).newNotice, false);
  });

  it("leaves out entries whose stored token never travels, and an unusable fallback", async () => {
    const lost = { id: "lost", name: "Lost", credentialId: "66666666-6666-4666-8666-666666666666" };
    const token = { name: "TOKEN", value: "", valueRedacted: true };
    const { target, start } = await seededCandidate(({ file }) =>
      write(
        file("settings.json"),
        JSON.stringify({
          customModels: { revision: 1, connections: [lost] },
          mcpServers: { open: { url: "https://a.example" }, sealed: { env: [token] } },
          easDeviceHosts: [{ id: "a" }, { id: "b", token: "••••••" }],
        }),
      ),
    );
    const result = await start();
    const settings = readJson(NodePath.join(target, "settings.json"));
    assert.deepEqual(settings.customModels.connections, []);
    assert.deepEqual(Object.keys(settings.mcpServers), ["open"]);
    assert.deepEqual(settings.easDeviceHosts, [{ id: "a" }]);
    assert.match(result.refreshNotice, /Lost waiting for a key/u);
  });

  it("keeps following one settings file while the other cannot be read", async () => {
    const { file, target, start } = await seededCandidate(({ file }) =>
      write(file("settings.json"), JSON.stringify({ favorites: ["a"], defaultTheme: "dark" })),
    );
    await start();
    write(file("settings.json"), JSON.stringify({ favorites: ["b"], defaultTheme: "light" }));
    write(file("client-settings.json"), "{ half a fi");
    await start();
    const client = NodePath.join(target, "client-settings.json");
    assert.deepEqual(readJson(NodePath.join(target, "settings.json")).favorites, ["b"]);
    assert.equal(readJson(client).language, "en");
    // Readable again, it is followed again: the gap was not taken for a local edit.
    write(file("client-settings.json"), JSON.stringify({ language: "fr" }));
    await start();
    assert.equal(readJson(client).language, "fr");
  });

  it("merges profiles by id even when one app uses a wrapped client settings document", async () => {
    const { file, target, start } = await seededCandidate(({ file }) =>
      write(
        file("client-settings.json"),
        JSON.stringify({
          settings: { language: "en", browserProfiles: [{ id: "old" }] },
        }),
      ),
    );
    await start();
    const client = NodePath.join(target, "client-settings.json");
    write(
      client,
      JSON.stringify({ language: "he", browserProfiles: [{ id: "old" }, { id: "mine" }] }),
    );
    write(
      file("client-settings.json"),
      JSON.stringify({
        settings: { language: "fr", browserProfiles: [{ id: "new" }] },
      }),
    );
    await start();
    const doc = readJson(client);
    assert.deepEqual(doc.settings ?? doc, {
      language: "he",
      browserProfiles: [{ id: "mine" }, { id: "new" }],
    });

    // A pre-upgrade import had just one fingerprint for the entire wrapped document.
    const settings = { language: "en", browserProfiles: [{ id: "old" }] };
    const digest = NodeCrypto.createHash("sha256").update(JSON.stringify(settings)).digest("hex");
    write(client, JSON.stringify({ settings }));
    write(
      NodePath.join(target, DEV_IDENTITY_MARKER),
      JSON.stringify({
        status: "imported",
        preferences: { "client:settings": digest },
      }),
    );
    await start();
    assert.deepEqual(readJson(client), { language: "fr", browserProfiles: [{ id: "new" }] });
  });

  it("updates an old candidate's unchanged files without replacing local edits", async () => {
    const { file, home, target, start } = await seededCandidate(({ file }) => {
      write(file("themes", "sun.json"), "old");
      write(file("themes", "moon.json"), "old");
      write(file("keybindings.json"), "[]");
    });
    // Previous launchers copied these from the home once and kept no file fingerprints.
    write(
      NodePath.join(target, DEV_IDENTITY_MARKER),
      JSON.stringify({
        status: "imported",
        home: home.root,
        preferences: {},
      }),
    );
    write(NodePath.join(target, "settings.json"), "{}");
    write(NodePath.join(target, "themes", "sun.json"), "old");
    write(NodePath.join(target, "themes", "moon.json"), "local");
    write(NodePath.join(target, "keybindings.json"), "[]");
    write(file("themes", "sun.json"), "new");
    write(file("themes", "moon.json"), "new");
    NodeFS.rmSync(file("keybindings.json"));
    await start();
    const theme = (name) => NodeFS.readFileSync(NodePath.join(target, "themes", name), "utf8");
    assert.equal(theme("sun.json"), "new");
    assert.equal(theme("moon.json"), "local");
    assert.equal(NodeFS.existsSync(NodePath.join(target, "keybindings.json")), false);
  });

  it("keeps personal files while the installed app's folder is unavailable", async () => {
    const { file, target, start } = await seededCandidate(({ file }) =>
      write(file("keybindings.json"), "[]"),
    );
    await start();
    const keys = NodePath.join(target, "keybindings.json");
    NodeFS.renameSync(file(), file() + "-away");
    assert.equal((await start()).status, "copy-failed");
    assert.equal(NodeFS.readFileSync(keys, "utf8"), "[]");
    NodeFS.renameSync(file() + "-away", file());
    write(file("keybindings.json"), "[{}]");
    await start();
    assert.equal(NodeFS.readFileSync(keys, "utf8"), "[{}]");
  });

  it("follows themes and skills, keeping the ones changed here", async () => {
    const { file, target, start } = await seededCandidate(({ file }) => {
      write(file("themes", "same.json"), "1");
      write(file("themes", "edited.json"), "1");
      write(file("themes", "deleted.json"), "1");
    });
    await start();
    write(NodePath.join(target, "themes", "edited.json"), "mine");
    write(NodePath.join(target, "themes", "own.json"), "mine");
    write(file("themes", "same.json"), "2");
    write(file("themes", "edited.json"), "2");
    NodeFS.rmSync(file("themes", "deleted.json"));
    write(file("shared", "SKILL.md"), "shared");
    NodeFS.symlinkSync("SKILL.md", file("shared", "AGENTS.md"));
    write(file("shared", "refs", "guide.md"), "reference");
    NodeFS.symlinkSync("refs", file("shared", "docs"));
    NodeFS.mkdirSync(file("skills"));
    NodeFS.symlinkSync(file("shared"), file("skills", "linked"));

    await start();

    const theme = (name) => NodeFS.readFileSync(NodePath.join(target, "themes", name), "utf8");
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(target, "themes")).sort(), [
      "edited.json",
      "own.json",
      "same.json",
    ]);
    assert.deepEqual(["same.json", "edited.json"].map(theme), ["2", "mine"]);
    // A linked skill arrives as its own files, so editing it here cannot reach the installed app.
    const skill = NodePath.join(target, "skills", "linked");
    assert.equal(NodeFS.lstatSync(skill).isSymbolicLink(), false);
    for (const child of ["AGENTS.md", "docs"])
      assert.equal(NodeFS.lstatSync(NodePath.join(skill, child)).isSymbolicLink(), false);
    write(NodePath.join(skill, "AGENTS.md"), "local");
    write(NodePath.join(skill, "docs", "guide.md"), "local");
    assert.equal(NodeFS.readFileSync(file("shared", "SKILL.md"), "utf8"), "shared");
    assert.equal(NodeFS.readFileSync(file("shared", "refs", "guide.md"), "utf8"), "reference");
    write(NodePath.join(skill, "SKILL.md"), "changed here");
    assert.equal(NodeFS.readFileSync(file("shared", "SKILL.md"), "utf8"), "shared");
  });

  it("keeps following a skill after running it and skips dangling and recursive links", async () => {
    const { file, target, start } = await seededCandidate(({ file }) => {
      write(file("skills", "a", "SKILL.md"), "v1");
      write(file("skills", "a", "scripts", "cached.py"), "pass");
    });
    await start();
    const skill = NodePath.join(target, "skills", "a");
    write(NodePath.join(skill, "scripts", "__pycache__", "cached.pyc"), "cache");
    write(NodePath.join(skill, ".DS_Store"), "metadata");
    write(file("skills", "a", "SKILL.md"), "v2");
    write(file("settings.json"), JSON.stringify({ favorites: ["updated"] }));
    NodeFS.symlinkSync("missing", file("skills", "a", "broken"));
    NodeFS.symlinkSync(".", file("skills", "a", "cycle"));
    NodeFS.symlinkSync("missing", NodePath.join(skill, "dangling"));
    assert.equal((await start()).status, "imported");
    assert.deepEqual(readJson(NodePath.join(target, "settings.json")).favorites, ["updated"]);
    assert.equal(NodeFS.readFileSync(NodePath.join(skill, "SKILL.md"), "utf8"), "v2");
    assert.deepEqual(NodeFS.readdirSync(skill).sort(), ["SKILL.md", "scripts"]);
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(skill, "scripts")), ["cached.py"]);
  });

  it("migrates linked profile folders without modifying their source or a dev-only skill link", async () => {
    const { file, target, home, start, refresh } = await seededCandidate(({ file }) => {
      write(file("skills", "shared", "SKILL.md"), "v1");
    });
    const linked = NodePath.join(target, "skills");
    NodeFS.mkdirSync(target, { recursive: true });
    const homeSkills = NodePath.join(home.stateDir, "skills");
    NodeFS.rmSync(homeSkills, { recursive: true });
    NodeFS.symlinkSync(file("skills"), homeSkills);
    NodeFS.symlinkSync(homeSkills, linked);
    write(file("skills", "keep.dev-identity-staged", "demo"), "not ours");
    assert.equal((await start()).status, "imported");
    assert.equal(NodeFS.lstatSync(linked).isSymbolicLink(), false);
    assert.equal(
      NodeFS.readFileSync(file("skills", "keep.dev-identity-staged", "demo"), "utf8"),
      "not ours",
    );
    write(NodePath.join(linked, "shared", "SKILL.md"), "mine");
    assert.equal(NodeFS.readFileSync(file("skills", "shared", "SKILL.md"), "utf8"), "v1");
    await refresh();
    assert.equal(NodeFS.lstatSync(homeSkills).isSymbolicLink(), false);
    const own = NodePath.join(target, "my-sources");
    write(NodePath.join(own, "SKILL.md"), "local");
    NodeFS.symlinkSync(own, NodePath.join(linked, "dev-only"));
    assert.equal((await start()).status, "imported");
    assert.equal(NodeFS.lstatSync(NodePath.join(linked, "dev-only")).isSymbolicLink(), true);
  });

  it("replaces a link an older copy left into the installed app, even with equal contents", async () => {
    const { file, target, start } = await seededCandidate(({ file }) => {
      write(file("themes", "linked.json"), "1");
      write(file("keybindings.json"), "[]");
    });
    await start();
    const keybindings = NodePath.join(target, "keybindings.json");
    const theme = NodePath.join(target, "themes", "linked.json");
    for (const [path, source] of [
      [keybindings, file("keybindings.json")],
      [theme, file("themes", "linked.json")],
    ]) {
      NodeFS.rmSync(path);
      NodeFS.symlinkSync(source, path);
    }
    await start();
    for (const path of [keybindings, theme]) {
      assert.equal(NodeFS.lstatSync(path).isSymbolicLink(), false);
      write(path, "changed here");
    }
    assert.equal(NodeFS.readFileSync(file("keybindings.json"), "utf8"), "[]");
    assert.equal(NodeFS.readFileSync(file("themes", "linked.json"), "utf8"), "1");
  });

  it("keeps a theme edited here when the installed app only changed its name's case", async () => {
    const { file, target, start } = await seededCandidate(({ file }) => {
      write(file("themes", "Sky.json"), "1");
      write(file("themes", "Sea.json"), "1");
      write(file("themes", "Cloud.json"), "1");
    });
    await start();
    write(NodePath.join(target, "themes", "Sky.json"), "mine");
    NodeFS.renameSync(file("themes", "Sky.json"), file("themes", "sky.json"));
    NodeFS.renameSync(file("themes", "Sea.json"), file("themes", "sea.json"));
    write(file("themes", "sea.json"), "new");
    NodeFS.renameSync(file("themes", "Cloud.json"), file("themes", "cloud.json"));
    await start();
    const contents = NodeFS.readdirSync(NodePath.join(target, "themes")).map((name) => [
      name.toLowerCase(),
      NodeFS.readFileSync(NodePath.join(target, "themes", name), "utf8"),
    ]);
    assert.ok(contents.some(([name, text]) => name === "sky.json" && text === "mine"));
    assert.ok(contents.some(([name, text]) => name === "sea.json" && text === "new"));
    NodeFS.rmSync(file("themes", "cloud.json"));
    await start();
    assert.equal(NodeFS.existsSync(NodePath.join(target, "themes", "Cloud.json")), false);
    assert.equal(NodeFS.existsSync(NodePath.join(target, "themes", "cloud.json")), false);
  });

  it("refuses while the home app runs, and a second seed without --force", async () => {
    const root = scratch();
    const { installed, readKeychain } = makeInstalledApp(NodePath.join(root, "installed"));
    const home = homeAt(NodePath.join(root, "home"));
    let error = await seedDevIdentityHome({
      home,
      installed,
      readKeychain,
      isRunning: () => true,
    }).catch((cause) => cause);
    assert.match(String(error), /Quit Scient \(Dev\)/u);
    await seedDevIdentityHome({ home, installed, readKeychain, isRunning: () => false });
    error = await seedDevIdentityHome({
      home,
      installed,
      readKeychain,
      isRunning: () => false,
    }).catch((cause) => cause);
    assert.match(String(error), /--force/u);
    await seedDevIdentityHome({
      home,
      installed,
      readKeychain,
      isRunning: () => false,
      force: true,
    });
  });
});

describe("what a copy must not carry over", () => {
  it("drops the source install's senders and choices from Accounts", async () => {
    const root = scratch();
    const { home, vault } = makeFileVaultHome(NodePath.join(root, "home"));
    const valueName = "accounts-value-55555555-5555-4555-8555-555555555555";
    write(
      NodePath.join(home.stateDir, "secrets", "accounts-state.bin"),
      encrypt(
        vault.key,
        "accounts-state",
        Buffer.from(
          JSON.stringify({
            format: 1,
            accounts: [
              {
                summary: { accountId: "a" },
                values: { password: valueName },
                pendingCopies: { x: [] },
              },
            ],
            senders: [{ source: "env" }],
            senderKeys: [{ environmentId: "env", key: "k" }],
            profileChoices: { thread: "p" },
          }),
        ),
      ),
    );
    write(
      NodePath.join(home.stateDir, "secrets", `${valueName}.bin`),
      encrypt(vault.key, valueName, Buffer.from("pw")),
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    await importDevIdentity({ targetStateDir: target, home });
    const targetKey = NodeFS.readFileSync(
      NodePath.join(target, "secrets", "accounts-master-key.bin"),
    );
    const readState = () =>
      JSON.parse(
        decrypt(
          targetKey,
          "accounts-state",
          NodeFS.readFileSync(NodePath.join(target, "secrets", "accounts-state.bin")),
        ).toString(),
      );
    assert.deepEqual(readState(), {
      format: 1,
      accounts: [{ summary: { accountId: "a" }, values: { password: valueName } }],
    });

    // The candidate's own senders, choices and own profiles survive the next copy, and so does an
    // account whose changed password still waits for its password store, with that password.
    const newValue = "accounts-value-66666666-6666-4666-8666-666666666666";
    write(
      NodePath.join(target, "secrets", `${newValue}.bin`),
      encrypt(targetKey, newValue, Buffer.from("new-pw")),
    );
    // The home still has the older value under the same record.
    write(
      NodePath.join(home.stateDir, "secrets", `${newValue}.bin`),
      encrypt(vault.key, newValue, Buffer.from("old-pw")),
    );
    const pendingRow = {
      summary: { accountId: "a" },
      values: { password: newValue },
      pendingCopies: { password: ["onepassword"] },
    };
    const own = {
      format: 1,
      accounts: [pendingRow],
      profiles: [
        { profileId: "p", access: "ask", sharedWith: ["env-2"] },
        { profileId: "q", access: "ask", scriptSignIn: false },
      ],
      senders: [{ source: "env-2" }],
      profileChoices: { thread: "mine" },
    };
    write(
      NodePath.join(target, "secrets", "accounts-state.bin"),
      encrypt(targetKey, "accounts-state", Buffer.from(JSON.stringify(own))),
    );
    write(
      NodePath.join(home.stateDir, "secrets", "accounts-state.bin"),
      encrypt(
        vault.key,
        "accounts-state",
        Buffer.from(
          JSON.stringify({
            format: 1,
            accounts: [
              { summary: { accountId: "a" }, values: { password: valueName } },
              { summary: { accountId: "b" }, values: {} },
            ],
            profiles: [{ profileId: "p", access: "allowed" }],
          }),
        ),
      ),
    );
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(
      NodeFS.readFileSync(NodePath.join(target, "secrets", "accounts-master-key.bin")),
      targetKey,
    );
    const readValue = () =>
      decrypt(
        targetKey,
        newValue,
        NodeFS.readFileSync(NodePath.join(target, "secrets", `${newValue}.bin`)),
      ).toString();
    assert.deepEqual(readState(), {
      format: 1,
      accounts: [pendingRow, { summary: { accountId: "b" }, values: {} }],
      profiles: [
        { profileId: "p", access: "allowed", sharedWith: ["env-2"] },
        { profileId: "q", access: "ask", scriptSignIn: false },
      ],
      senders: [{ source: "env-2" }],
      profileChoices: { thread: "mine" },
    });
    assert.equal(readValue(), "new-pw");

    // A home with no Accounts document yet still leaves the candidate its own part.
    NodeFS.rmSync(NodePath.join(home.stateDir, "secrets", "accounts-state.bin"));
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(readState(), {
      format: 1,
      agentAccess: true,
      accounts: [pendingRow],
      profiles: [
        { profileId: "p", access: "allowed", sharedWith: ["env-2"] },
        { profileId: "q", access: "ask", scriptSignIn: false },
      ],
      onePasswordStatus: { state: "not-connected" },
      senders: [{ source: "env-2" }],
      profileChoices: { thread: "mine" },
    });
    assert.equal(readValue(), "new-pw");
  });

  it("keeps a key the dev app added since its last copy, and drops a row the home removed", async () => {
    const root = scratch();
    const { home, vault } = makeFileVaultHome(NodePath.join(root, "home"));
    const homeState = (accounts) =>
      write(
        NodePath.join(home.stateDir, "secrets", "accounts-state.bin"),
        encrypt(vault.key, "accounts-state", Buffer.from(JSON.stringify({ format: 1, accounts }))),
      );
    const shared = {
      summary: { accountId: "a", createdAt: "2026-01-01T00:00:00.000Z" },
      values: {},
    };
    const dropped = {
      summary: { accountId: "d", createdAt: "2026-01-02T00:00:00.000Z" },
      values: {},
    };
    homeState([shared, dropped]);
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    // The first copy is dated after both home rows were made.
    await importDevIdentity({
      targetStateDir: target,
      home,
      now: () => new Date("2026-06-01T00:00:00.000Z"),
    });
    const targetKey = NodeFS.readFileSync(
      NodePath.join(target, "secrets", "accounts-master-key.bin"),
    );
    const statePath = NodePath.join(target, "secrets", "accounts-state.bin");
    const readState = () =>
      JSON.parse(decrypt(targetKey, "accounts-state", NodeFS.readFileSync(statePath)).toString());
    // The person adds Test key 2 in the dev app, with its value record.
    const keyValue = "accounts-value-77777777-7777-4777-8777-777777777777";
    write(
      NodePath.join(target, "secrets", `${keyValue}.bin`),
      encrypt(targetKey, keyValue, Buffer.from("synthetic-key")),
    );
    const added = {
      summary: { accountId: "k", name: "Test key 2", createdAt: "2026-06-02T00:00:00.000Z" },
      values: { token: keyValue },
    };
    write(
      statePath,
      encrypt(
        targetKey,
        "accounts-state",
        Buffer.from(JSON.stringify({ format: 1, accounts: [...readState().accounts, added] })),
      ),
    );
    // Meanwhile the home removes `d`; the dev app restarts and copies again.
    homeState([shared]);
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(readState().accounts, [shared, added]);
    // regression: the second restart dropped the app's own row, made before that copy.
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(readState().accounts, [shared, added]);
    // A row the home removes after several copies still goes.
    homeState([]);
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(readState().accounts, [added]);
    assert.equal(
      decrypt(
        targetKey,
        keyValue,
        NodeFS.readFileSync(NodePath.join(target, "secrets", `${keyValue}.bin`)),
      ).toString(),
      "synthetic-key",
    );
  });

  it("rebases connector folders and never lets a copy own a folder outside its state", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const checkout = linkHomeCheckout(root, home);
    const homeServerDir = NodePath.join(checkout, ".scient-next", "scient-next-dev");
    write(
      NodePath.join(home.stateDir, "scient-extensions.json"),
      JSON.stringify({
        connectors: [
          { local: { directory: `${homeServerDir}/connectors/mine`, owned: true } },
          { local: { directory: `${home.stateDir}/connectors/other`, owned: true } },
          { local: { directory: "/Users/someone/code/connector", owned: true } },
          { local: { directory: "/Users/someone/code/shared", owned: false } },
        ],
      }),
    );
    write(
      NodePath.join(home.stateDir, "settings.json"),
      JSON.stringify({
        providerInstances: { codex: { config: { home: `${homeServerDir}/providers/codex` } } },
      }),
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(readJson(NodePath.join(target, "scient-extensions.json")).connectors, [
      { local: { directory: `${target}/connectors/mine`, owned: true } },
      { local: { directory: `${target}/connectors/other`, owned: true } },
      { local: { directory: "/Users/someone/code/connector", owned: false } },
      { local: { directory: "/Users/someone/code/shared", owned: false } },
    ]);
    assert.equal(
      readJson(NodePath.join(target, "settings.json")).providerInstances.codex.config.home,
      `${target}/providers/codex`,
    );
  });

  it("keeps the candidate's own key and sealed records, and copies Cursor's sign-in", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const cursorSlot = `provider-auth-${NodeCrypto.createHash("sha256").update("6:cursorcursor").digest("hex")}.bin`;
    write(NodePath.join(home.stateDir, "secrets", cursorSlot), "cursor-key");
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const secrets = NodePath.join(target, "secrets");
    const own = makePortableVault();
    write(NodePath.join(secrets, "accounts-master-key.bin"), own.key);
    write(NodePath.join(secrets, "accounts-vault.bin"), own.sentinel);
    const request = "secret-request-00000000000000000000000000000000";
    const sealed = Buffer.concat([
      Buffer.from([0xff]),
      encrypt(own.key, request, Buffer.from("answer")),
    ]);
    write(NodePath.join(secrets, `${request}.bin`), sealed);
    write(NodePath.join(secrets, "secret-request-salt.bin"), "plain-salt");
    const result = await importDevIdentity({ targetStateDir: target, home });
    assert.equal(result.status, "imported");
    const names = NodeFS.readdirSync(secrets);
    assert.include(names, cursorSlot);
    assert.include(names, "secret-request-salt.bin");
    assert.notInclude(names, "provider-auth-abc.bin");
    assert.deepEqual(
      NodeFS.readFileSync(NodePath.join(secrets, "accounts-master-key.bin")),
      own.key,
    );
    assert.deepEqual(NodeFS.readFileSync(NodePath.join(secrets, `${request}.bin`)), sealed);
    // The home's records now open under the candidate's key.
    assert.equal(
      decrypt(
        own.key,
        "accounts-state",
        NodeFS.readFileSync(NodePath.join(secrets, "accounts-state.bin")),
      ).toString(),
      "{}",
    );
  });

  it("leaves a candidate alone whose Keychain vault holds its own accounts", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const secrets = NodePath.join(target, "secrets");
    write(NodePath.join(secrets, "accounts-vault.bin"), Buffer.from([1, 9, 9]));
    write(NodePath.join(secrets, "accounts-state.bin"), "keychain-sealed");
    write(NodePath.join(target, "settings.json"), "{}");
    const before = NodeFS.readdirSync(secrets).sort();
    const result = await importDevIdentity({ targetStateDir: target, home });
    assert.equal(result.status, "target-vault-not-portable");
    assert.match(describeImport(result), /keeps its own accounts/u);
    assert.deepEqual(NodeFS.readdirSync(secrets).sort(), before);
    assert.equal(NodeFS.readFileSync(NodePath.join(target, "settings.json"), "utf8"), "{}");
  });

  it("keeps a file key whose sentinel is missing, and refuses data with no key at all", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const secrets = NodePath.join(target, "secrets");
    const own = makePortableVault();
    write(NodePath.join(secrets, "accounts-master-key.bin"), own.key);
    const request = "secret-request-11111111111111111111111111111111";
    const sealed = Buffer.concat([
      Buffer.from([0xff]),
      encrypt(own.key, request, Buffer.from("answer")),
    ]);
    write(NodePath.join(secrets, `${request}.bin`), sealed);
    assert.equal((await importDevIdentity({ targetStateDir: target, home })).status, "imported");
    assert.deepEqual(
      NodeFS.readFileSync(NodePath.join(secrets, "accounts-master-key.bin")),
      own.key,
    );
    assert.deepEqual(NodeFS.readFileSync(NodePath.join(secrets, `${request}.bin`)), sealed);
    assert.equal(vaultProtection(target), "file");

    const detailsOnly = NodePath.join(root, "details-only", "scient-next-dev");
    write(
      NodePath.join(detailsOnly, "secrets", "personal-details-v1.bin"),
      encrypt(own.key, "personal-details-v1", Buffer.from("sample")),
    );
    assert.equal(
      (await importDevIdentity({ targetStateDir: detailsOnly, home })).status,
      "target-vault-not-portable",
    );
    const keyless = NodePath.join(root, "keyless", "scient-next-dev");
    write(NodePath.join(keyless, "secrets", `${request}.bin`), sealed);
    const result = await importDevIdentity({ targetStateDir: keyless, home });
    assert.equal(result.status, "target-vault-not-portable");
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(keyless, "secrets")), [`${request}.bin`]);
  });

  it("refuses a home whose settings point at a record that has not landed", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const ref = "custom-model-66666666-6666-4666-8666-666666666666";
    write(
      NodePath.join(home.stateDir, "settings.json"),
      JSON.stringify({ customModels: [{ keyRef: ref }] }),
    );
    assert.equal(captureIdentity(home.stateDir, { attempts: 2 }), undefined);
    write(
      NodePath.join(home.stateDir, "settings.json"),
      JSON.stringify({
        providerInstances: {
          codex: {
            driver: "codex",
            environment: [{ name: "OPENAI_API_KEY", valueRedacted: true }],
          },
        },
      }),
    );
    assert.equal(captureIdentity(home.stateDir, { attempts: 2 }), undefined);
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "secrets", "accounts-state.bin"), "kept");
    const result = await importDevIdentity({ targetStateDir: target, home });
    assert.equal(result.status, "home-busy");
    assert.equal(
      NodeFS.readFileSync(NodePath.join(target, "secrets", "accounts-state.bin"), "utf8"),
      "kept",
    );
  });

  it("reads again when the home saves in the middle of a copy", () => {
    const root = scratch();
    const { home, vault } = makeFileVaultHome(NodePath.join(root, "home"));
    const statePath = NodePath.join(home.stateDir, "secrets", "accounts-state.bin");
    const reads = [];
    const capture = captureIdentity(home.stateDir, {
      afterRead: (attempt) => {
        reads.push(attempt);
        if (attempt === 0)
          write(statePath, encrypt(vault.key, "accounts-state", Buffer.from('{"saved":2}')));
      },
    });
    assert.deepEqual(reads, [0, 1]);
    assert.deepEqual(capture.accounts, { saved: 2 });
  });

  it("merges browser profiles a dev app lacks without changing its own default", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    write(
      NodePath.join(home.stateDir, "client-settings.json"),
      JSON.stringify({
        browserProfiles: [{ id: "work" }, { id: "lab" }],
        browserDefaultProfileId: "lab",
      }),
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "settings.json"), "{}");
    write(
      NodePath.join(target, "client-settings.json"),
      JSON.stringify({
        browserProfiles: [{ id: "work", name: "mine" }],
        browserDefaultProfileId: "gone",
        language: "he",
      }),
    );
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(readJson(NodePath.join(target, "client-settings.json")), {
      browserProfiles: [{ id: "work", name: "mine" }, { id: "lab" }],
      browserDefaultProfileId: "lab",
      language: "he",
    });
  });

  it("gives a new home a file key, so its first launch never makes a Keychain one", () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    const checkout = NodePath.join(root, "scient-desktop-identity");
    write(NodePath.join(checkout, "scripts", "dev-identity.mjs"), PROTOCOL_LINE);
    setupHomeCheckout({ repoRoot: root, checkout, home, run: () => {} });
    assert.equal(vaultProtection(home.stateDir), "file");
    assert.equal(ensurePortableVault(home.stateDir), false);
    assert.deepEqual(readJson(NodePath.join(home.root, "dev-identity-home.json")), { checkout });
  });
});

describe("reencryptSecret and cookies", () => {
  it("does not carry the source vault's own key or sentinel", () => {
    const a = NodeCrypto.randomBytes(32);
    const b = NodeCrypto.randomBytes(32);
    assert.equal(reencryptSecret("accounts-vault.bin", Buffer.from([1]), a, b), undefined);
    assert.equal(reencryptSecret("accounts-master-key.bin", a, a, b), undefined);
    assert.equal(
      reencryptSecret("provider-env-x.bin", Buffer.from("plain"), a, b).toString(),
      "plain",
    );
  });

  it("reads Chromium v10 cookies with and without the host hash", () => {
    const key = NodeCrypto.pbkdf2Sync("s", "saltysalt", 1003, 16, "sha1");
    const cipher = NodeCrypto.createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
    const sealed = Buffer.concat([
      Buffer.from("v10"),
      cipher.update(Buffer.from("value")),
      cipher.final(),
    ]);
    const read = makeChromiumCookieDecrypter("s");
    assert.equal(read(sealed, { hashPrefix: false }), "value");
    assert.equal(read(Buffer.from("v11xx"), { hashPrefix: false }), undefined);
    const hashed = NodeCrypto.createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
    const withHost = Buffer.concat([
      Buffer.from("v10"),
      hashed.update(
        Buffer.concat([
          NodeCrypto.createHash("sha256").update(".a.org").digest(),
          Buffer.from("v"),
        ]),
      ),
      hashed.final(),
    ]);
    assert.equal(read(withHost, { hostKey: ".a.org", hashPrefix: true }), "v");
    // A value bound to another host is not moved onto this one.
    assert.equal(read(withHost, { hostKey: ".b.org", hashPrefix: true }), undefined);
  });
});

describe("setupHomeCheckout", () => {
  it("points the checkout's app data at the home and refuses a checkout holding its own", () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    const checkout = NodePath.join(root, "scient-desktop-identity");
    write(NodePath.join(checkout, "scripts", "dev-identity.mjs"), PROTOCOL_LINE);
    const calls = [];
    setupHomeCheckout({ repoRoot: root, checkout, home, run: (...args) => calls.push(args) });
    assert.deepEqual(calls, []);
    assert.equal(
      NodeFS.realpathSync(NodePath.join(checkout, ".scient-next")),
      NodeFS.realpathSync(home.root),
    );

    const other = NodePath.join(root, "other", "scient-desktop-identity");
    NodeFS.mkdirSync(NodePath.join(other, ".scient-next"), { recursive: true });
    assert.throws(
      () => setupHomeCheckout({ repoRoot: root, checkout: other, home }),
      /already holds/u,
    );
    assert.throws(
      () => setupHomeCheckout({ repoRoot: root, checkout: NodePath.join(root, "x"), home }),
      /scient-desktop-identity/u,
    );
  });
});

describe("code review guards", () => {
  it("re-encrypts connector keys on seed, including legacy JSON ones, and skips unreadable records", async () => {
    const root = scratch();
    const installedRoot = NodePath.join(root, "installed");
    const stateDir = NodePath.join(installedRoot, "userdata");
    const key = NodeCrypto.randomBytes(32);
    const secrets = NodePath.join(stateDir, "secrets");
    write(
      NodePath.join(secrets, "accounts-vault.bin"),
      Buffer.concat([Buffer.from([1]), encrypt(key, "accounts-vault", Buffer.alloc(0))]),
    );
    const current = "connector-77777777-7777-4777-8777-777777777777";
    const legacy = "connector-88888888-8888-4888-8888-888888888888";
    const unreadable = "connector-99999999-9999-4999-8999-999999999999";
    write(
      NodePath.join(secrets, `${current}.bin`),
      encrypt(key, current, Buffer.from(JSON.stringify(connectorEnvelope("bearer", "t")))),
    );
    write(
      NodePath.join(secrets, `${legacy}.bin`),
      JSON.stringify(connectorEnvelope("bearer", "old")),
    );
    write(NodePath.join(secrets, `${unreadable}.bin`), '{"token":"t"}');
    write(
      NodePath.join(stateDir, "scient-extensions.json"),
      JSON.stringify({ refs: [current, legacy, unreadable] }),
    );
    const home = homeAt(NodePath.join(root, "home"));
    await seedDevIdentityHome({
      home,
      installed: {
        stateDir,
        userData: NodePath.join(installedRoot, "none"),
        vaultKeychainAccount: "a",
        cookieKeychains: [],
      },
      readKeychain: async (service) =>
        service === "Scient Accounts" ? key.toString("base64") : null,
      isRunning: () => false,
    });
    const homeSecrets = NodePath.join(home.stateDir, "secrets");
    const homeKey = NodeFS.readFileSync(NodePath.join(homeSecrets, "accounts-master-key.bin"));
    for (const [name, value] of [
      [current, "t"],
      [legacy, "old"],
    ]) {
      const envelope = JSON.parse(
        decrypt(homeKey, name, NodeFS.readFileSync(NodePath.join(homeSecrets, `${name}.bin`))),
      );
      assert.equal(Buffer.from(envelope.material, "base64").toString(), value);
    }
    assert.isFalse(NodeFS.existsSync(NodePath.join(homeSecrets, `${unreadable}.bin`)));
  });

  it("leaves the home untouched when the Keychain refuses the installed app's key", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const before = NodeFS.readdirSync(NodePath.join(home.stateDir, "secrets")).sort();
    const stateDir = NodePath.join(root, "installed", "userdata");
    write(NodePath.join(stateDir, "secrets", "accounts-vault.bin"), Buffer.from([1, 0]));
    const error = await seedDevIdentityHome({
      home,
      installed: { stateDir, userData: root, vaultKeychainAccount: "a", cookieKeychains: [] },
      readKeychain: async () => null,
      isRunning: () => false,
    }).catch((cause) => cause);
    assert.match(String(error), /nothing was copied/u);
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(home.stateDir, "secrets")).sort(), before);
    assert.equal(homeIsLocked(home), false);
  });

  it("holds a lock through the seed that keeps the home app from starting", async () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    const checkout = linkHomeCheckout(root, home);
    const stateDir = NodePath.join(root, "installed", "userdata");
    write(NodePath.join(stateDir, "secrets", "accounts-vault.bin"), Buffer.from([1, 0]));
    let seenDuringSeed;
    await seedDevIdentityHome({
      home,
      installed: { stateDir, userData: root, vaultKeychainAccount: "a", cookieKeychains: [] },
      readKeychain: async () => {
        seenDuringSeed = await importDevIdentity({
          targetStateDir: NodePath.join(checkout, ".scient-next", "scient-next-dev"),
          home,
        });
        return null;
      },
      isRunning: () => false,
    }).catch(() => {});
    assert.deepEqual(seenDuringSeed, { status: "home-seeding" });
  });

  it("does not copy from a home whose seed stopped partway", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    // A forced reseed died after setting the home's connectors aside.
    NodeFS.renameSync(
      NodePath.join(home.stateDir, "connectors"),
      NodePath.join(home.stateDir, "connectors.dev-identity-old"),
    );
    write(
      NodePath.join(home.stateDir, "dev-identity-journal.json"),
      JSON.stringify({ writes: [], removals: [] }),
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "connectors", "mine", "connector.json"), "{}");
    write(NodePath.join(target, "settings.json"), "{}");
    const result = await importDevIdentity({ targetStateDir: target, home });
    assert.equal(result.status, "home-interrupted");
    assert.ok(NodeFS.existsSync(NodePath.join(target, "connectors", "mine", "connector.json")));
  });

  it("decrypts website sign-ins only inside the app's own data and clears what a stopped copy left", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    write(NodePath.join(home.stateDir, "environment-id"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\n");
    makeCookieDatabase(
      NodePath.join(
        home.stateDir,
        "electron-userdata",
        "Partitions",
        previewPartitionDirectory("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
        "Cookies",
      ),
      [{ host: ".example.org", name: "session", value: "plain" }],
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const leftover = NodePath.join(target, "dev-identity-staging", "cookies-old", "Cookies");
    write(leftover, "plain jar from a copy that stopped");
    // Cleared on the next start, even one that copies nothing.
    await importDevIdentity({
      targetStateDir: target,
      home,
      environment: { [DEV_IDENTITY_ENV]: "off" },
    });
    assert.equal(NodeFS.existsSync(leftover), false);
    // With no usable system temp folder, a copy that staged there could not finish.
    const tmp = process.env.TMPDIR;
    process.env.TMPDIR = NodePath.join(root, "no-such-temp");
    let result;
    try {
      result = await importDevIdentity({ targetStateDir: target, home });
    } finally {
      if (tmp === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = tmp;
    }
    assert.equal(result.websiteProfiles, 1);
    assert.equal(NodeFS.existsSync(NodePath.join(target, "dev-identity-staging")), false);
  });

  it("voids a copy when a seed publishes into the home while it is read", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    write(NodePath.join(home.stateDir, "environment-id"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\n");
    makeCookieDatabase(
      NodePath.join(
        home.stateDir,
        "electron-userdata",
        "Partitions",
        previewPartitionDirectory("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
        "Cookies",
      ),
      [{ host: ".example.org", name: "session", value: "plain" }],
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "settings.json"), "{}");
    // The copy reads up to the cookie jar before it first waits; the seed lands then.
    const pending = importDevIdentity({ targetStateDir: target, home });
    write(NodePath.join(home.stateDir, "dev-identity.json"), JSON.stringify({ seededAt: "now" }));
    assert.deepEqual(await pending, { status: "home-busy" });
    assert.equal(NodeFS.readFileSync(NodePath.join(target, "settings.json"), "utf8"), "{}");
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(target, "secrets")), []);
  });

  it("voids a copy when a seed takes the home while it is read", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    write(NodePath.join(home.stateDir, "environment-id"), "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa\n");
    makeCookieDatabase(
      NodePath.join(
        home.stateDir,
        "electron-userdata",
        "Partitions",
        previewPartitionDirectory("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
        "Cookies",
      ),
      [{ host: ".example.org", name: "session", value: "plain" }],
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "settings.json"), "{}");
    const pending = importDevIdentity({ targetStateDir: target, home });
    // A seed holds the home, its marker not yet replaced.
    const release = acquireHomeLock(home);
    try {
      assert.deepEqual(await pending, { status: "home-busy" });
    } finally {
      release();
    }
    assert.equal(NodeFS.readFileSync(NodePath.join(target, "settings.json"), "utf8"), "{}");
  });

  it("does not move the home to another checkout while its app runs", () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    linkHomeCheckout(root, home);
    const other = NodePath.join(root, "other", "scient-desktop-identity");
    write(NodePath.join(other, "scripts", "dev-identity.mjs"), PROTOCOL_LINE);
    assert.throws(
      () =>
        setupHomeCheckout({
          repoRoot: root,
          checkout: other,
          home,
          run: () => {},
          isRunning: () => true,
        }),
      /stop it there/u,
    );
    assert.equal(NodeFS.existsSync(NodePath.join(other, ".scient-next")), false);
    setupHomeCheckout({
      repoRoot: root,
      checkout: other,
      home,
      run: () => {},
      isRunning: () => false,
    });
    assert.equal(readJson(NodePath.join(home.root, "dev-identity-home.json")).checkout, other);
  });

  it("readies the home only for its own checkout, never during a seed", () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const checkout = linkHomeCheckout(root, home);
    const installed = { stateDir: NodePath.join(root, "installed", "userdata") };
    const stateRoot = NodePath.join(checkout, ".scient-next");
    // Another checkout whose state folder alone links to the home's.
    const other = NodePath.join(root, "other");
    NodeFS.mkdirSync(NodePath.join(other, ".scient-next"), { recursive: true });
    NodeFS.symlinkSync(home.stateDir, NodePath.join(other, ".scient-next", "scient-next-dev"));
    assert.throws(
      () =>
        prepareHomeStart({
          checkoutRoot: other,
          stateRoot: NodePath.join(other, ".scient-next"),
          home,
          installed,
        }),
      /only its own checkout/u,
    );
    const release = acquireHomeLock(home);
    try {
      assert.equal(
        prepareHomeStart({ checkoutRoot: checkout, stateRoot, home, installed }),
        "seeding",
      );
    } finally {
      release();
    }
    const leftover = NodePath.join(home.stateDir, "dev-identity-staging", "x");
    write(leftover, "plain");
    assert.equal(prepareHomeStart({ checkoutRoot: checkout, stateRoot, home, installed }), "ready");
    assert.equal(NodeFS.existsSync(leftover), false);
    assert.equal(
      prepareHomeStart({
        checkoutRoot: root,
        stateRoot: NodePath.join(root, "candidate"),
        home,
        installed,
      }),
      "not-home",
    );
  });

  it("keeps a seed out while a runner holds the home, and the runner out while a seed does", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const checkout = linkHomeCheckout(root, home);
    const stateRoot = NodePath.join(checkout, ".scient-next");
    const installedState = NodePath.join(root, "installed", "userdata");
    write(NodePath.join(installedState, "secrets", "accounts-vault.bin"), Buffer.from([1, 0]));
    const installed = {
      stateDir: installedState,
      userData: root,
      vaultKeychainAccount: "a",
      cookieKeychains: [],
    };
    const claim = claimHomeStart({ checkoutRoot: checkout, stateRoot, home, installed });
    assert.equal(claim.status, "ready");
    const seed = () =>
      seedDevIdentityHome({
        home,
        installed,
        readKeychain: async () => null,
        force: true,
        isRunning: (target) => homeAppIsRunning(target, undefined, undefined, noOpenFiles),
      });
    assert.match(String(await seed().catch((error) => error)), /Quit Scient \(Dev\)/u);
    claim.release();
    // Released: the seed gets as far as the Keychain.
    assert.match(String(await seed().catch((error) => error)), /Keychain did not give/u);

    // A process still holding the home's databases open keeps it running, whoever started it.
    assert.equal(
      homeAppIsRunning(
        home,
        () => false,
        Date.now,
        () => [4242],
      ),
      true,
    );
    assert.equal(
      homeAppIsRunning(home, () => false, Date.now, noOpenFiles),
      false,
    );

    const release = acquireHomeLock(home);
    try {
      const blocked = claimHomeStart({ checkoutRoot: checkout, stateRoot, home, installed });
      assert.equal(blocked.status, "seeding");
      assert.deepEqual(NodeFS.readdirSync(NodePath.join(home.root, "dev-identity-runners")), []);
    } finally {
      release();
    }
  });

  it("keeps the home claimed while the runner's children outlive it", () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const checkout = linkHomeCheckout(root, home);
    const installed = { stateDir: NodePath.join(root, "installed", "userdata") };
    const claim = claimHomeStart({
      checkoutRoot: checkout,
      stateRoot: NodePath.join(checkout, ".scient-next"),
      home,
      installed,
      pid: 900_001,
    });
    claim.holdGroup(77);
    // The runner (900001) is gone; a process of the group it started is not.
    assert.equal(
      homeAppIsRunning(home, (pid) => pid === -77, Date.now, noOpenFiles),
      true,
    );
    assert.equal(
      homeAppIsRunning(home, () => false, Date.now, noOpenFiles),
      false,
    );
    claim.release();
    assert.equal(
      homeAppIsRunning(home, (pid) => pid === -77, Date.now, noOpenFiles),
      false,
    );
  });

  it("finishes a candidate's stopped copy before a direct start opens it", () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    const checkout = NodePath.join(root, "candidate");
    const secrets = NodePath.join(checkout, ".scient-next", "scient-next-dev", "secrets");
    write(NodePath.join(secrets, "accounts-state.bin"), "old");
    write(NodePath.join(secrets, "accounts-state.bin.dev-identity-staged"), "new");
    write(
      NodePath.join(checkout, ".scient-next", "scient-next-dev", "dev-identity-journal.json"),
      JSON.stringify({
        writes: [
          {
            staged: NodePath.join(secrets, "accounts-state.bin.dev-identity-staged"),
            path: NodePath.join(secrets, "accounts-state.bin"),
          },
        ],
        removals: [],
      }),
    );
    const claim = claimHomeStart({
      checkoutRoot: checkout,
      stateRoot: NodePath.join(checkout, ".scient-next"),
      home,
      installed: { stateDir: NodePath.join(root, "installed", "userdata") },
    });
    assert.equal(claim.status, "not-home");
    assert.equal(NodeFS.readFileSync(NodePath.join(secrets, "accounts-state.bin"), "utf8"), "new");
  });

  it("never runs two starts' copy or recovery in one app at once", async () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    const checkout = NodePath.join(root, "candidate");
    const stateDir = NodePath.join(checkout, ".scient-next", "scient-next-dev");
    NodeFS.mkdirSync(stateDir, { recursive: true });
    const installed = { stateDir: NodePath.join(root, "installed", "userdata") };
    // Another start holds the app's copy lock for a moment and notes when it lets go.
    const holdCopyLock = async (released) => {
      const holder = NodeChildProcess.spawn(
        process.execPath,
        [
          "-e",
          `const { DatabaseSync } = require("node:sqlite");
           const d = new DatabaseSync(${JSON.stringify(NodePath.join(stateDir, "dev-identity-copy-lock.sqlite"))});
           d.exec("BEGIN EXCLUSIVE"); console.log("held");
           setTimeout(() => {
             require("node:fs").writeFileSync(${JSON.stringify(released)}, "");
             d.exec("ROLLBACK"); d.close();
           }, 700);`,
        ],
        { stdio: ["ignore", "pipe", "inherit"] },
      );
      try {
        await new Promise((resolve, reject) => {
          holder.stdout.once("data", resolve);
          holder.once("exit", () => reject(new Error("the lock holder exited before holding")));
        });
      } catch (error) {
        holder.kill("SIGKILL");
        throw error;
      }
      return holder;
    };
    for (const [name, start] of [
      [
        "direct",
        async () =>
          claimHomeStart({
            checkoutRoot: checkout,
            stateRoot: NodePath.join(checkout, ".scient-next"),
            home,
            installed,
          }),
      ],
      [
        "managed",
        () =>
          importDevIdentity({
            targetStateDir: stateDir,
            home,
            installed,
            environment: { [DEV_IDENTITY_ENV]: "off" },
          }),
      ],
    ]) {
      const released = NodePath.join(root, `released-${name}`);
      const holder = await holdCopyLock(released);
      try {
        await start();
        assert.equal(NodeFS.existsSync(released), true, name);
      } finally {
        holder.kill("SIGKILL");
      }
    }
  });

  it("frees the seed lock the moment its process dies, and never hands it to two", async () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    const release = acquireHomeLock(home);
    assert.throws(() => acquireHomeLock(home), /Another seed or setup/u);
    release();
    const module = NodeURL.pathToFileURL(NodePath.join(import.meta.dirname, "dev-identity.mjs"));
    const holder = NodeChildProcess.spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const m = await import(${JSON.stringify(module.href)});
         // Kept referenced: a collected lock connection would close and free the lock.
         globalThis.release = m.acquireHomeLock(${JSON.stringify(home)}); console.log("held");
         setInterval(() => {}, 1000);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise((resolve, reject) => {
        holder.stdout.once("data", resolve);
        holder.once("exit", () => reject(new Error("the lock holder exited before holding")));
      });
      assert.equal(homeIsLocked(home), true);
    } catch (error) {
      holder.kill("SIGKILL");
      throw error;
    }
    holder.kill("SIGKILL");
    await new Promise((resolve) => holder.once("exit", resolve));
    assert.equal(homeIsLocked(home), false);
    acquireHomeLock(home)();
  });

  it("sees another process that holds a file open in the home", async () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    const database = NodePath.join(home.stateDir, "statev2.sqlite");
    write(database, "");
    const holder = NodeChildProcess.spawn(
      process.execPath,
      [
        "-e",
        `require("node:fs").openSync(${JSON.stringify(database)}, "r"); console.log("open");
         setInterval(() => {}, 1000);`,
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await new Promise((resolve) => holder.stdout.once("data", resolve));
      assert.equal(
        homeAppIsRunning(home, () => false),
        true,
      );
    } finally {
      holder.kill("SIGKILL");
    }
    await new Promise((resolve) => holder.once("exit", resolve));
    assert.equal(
      homeAppIsRunning(home, () => false),
      false,
    );
  });

  it("never gives a home a new key over records an existing key sealed", () => {
    const root = scratch();
    const keychain = homeAt(NodePath.join(root, "keychain"));
    write(
      NodePath.join(keychain.stateDir, "secrets", "accounts-vault.bin"),
      Buffer.from([1, 9, 9]),
    );
    assert.equal(ensurePortableVault(keychain.stateDir), false);
    assert.equal(vaultProtection(keychain.stateDir), "keychain");

    const keyless = homeAt(NodePath.join(root, "keyless"));
    const model = "custom-model-77777777-7777-4777-8777-777777777777.bin";
    write(NodePath.join(keyless.stateDir, "secrets", model), Buffer.from([0xff, 1, 2, 3]));
    assert.equal(ensurePortableVault(keyless.stateDir), false);
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(keyless.stateDir, "secrets")), [model]);
  });

  it("never writes into a data folder linked to the home or the installed app", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const candidate = NodePath.join(root, "candidate");
    NodeFS.mkdirSync(candidate);
    const linked = NodePath.join(candidate, "scient-next-dev");
    NodeFS.symlinkSync(home.stateDir, linked);
    const before = NodeFS.readdirSync(NodePath.join(home.stateDir, "secrets")).sort();
    assert.equal(
      (await importDevIdentity({ targetStateDir: linked, home })).status,
      "refused-target",
    );
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(home.stateDir, "secrets")).sort(), before);

    const installedState = NodePath.join(root, "installed", "userdata");
    NodeFS.mkdirSync(installedState, { recursive: true });
    const other = NodePath.join(root, "other");
    NodeFS.mkdirSync(other);
    NodeFS.symlinkSync(installedState, NodePath.join(other, "scient-next-dev"));
    const result = await importDevIdentity({
      targetStateDir: NodePath.join(other, "scient-next-dev"),
      home,
      installed: { stateDir: installedState },
    });
    assert.equal(result.status, "refused-target");
    assert.deepEqual(NodeFS.readdirSync(installedState), []);
  });

  it("changes nothing in a dev app when a replacement cannot be written", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "secrets", "custom-model-old.bin"), "old");
    write(NodePath.join(target, "settings.json"), "{}");
    // The home's connectors cannot be read, after the secrets were staged.
    const connectors = NodePath.join(home.stateDir, "connectors");
    NodeFS.chmodSync(connectors, 0o000);
    let result;
    try {
      result = await importDevIdentity({ targetStateDir: target, home });
    } finally {
      NodeFS.chmodSync(connectors, 0o700);
    }
    assert.equal(result.status, "copy-failed");
    assert.equal(
      NodeFS.readFileSync(NodePath.join(target, "secrets", "custom-model-old.bin"), "utf8"),
      "old",
    );
    assert.deepEqual(
      NodeFS.readdirSync(NodePath.join(target, "secrets")).filter((name) =>
        name.includes("staged"),
      ),
      [],
    );
    assert.equal(NodeFS.existsSync(NodePath.join(target, "dev-identity-journal.json")), false);
  });

  it("finishes a copy that stopped while publishing, before the app opens its vault", async () => {
    const root = scratch();
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const secrets = NodePath.join(target, "secrets");
    write(NodePath.join(secrets, "accounts-master-key.bin"), "old-key");
    write(NodePath.join(secrets, "accounts-master-key.bin.dev-identity-staged"), "new-key");
    write(NodePath.join(secrets, "accounts-vault.bin.dev-identity-staged"), "new-sentinel");
    write(NodePath.join(secrets, "accounts-vault.bin"), "new-sentinel-already-moved");
    write(NodePath.join(secrets, "custom-model-old.bin"), "stale");
    write(
      NodePath.join(target, "dev-identity-journal.json"),
      JSON.stringify({
        writes: [
          {
            staged: NodePath.join(secrets, "accounts-master-key.bin.dev-identity-staged"),
            path: NodePath.join(secrets, "accounts-master-key.bin"),
          },
          {
            staged: NodePath.join(secrets, "accounts-vault.bin.dev-identity-staged"),
            path: NodePath.join(secrets, "accounts-vault.bin"),
          },
        ],
        removals: [NodePath.join(secrets, "custom-model-old.bin")],
      }),
    );
    const result = await importDevIdentity({
      targetStateDir: target,
      home: homeAt(NodePath.join(root, "no-home")),
    });
    assert.equal(result.status, "no-home");
    assert.equal(
      NodeFS.readFileSync(NodePath.join(secrets, "accounts-master-key.bin"), "utf8"),
      "new-key",
    );
    assert.equal(
      NodeFS.readFileSync(NodePath.join(secrets, "accounts-vault.bin"), "utf8"),
      "new-sentinel",
    );
    assert.equal(NodeFS.existsSync(NodePath.join(secrets, "custom-model-old.bin")), false);
    assert.equal(NodeFS.existsSync(NodePath.join(target, "dev-identity-journal.json")), false);

    write(NodePath.join(target, "dev-identity-journal.json"), "{broken");
    const error = await importDevIdentity({
      targetStateDir: target,
      home: homeAt(NodePath.join(root, "no-home")),
    }).catch((cause) => cause);
    assert.equal(error?.fatal, true);
  });

  it("refuses a dev app whose secrets folder is a link elsewhere", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const elsewhere = NodePath.join(root, "elsewhere");
    NodeFS.mkdirSync(elsewhere);
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    NodeFS.mkdirSync(target, { recursive: true });
    NodeFS.symlinkSync(elsewhere, NodePath.join(target, "secrets"));
    const error = await importDevIdentity({ targetStateDir: target, home }).catch((cause) => cause);
    assert.equal(error?.fatal, true);
    assert.deepEqual(NodeFS.readdirSync(elsewhere), []);
  });

  it("refuses a snapshot whose settings name a stored secret that is missing", () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const redacted = "\u2022\u2022\u2022\u2022\u2022\u2022";
    write(
      NodePath.join(home.stateDir, "settings.json"),
      JSON.stringify({
        sourceControlHosts: { github: { token: { "GitHub.com ": redacted } } },
        textGenerators: { tg: { apiKey: redacted } },
        providerInstances: { claude: { driver: "claudeAgent", config: { apiKey: redacted } } },
      }),
    );
    assert.equal(captureIdentity(home.stateDir, { attempts: 1 }), undefined);
    const b = (value) => Buffer.from(value).toString("base64url");
    for (const name of [
      `source-control-${b("github")}-${b("token")}-${b("github.com")}`,
      `text-generator-${b("tg")}-${b("apiKey")}`,
      `provider-config-${b("claude")}-${b("claudeAgent")}-${b("apiKey")}`,
    ]) {
      write(NodePath.join(home.stateDir, "secrets", `${name}.bin`), "value");
    }
    assert.ok(captureIdentity(home.stateDir, { attempts: 1 }));
  });

  it("keeps plain install keys that happen to start with 0xff when the vault key changes", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const signing = Buffer.concat([Buffer.from([0xff]), NodeCrypto.randomBytes(31)]);
    write(NodePath.join(target, "secrets", "server-signing-key.bin"), signing);
    write(NodePath.join(target, "secrets", "secret-request-salt.bin"), Buffer.from([0xff, 7]));
    assert.equal((await importDevIdentity({ targetStateDir: target, home })).status, "imported");
    assert.deepEqual(
      NodeFS.readFileSync(NodePath.join(target, "secrets", "server-signing-key.bin")),
      signing,
    );
    assert.ok(NodeFS.existsSync(NodePath.join(target, "secrets", "secret-request-salt.bin")));
  });

  it("drops connector Undo history and keeps connector state private", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "settings.json"), "{}");
    write(NodePath.join(target, "connector-history", "con_x", "created.json"), "{}");
    await importDevIdentity({ targetStateDir: target, home });
    assert.equal(NodeFS.existsSync(NodePath.join(target, "connector-history")), false);
    assert.equal(
      NodeFS.statSync(NodePath.join(target, "scient-extensions.json")).mode & 0o777,
      0o600,
    );
  });

  it("refreshes source-control hosts with their secret slots on every start", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    write(
      NodePath.join(home.stateDir, "settings.json"),
      JSON.stringify({ sourceControlHosts: { github: { enabled: true } } }),
    );
    write(
      NodePath.join(home.stateDir, "secrets", "source-control-Z2l0aHVi-dG9rZW4.bin"),
      "gh-token",
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "settings.json"), JSON.stringify({ sourceControlHosts: {} }));
    write(NodePath.join(target, "client-settings.json"), "{}");
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(readJson(NodePath.join(target, "settings.json")).sourceControlHosts, {
      github: { enabled: true },
    });
    assert.ok(
      NodeFS.existsSync(NodePath.join(target, "secrets", "source-control-Z2l0aHVi-dG9rZW4.bin")),
    );
  });

  it("drops sharing records from copied browser profiles", () => {
    assert.deepEqual(
      scrubAccountsState({
        profiles: [{ profileId: "p", access: "ask", send: {}, sharedWith: [], received: [{}] }],
      }),
      { profiles: [{ profileId: "p", access: "ask" }] },
    );
  });

  it("reads a migrated jar and writes the jar a fresh profile opens, leaving the source alone", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const partition = NodePath.join(
      home.stateDir,
      "electron-userdata",
      "Partitions",
      previewPartitionDirectory("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"),
    );
    makeCookieDatabase(NodePath.join(partition, "Network", "Cookies"), [
      { host: ".example.org", name: "session", value: "migrated" },
    ]);
    write(NodePath.join(partition, "Network", "NetworkDataMigrated"), "");
    // A stale pre-migration jar Chromium no longer opens.
    makeCookieDatabase(NodePath.join(partition, "Cookies"), [
      { host: ".example.org", name: "session", value: "stale" },
    ]);
    const sourceFiles = NodeFS.readdirSync(NodePath.join(partition, "Network")).sort();
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    await importDevIdentity({ targetStateDir: target, home });
    const environmentId = NodeFS.readFileSync(
      NodePath.join(target, "environment-id"),
      "utf8",
    ).trim();
    const targetPartition = NodePath.join(
      target,
      "electron-userdata",
      "Partitions",
      previewPartitionDirectory(environmentId),
    );
    assert.equal(cookieDatabasePath(targetPartition), NodePath.join(targetPartition, "Cookies"));
    assert.deepEqual(readCookies(NodePath.join(targetPartition, "Cookies")), [
      { name: "session", value: "migrated", sealed: 0 },
    ]);
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(partition, "Network")).sort(), sourceFiles);
  });
});

describe("cookie jar placement", () => {
  it("writes into Network/ when the target profile has already migrated there", async () => {
    const root = scratch();
    const { home } = makeFileVaultHome(NodePath.join(root, "home"));
    const homeEnvironment = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    makeCookieDatabase(
      NodePath.join(
        home.stateDir,
        "electron-userdata",
        "Partitions",
        previewPartitionDirectory(homeEnvironment),
        "Cookies",
      ),
      [{ host: ".example.org", name: "session", value: "home" }],
    );
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "environment-id"), "cccccccc-cccc-4ccc-8ccc-cccccccccccc\n");
    const partition = NodePath.join(
      target,
      "electron-userdata",
      "Partitions",
      previewPartitionDirectory("cccccccc-cccc-4ccc-8ccc-cccccccccccc"),
    );
    write(NodePath.join(partition, "Network", "NetworkDataMigrated"), "");
    await importDevIdentity({ targetStateDir: target, home });
    assert.deepEqual(readCookies(NodePath.join(partition, "Network", "Cookies")), [
      { name: "session", value: "home", sealed: 0 },
    ]);
    assert.equal(NodeFS.existsSync(NodePath.join(partition, "Cookies")), false);
  });
});

describe("third review guards", () => {
  it("does not start a home whose data folder is linked into the installed app", async () => {
    const root = scratch();
    const installedState = NodePath.join(root, "installed", "userdata");
    NodeFS.mkdirSync(installedState, { recursive: true });
    const home = homeAt(NodePath.join(root, "home"));
    NodeFS.mkdirSync(home.root, { recursive: true });
    NodeFS.symlinkSync(installedState, home.stateDir);
    const error = await importDevIdentity({
      targetStateDir: home.stateDir,
      home,
      installed: { stateDir: installedState },
    }).catch((cause) => cause);
    assert.equal(error?.fatal, true);
    assert.deepEqual(NodeFS.readdirSync(installedState), []);
  });

  it("refuses to seed while the home checkout runs an older version", async () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    const checkout = NodePath.join(root, "scient-desktop-identity");
    write(
      NodePath.join(checkout, "scripts", "dev-identity.mjs"),
      "export const DEV_IDENTITY_PROTOCOL = 0;\n",
    );
    write(NodePath.join(home.root, "dev-identity-home.json"), JSON.stringify({ checkout }));
    const stateDir = NodePath.join(root, "installed", "userdata");
    NodeFS.mkdirSync(stateDir, { recursive: true });
    const error = await seedDevIdentityHome({
      home,
      installed: { stateDir, userData: root, vaultKeychainAccount: "a", cookieKeychains: [] },
      readKeychain: async () => null,
      isRunning: () => false,
    }).catch((cause) => cause);
    assert.match(String(error), /older dev identity version/u);
  });

  it("checks the commit has this module version before creating the home checkout", () => {
    const root = scratch();
    const home = homeAt(NodePath.join(root, "home"));
    const checkout = NodePath.join(root, "scient-desktop-identity");
    for (const blob of [undefined, "export const DEV_IDENTITY_PROTOCOL = 0;\n"]) {
      const calls = [];
      assert.throws(
        () =>
          setupHomeCheckout({
            repoRoot: root,
            checkout,
            ref: "abc123",
            home,
            run: (_command, args) => calls.push(args.slice(2).join(" ")),
            readGitFile: () => blob,
          }),
        /does not have this dev identity version/u,
      );
      assert.deepEqual(calls, []);
      assert.equal(NodeFS.existsSync(checkout), false);
    }
  });

  it("refuses to replay a journal whose paths now lead outside the app", async () => {
    const root = scratch();
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    const outside = NodePath.join(root, "outside");
    write(NodePath.join(outside, "Cookies"), "someone else's jar");
    const network = NodePath.join(target, "electron-userdata", "Partitions", "p", "Network");
    NodeFS.mkdirSync(NodePath.dirname(network), { recursive: true });
    NodeFS.symlinkSync(outside, network);
    write(NodePath.join(outside, "Cookies.dev-identity-staged"), "replacement");
    write(
      NodePath.join(target, "dev-identity-journal.json"),
      JSON.stringify({
        writes: [
          {
            staged: NodePath.join(network, "Cookies.dev-identity-staged"),
            path: NodePath.join(network, "Cookies"),
          },
        ],
        removals: [],
      }),
    );
    const error = await importDevIdentity({
      targetStateDir: target,
      home: homeAt(NodePath.join(root, "no-home")),
    }).catch((cause) => cause);
    assert.equal(error?.fatal, true);
    assert.equal(
      NodeFS.readFileSync(NodePath.join(outside, "Cookies"), "utf8"),
      "someone else's jar",
    );
  });
});

describe("connector sign-ins never travel", () => {
  const ref = "connector-12121212-1212-4212-8212-121212121212";
  const connectorId = "con_linear";
  const url = "https://mcp.linear.example/mcp";
  const HOME_ENV = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const CANDIDATE_ENV = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  /** A sign-in as the server stores it; `owner` is the app that made it. */
  const grant = (grantId, owner) => ({
    format: 1,
    ...(owner === undefined ? {} : { ownerEnvironmentId: owner }),
    ownClient: { clientId: "owner-client", clientSecret: "owner-secret" },
    registrations: [
      { issuer: "https://idp", redirectUri: "http://127.0.0.1:1/cb", client: { client_id: "dcr" } },
    ],
    session: {
      grantId,
      authorizationServerUrl: "https://idp",
      resource: url,
      issuer: "https://idp",
      redirectUri: "http://127.0.0.1:1/cb",
      client: { client_id: "dcr" },
      accessToken: `access-${grantId}`,
      tokenType: "Bearer",
      refreshToken: `refresh-${grantId}`,
    },
  });
  const oauthConnector = (status = "connected") => ({
    connectorId,
    serverName: "linear",
    displayName: "Linear",
    url,
    auth: { type: "oauth", credentialRef: ref, issuer: "https://idp" },
    status,
    authRevision: 4,
  });
  const writeGrant = (stateDir, key, grantId, owner) =>
    write(
      NodePath.join(stateDir, "secrets", `${ref}.bin`),
      encrypt(
        key,
        ref,
        Buffer.from(
          JSON.stringify(connectorEnvelope("oauth-connection", grant(grantId, owner), connectorId)),
        ),
      ),
    );
  const readMaterial = (stateDir) => {
    const key = NodeFS.readFileSync(NodePath.join(stateDir, "secrets", "accounts-master-key.bin"));
    const envelope = JSON.parse(
      decrypt(key, ref, NodeFS.readFileSync(NodePath.join(stateDir, "secrets", `${ref}.bin`))),
    );
    return JSON.parse(Buffer.from(envelope.material, "base64").toString());
  };
  const connectorOf = (stateDir) =>
    readJson(NodePath.join(stateDir, "scient-extensions.json")).connectors[0];
  const writeConnectors = (stateDir, connectors) =>
    write(
      NodePath.join(stateDir, "scient-extensions.json"),
      JSON.stringify({ formatVersion: 3, connectors }),
    );
  const homeWithGrant = (root) => {
    const made = makeFileVaultHome(NodePath.join(root, "home"));
    writeGrant(made.home.stateDir, made.vault.key, "grant-home", HOME_ENV);
    writeConnectors(made.home.stateDir, [oauthConnector()]);
    return made;
  };
  const candidateAt = (root) => {
    const target = NodePath.join(root, "candidate", "scient-next-dev");
    write(NodePath.join(target, "environment-id"), `${CANDIDATE_ENV}\n`);
    return target;
  };
  const candidateKey = (target) =>
    NodeFS.readFileSync(NodePath.join(target, "secrets", "accounts-master-key.bin"));

  it("gives a dev app the connector and the owner's client, never the home's grant", async () => {
    const root = scratch();
    const { home } = homeWithGrant(root);
    const target = candidateAt(root);

    assert.equal((await importDevIdentity({ targetStateDir: target, home })).status, "imported");

    const material = readMaterial(target);
    assert.isUndefined(material.session);
    assert.deepEqual(material.registrations, []);
    assert.deepEqual(material.ownClient, {
      clientId: "owner-client",
      clientSecret: "owner-secret",
    });
    assert.notInclude(
      NodeFS.readFileSync(NodePath.join(target, "secrets", `${ref}.bin`)).toString("latin1"),
      "refresh-",
    );
    // Signed in at the home: borrowed from the home's server, so it stays connected here.
    assert.deepInclude(connectorOf(target), { status: "connected", auth: oauthConnector().auth });
    assert.deepEqual(readJson(NodePath.join(target, "dev-connector-broker.json")), {
      version: 1,
      homeStateDir: home.stateDir,
      connectors: { [connectorId]: { url } },
    });
    assert.equal(readMaterial(home.stateDir).session.grantId, "grant-home");
  });

  it("keeps a sign-in the dev app made itself across later starts", async () => {
    const root = scratch();
    const { home } = homeWithGrant(root);
    const target = candidateAt(root);
    await importDevIdentity({ targetStateDir: target, home });
    // The dev app signs in, into the reference it was given; its server records it as its own.
    writeGrant(target, candidateKey(target), "grant-candidate", CANDIDATE_ENV);
    writeConnectors(target, [{ ...oauthConnector(), authRevision: 9 }]);

    await importDevIdentity({ targetStateDir: target, home });

    assert.equal(readMaterial(target).session.grantId, "grant-candidate");
    assert.deepInclude(connectorOf(target), { status: "connected", authRevision: 9 });
    // Its own sign-in: nothing is borrowed for it any more.
    assert.isFalse(NodeFS.existsSync(NodePath.join(target, "dev-connector-broker.json")));
  });

  it("retires any grant the dev app did not make, however it got there", async () => {
    const root = scratch();
    const { home, vault } = homeWithGrant(root);
    const target = candidateAt(root);
    await importDevIdentity({ targetStateDir: target, home });
    // An older launcher copied the home's grant over, from before owners were recorded or after.
    for (const owner of [undefined, HOME_ENV]) {
      writeGrant(target, candidateKey(target), "grant-home", owner);
      writeConnectors(target, [oauthConnector()]);
      await importDevIdentity({ targetStateDir: target, home });
      assert.isUndefined(readMaterial(target).session);
    }
    // Protected sync elsewhere must not skip cleanup or change the disabled status.
    NodeFS.mkdirSync(NodePath.join(home.root, "worktree-grants"));
    writeGrant(target, candidateKey(target), "grant-home", HOME_ENV);
    writeConnectors(target, [oauthConnector()]);
    assert.equal((await importDevIdentity({ targetStateDir: target, home })).status, "protected");
    assert.isUndefined(readMaterial(target).session);
    // With the identity off, still retired, and nothing borrowed.
    writeGrant(target, candidateKey(target), "grant-home", HOME_ENV);
    writeConnectors(target, [oauthConnector()]);
    const off = await importDevIdentity({
      targetStateDir: target,
      home,
      environment: { [DEV_IDENTITY_ENV]: "off" },
    });
    assert.equal(off.status, "disabled");
    assert.isUndefined(readMaterial(target).session);
    assert.equal(connectorOf(target).status, "needs-auth");
    assert.isFalse(NodeFS.existsSync(NodePath.join(target, "dev-connector-broker.json")));
    void vault;
  });

  it("leaves a profile that never took a copy, and records no key here opens", () => {
    const root = scratch();
    const standalone = candidateAt(root);
    const key = NodeCrypto.randomBytes(32);
    write(NodePath.join(standalone, "secrets", "accounts-master-key.bin"), key);
    writeGrant(standalone, key, "grant-standalone");
    writeConnectors(standalone, [oauthConnector()]);
    assert.isFalse(retireCopiedOAuthGrants(standalone));
    assert.equal(readMaterial(standalone).session.grantId, "grant-standalone");

    // A copied profile whose record no key here opens keeps it as it is.
    write(NodePath.join(standalone, "dev-identity.json"), "{}");
    NodeFS.rmSync(NodePath.join(standalone, "secrets", "accounts-master-key.bin"));
    const before = NodeFS.readFileSync(NodePath.join(standalone, "secrets", `${ref}.bin`));
    assert.isFalse(retireCopiedOAuthGrants(standalone));
    assert.deepEqual(
      NodeFS.readFileSync(NodePath.join(standalone, "secrets", `${ref}.bin`)),
      before,
    );
  });

  it("never takes an ownerless grant as the app's own when the app has no id", async () => {
    const root = scratch();
    const { home } = homeWithGrant(root);
    const target = candidateAt(root);
    await importDevIdentity({ targetStateDir: target, home });
    writeGrant(target, candidateKey(target), "grant-legacy");
    writeConnectors(target, [oauthConnector()]);
    NodeFS.rmSync(NodePath.join(target, "environment-id"));
    assert.isTrue(retireCopiedOAuthGrants(target));
    assert.isUndefined(readMaterial(target).session);
  });

  it("stops borrowing on a direct start with the identity off", async () => {
    const root = scratch();
    const { home } = homeWithGrant(root);
    const target = candidateAt(root);
    await importDevIdentity({ targetStateDir: target, home });
    assert.isTrue(stopBorrowing(target));
    assert.equal(connectorOf(target).status, "needs-auth");
    assert.isFalse(NodeFS.existsSync(NodePath.join(target, "dev-connector-broker.json")));
    assert.isFalse(stopBorrowing(target));
  });

  it("borrows nothing for a connector the home has not signed in", async () => {
    const root = scratch();
    const { home } = homeWithGrant(root);
    writeConnectors(home.stateDir, [oauthConnector("needs-auth")]);
    const target = candidateAt(root);
    await importDevIdentity({ targetStateDir: target, home });
    assert.equal(connectorOf(target).status, "needs-auth");
    assert.isFalse(NodeFS.existsSync(NodePath.join(target, "dev-connector-broker.json")));
  });

  it("seeds the home without the installed app's grants, keeping the home's own", async () => {
    const root = scratch();
    const installedRoot = NodePath.join(root, "installed");
    const stateDir = NodePath.join(installedRoot, "userdata");
    const key = NodeCrypto.randomBytes(32);
    write(
      NodePath.join(stateDir, "secrets", "accounts-vault.bin"),
      Buffer.concat([Buffer.from([1]), encrypt(key, "accounts-vault", Buffer.alloc(0))]),
    );
    writeGrant(stateDir, key, "grant-installed", "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
    writeConnectors(stateDir, [oauthConnector()]);
    const before = NodeFS.readFileSync(NodePath.join(stateDir, "secrets", `${ref}.bin`));
    const home = homeAt(NodePath.join(root, "home"));
    const installed = {
      stateDir,
      userData: NodePath.join(installedRoot, "none"),
      vaultKeychainAccount: "a",
      cookieKeychains: [],
    };
    const readKeychain = async (service) =>
      service === "Scient Accounts" ? key.toString("base64") : null;

    await seedDevIdentityHome({ home, installed, readKeychain, isRunning: () => false });
    assert.isUndefined(readMaterial(home.stateDir).session);
    assert.equal(connectorOf(home.stateDir).status, "needs-auth");
    assert.deepEqual(NodeFS.readFileSync(NodePath.join(stateDir, "secrets", `${ref}.bin`)), before);

    // The home signs in itself; a forced seed keeps that sign-in.
    write(NodePath.join(home.stateDir, "environment-id"), `${HOME_ENV}\n`);
    const homeKey = NodeFS.readFileSync(
      NodePath.join(home.stateDir, "secrets", "accounts-master-key.bin"),
    );
    writeGrant(home.stateDir, homeKey, "grant-home", HOME_ENV);
    writeConnectors(home.stateDir, [oauthConnector()]);
    await seedDevIdentityHome({
      home,
      installed,
      readKeychain,
      isRunning: () => false,
      force: true,
    });
    assert.equal(readMaterial(home.stateDir).session.grantId, "grant-home");
    assert.equal(connectorOf(home.stateDir).status, "connected");
  });
});

it("requires a current worktree grant and never stages a file key for protected copies", async () => {
  const root = NodeFS.realpathSync(scratch());
  const home = homeAt(NodePath.join(root, "home"));
  linkHomeCheckout(root, home);
  const checkout = NodePath.join(root, "candidate");
  write(NodePath.join(checkout, ".git"), "");
  write(NodePath.join(checkout, "scripts/dev-identity.mjs"), PROTOCOL_LINE);
  const target = NodePath.join(checkout, ".scient-next", "scient-next-dev");
  const secret = (state, name) => NodePath.join(state, "secrets", name + ".bin");
  const sourceKey = NodeCrypto.randomBytes(32),
    targetKey = NodeCrypto.randomBytes(32);
  for (const [dir, key] of [
    [home.stateDir, sourceKey],
    [target, targetKey],
  ]) {
    write(
      secret(dir, "accounts-vault"),
      Buffer.concat([
        Buffer.from([2]),
        NodeCrypto.randomBytes(16),
        encrypt(key, "accounts-vault", Buffer.alloc(0)),
      ]),
    );
  }
  const name = "accounts-value-" + NodeCrypto.randomUUID();
  write(secret(home.stateDir, name), encrypt(sourceKey, name, Buffer.from("sample")));
  const installed = { stateDir: NodePath.join(root, "installed") };
  write(
    NodePath.join(installed.stateDir, "settings.json"),
    JSON.stringify({ favorites: ["current"] }),
  );
  write(
    NodePath.join(home.stateDir, DEV_IDENTITY_MARKER),
    JSON.stringify({ seededFrom: installed.stateDir }),
  );
  const sentinel = NodeFS.readFileSync(secret(target, "accounts-vault"));
  const approve = (action) =>
    manageDevTrust({ home, checkout, action, authorize: async () => true });
  let revoke = false;
  const sync = () =>
    syncProtectedCheckout({
      home,
      checkout,
      installed,
      exchange: async (_owner, req) => {
        const transfer = Buffer.from(req.key, "base64");
        const convert = (rows, from, to) =>
          Object.fromEntries(
            Object.entries(rows).map(([id, blob]) => [
              id,
              encrypt(to, id, decrypt(from, id, Buffer.from(blob, "base64"))).toString("base64"),
            ]),
          );
        return {
          load: {
            source: convert(req.source, sourceKey, transfer),
            target: convert(req.target, targetKey, transfer),
          },
          save: async (rows) => {
            if (revoke) await approve("revoke");
            return convert(rows, transfer, targetKey);
          },
          close() {},
        };
      },
    });
  await NodeAssert.rejects(sync, /approval/);
  await approve("trust");
  const result = await sync();
  assert.equal(result.status, "imported", JSON.stringify(result));
  assert.deepEqual(readJson(NodePath.join(target, "settings.json")).favorites, ["current"]);
  assert.equal(
    decrypt(targetKey, name, NodeFS.readFileSync(secret(target, name))).toString(),
    "sample",
  );
  assert.isFalse(NodeFS.existsSync(secret(target, "accounts-master-key")));
  assert.deepEqual(NodeFS.readFileSync(secret(target, "accounts-vault")), sentinel);
  const marker = NodePath.join(target, DEV_IDENTITY_MARKER);
  const first = readJson(marker);
  assert.equal(first.sequence, 1);
  write(marker, JSON.stringify({ ...first, sequence: 2 }));
  await NodeAssert.rejects(sync, /Stale/);
  write(marker, JSON.stringify(first));
  revoke = true;
  await NodeAssert.rejects(sync, /approval/);
  await NodeAssert.rejects(sync, /approval/);
  assert.deepEqual(readJson(marker), first);
});

it("reports a shared sign-in that was turned on but does not answer", async () => {
  // A short path: macOS limits a socket's to 104 bytes.
  const homeDir = NodeFS.mkdtempSync("/tmp/sis-");
  temporaryRoots.push(homeDir);
  const root = NodePath.join(homeDir, ".local", "share", "scient-dev-chatgpt");
  const check = (environment = {}) => sharedSignInProblem({ homeDir, environment });
  assert.equal(await check(), undefined);
  write(NodePath.join(root, "share-with-dev-apps"), "");
  assert.match(await check(), /not running/u);
  assert.equal(await check({ [DEV_IDENTITY_ENV]: "off" }), undefined);
  const server = NodeNet.createServer();
  await new Promise((resolve) => server.listen(NodePath.join(root, "broker.sock"), resolve));
  try {
    assert.equal(await check(), undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
