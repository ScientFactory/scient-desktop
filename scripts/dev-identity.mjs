// One identity for every local dev app. When a candidate starts it reads the installed app's plain
// settings, and copies accounts, keys, connectors and website sign-ins from the identity home, which
// `seed` and `refresh` fill from the installed app. All copies go one way, and the installed app is
// only ever read. See docs/operations/local-dev-app.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

export const DEV_IDENTITY_ENV = "SCIENT_DEV_IDENTITY";
/** Bumped whenever the lock, journal or vault handling changes; home and seed must agree. */
export const DEV_IDENTITY_PROTOCOL = 4;
export const DEV_IDENTITY_MARKER = "dev-identity.json";
const JOURNAL = "dev-identity-journal.json";
const HOME_RECORD = "dev-identity-home.json";
/** The seed lock: an exclusive SQLite transaction the OS drops with its process, however it ends. */
const HOME_LOCK = "dev-identity-lock.sqlite";
const HOME_CHECKOUT_NAME = "scient-desktop-identity";
const STATE_SUBDIR = "scient-next-dev";
const PREVIEW_PARTITION_DIR_PREFIX = "scient-next-preview-";
const PROFILE_MARKER = "profile-";
const DEFAULT_BROWSER_PROFILE_ID = "default";
const VAULT_SENTINEL = "accounts-vault";
const VAULT_KEY_FILE = "accounts-master-key";
const ACCOUNTS_STATE = "accounts-state";
const SEALED = 0xff;
const SECRET_REDACTED = "••••••";
const CAPTURE_ATTEMPTS = 5;
const COOKIE_COPY_ATTEMPTS = 3;
const STAGED_SUFFIX = ".dev-identity-staged";
const OLD_SUFFIX = ".dev-identity-old";
/** Private scratch inside a state directory; cookie jars are decrypted here, never in /tmp. */
const STAGING_DIR = "dev-identity-staging";
const OAUTH_GRANT_KIND = "oauth-connection";
/** A dev app's connectors whose sign-in it borrows from the home's own server. */
const CONNECTOR_BROKER = "dev-connector-broker.json";
const CONNECTOR_RECORD =
  /^connector-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.bin$/u;

/**
 * Secret records that are the owner's identity, never the install's. Each family is replaced as a
 * set. Left out: signing keys, cloud links, DPoP proofs, inbound `mcp-oauth-*`, managed Codex
 * sign-ins in `provider-auth-*` (Cursor's are added by name) and `accounts-sessions/`.
 */
const IDENTITY_SECRET =
  /^(?:accounts-(?:master-key|vault|state|activity)|accounts-value-[0-9a-f-]{36}|custom-model-.+|connector-.+|provider-env-.+|provider-config-.+|text-generator-.+|overleaf-git-token-.+|source-control-.+)\.bin$/u;
/** Records the vault encrypts directly; a connector record may still be legacy JSON. */
const VAULT_RECORD =
  /^(?:accounts-(?:state|activity)|accounts-value-[0-9a-f-]{36}|connector-[0-9a-f-]{36})$/u;
/**
 * Records AccountsSecretStore seals with the vault key behind a 0xff byte: custom-model keys and
 * secret-request answers (not their plain salt). Other install records may start with 0xff too.
 */
const SEALED_RECORD = /^(?:custom-model-.+|secret-request-[0-9a-f]{32})$/u;
/** A reference from settings, connectors or Accounts to a record that must travel with it. */
const RECORD_REFERENCE = /^(?:accounts-value|connector|custom-model)-[0-9a-f-]{36}$/u;

/** Server settings that describe the owner's models, providers and sign-ins; refreshed every start. */
export const IDENTITY_SETTINGS_KEYS = [
  "customModels",
  "providerInstances",
  "favorites",
  "providerModelPreferences",
  "defaultModelSelection",
  "fallbackModelSelection",
  "textGenerationModelSelection",
  "textGenerators",
  "sourceControlHosts",
  "secretProviders",
];
/** Server settings tied to this install's projects and threads; never copied. */
const LOCAL_SETTINGS_KEYS = new Set([
  "projectSettingsOverrides",
  "projectSettingsFolded",
  "threadSections",
  "threadSectionsGeneralIndex",
  "threadSectionsDeleted",
  "usageAccountingSources",
]);
/** Accounts state that belongs to the install holding it, not to the owner. */
const LOCAL_ACCOUNTS_KEYS = ["senders", "senderKeys", "profileChoices"];
const LOCAL_PROFILE_KEYS = ["send", "sharedWith", "received"];
/** Personal files that follow their source until the dev app changes them; folders go by entry. */
const PROFILE_PATHS = ["keybindings.json", "themes", "skills", "personal-skills.json"];
/** Folders written in place. Linked theme and skill folders are replaced as whole trees. */
const WRITTEN_DIRS = [
  "secrets",
  "connectors",
  "electron-userdata",
  "electron-userdata/Partitions",
  STAGING_DIR,
];

/** A failure after the target started changing; the dev app must not start on it. */
export class DevIdentityFatalError extends Error {
  constructor(message, options) {
    super(message, options);
    this.name = "DevIdentityFatalError";
    this.fatal = true;
  }
}

export function resolveDevIdentityHome(homeDir = NodeOS.homedir()) {
  const root = NodePath.join(homeDir, ".scient-next", "dev-identity");
  return { root, stateDir: NodePath.join(root, STATE_SUBDIR) };
}

const exists = (path) => {
  try {
    NodeFS.lstatSync(path);
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
};

const isLink = (path) => {
  try {
    return NodeFS.lstatSync(path).isSymbolicLink();
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
};

/** The canonical path, also for a path that does not exist yet: its nearest existing parent. */
const realpathOrSelf = (path) => {
  const resolved = NodePath.resolve(path);
  try {
    return NodeFS.realpathSync(resolved);
  } catch {
    const parent = NodePath.dirname(resolved);
    return parent === resolved
      ? resolved
      : NodePath.join(realpathOrSelf(parent), NodePath.basename(resolved));
  }
};

/** The file's identity on disk; the same folder reached through a link or a case alias matches. */
const fileIdentity = (path) => {
  try {
    const stat = NodeFS.statSync(path);
    return `${String(stat.dev)}:${String(stat.ino)}`;
  } catch (error) {
    if (error?.code === "ENOENT" || error?.code === "ENOTDIR") return undefined;
    throw error;
  }
};

const sameFile = (a, b) => {
  const identity = fileIdentity(a);
  return identity !== undefined && identity === fileIdentity(b);
};

/**
 * Whether `path`, existing or not, is `root` or lies inside it, judged by the folders on disk it
 * really sits in, so a link or a differently cased spelling of the same folder cannot slip past.
 */
function within(path, root) {
  const rootIdentity = fileIdentity(root);
  if (rootIdentity === undefined) return false;
  for (let current = realpathOrSelf(path); ;) {
    if (fileIdentity(current) === rootIdentity) return true;
    const parent = NodePath.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

/** A missing file reads as absent; any other failure stops the copy instead of dropping data. */
const readBytes = (path) => {
  try {
    return NodeFS.readFileSync(path);
  } catch (error) {
    if (error?.code === "ENOENT") return undefined;
    throw error;
  }
};

const readText = (path) => readBytes(path)?.toString("utf8");

const parseJsonObject = (text) => {
  try {
    const value = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
  } catch {
    return undefined;
  }
};

const readJsonObject = (path) => {
  const text = readText(path);
  return text === undefined ? undefined : parseJsonObject(text);
};

const jsonBytes = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** Replace a file the way the app does: write beside it, then rename over it. */
function writeFileAtomic(path, data, mode = 0o600) {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
  NodeFS.writeFileSync(temporary, data, { mode, flag: "wx" });
  NodeFS.renameSync(temporary, path);
}

/** Moves one staged file or folder into place; safe to repeat after an interruption. */
function publish({ staged, path, tree }) {
  if (!exists(staged)) return;
  if (tree && exists(path)) {
    NodeFS.rmSync(`${path}${OLD_SUFFIX}`, { recursive: true, force: true });
    NodeFS.renameSync(path, `${path}${OLD_SUFFIX}`);
  }
  NodeFS.renameSync(staged, path);
  if (tree) NodeFS.rmSync(`${path}${OLD_SUFFIX}`, { recursive: true, force: true });
}

const isCopyArtifact = (name) => name.endsWith(STAGED_SUFFIX) || name.endsWith(OLD_SUFFIX);

/** What a copy that died before its journal left in a folder. Only under the app's copy lock. */
function clearAbandonedCopies(folder) {
  if (!exists(folder)) return;
  for (const name of NodeFS.readdirSync(folder)) {
    if (isCopyArtifact(name))
      NodeFS.rmSync(NodePath.join(folder, name), { recursive: true, force: true });
  }
}

/** Every path a copy touches must stay inside the state directory it was made for. */
function assertContained(root, paths) {
  for (const path of paths) {
    if (typeof path !== "string" || !within(NodePath.dirname(path), root)) {
      throw new Error(`${String(path)} leads outside ${root}; nothing was changed there.`);
    }
  }
}

function applyJournal(journalPath, journal) {
  const root = NodePath.dirname(journalPath);
  if (!Array.isArray(journal.writes) || !Array.isArray(journal.removals)) {
    throw new Error(`${journalPath} is not a dev identity journal.`);
  }
  // Checked before anything moves: a link planted since staging cannot redirect the replay.
  assertContained(root, [
    ...journal.writes.flatMap((write) => [write?.staged, write?.path]),
    ...journal.removals,
  ]);
  for (const write of journal.writes) publish(write);
  for (const path of journal.removals) NodeFS.rmSync(path, { recursive: true, force: true });
  NodeFS.rmSync(journalPath, { force: true });
}

/**
 * Finishes a copy that stopped after it began publishing. The journal is written only once every
 * replacement is staged, so finishing it always ends on the complete new set.
 */
export function recoverInterruptedCopy(stateDir) {
  const journalPath = NodePath.join(stateDir, JOURNAL);
  try {
    if (!exists(journalPath)) return false;
    const journal = readJsonObject(journalPath);
    if (journal === undefined) throw new Error(`${journalPath} is unreadable.`);
    applyJournal(journalPath, journal);
  } catch (error) {
    throw new DevIdentityFatalError(
      `Could not finish the interrupted identity copy in ${stateDir}.`,
      { cause: error },
    );
  }
  return true;
}

/**
 * Changes staged beside their targets. Nothing is published until every one is written; then a
 * journal records the set, so an interruption is finished on the next start.
 */
class StagedChanges {
  #root;
  #writes = [];
  #removals = [];

  constructor(root) {
    this.#root = root;
  }

  write(path, data, mode = 0o600) {
    assertContained(this.#root, [path]);
    NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true, mode: 0o700 });
    const staged = `${path}${STAGED_SUFFIX}`;
    NodeFS.rmSync(staged, { recursive: true, force: true });
    NodeFS.writeFileSync(staged, data, { mode, flag: "wx" });
    NodeFS.chmodSync(staged, mode);
    this.#writes.push({ staged, path });
  }

  /** Returns the staged copy's path; its contents keep their timestamps when published. */
  copyTree(source, destination, { personal = false } = {}) {
    assertContained(this.#root, [destination]);
    NodeFS.mkdirSync(NodePath.dirname(destination), { recursive: true, mode: 0o700 });
    const staged = `${destination}${STAGED_SUFFIX}`;
    NodeFS.rmSync(staged, { recursive: true, force: true });
    // Listed first, so a copy that fails partway is cleaned up with the rest.
    this.#writes.push({ staged, path: destination, tree: true });
    if (personal) copyPersonalFile(source, staged);
    else NodeFS.cpSync(source, staged, { recursive: true, errorOnExist: true, force: false });
    return staged;
  }

  remove(path) {
    assertContained(this.#root, [path]);
    this.#removals.push(path);
  }

  commit() {
    const journalPath = NodePath.join(this.#root, JOURNAL);
    const journal = { writes: this.#writes, removals: this.#removals };
    writeFileAtomic(journalPath, jsonBytes(journal));
    try {
      applyJournal(journalPath, journal);
    } catch (error) {
      throw new DevIdentityFatalError(`Could not finish the identity copy in ${this.#root}.`, {
        cause: error,
      });
    }
  }

  abort() {
    for (const { staged } of this.#writes) NodeFS.rmSync(staged, { recursive: true, force: true });
  }
}

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const mapStrings = (value, map) => {
  if (typeof value === "string") return map(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, map));
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapStrings(item, map)]),
    );
  }
  return value;
};

const collectStrings = (value, into = []) => {
  if (typeof value === "string") into.push(value);
  else if (Array.isArray(value)) for (const item of value) collectStrings(item, into);
  else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) collectStrings(item, into);
  }
  return into;
};

/** Paths that pointed into the source app's state now point into the target's. */
export function rebasePaths(value, sourceDirs, targetDir) {
  return mapStrings(value, (text) => {
    for (const source of sourceDirs) {
      if (text === source) return targetDir;
      if (text.startsWith(`${source}/`)) return `${targetDir}${text.slice(source.length)}`;
    }
    return text;
  });
}

/** A connector folder outside this app's state is never this app's to delete. */
export function disownOutsideFolders(value, stateDir) {
  if (Array.isArray(value)) return value.map((item) => disownOutsideFolders(item, stateDir));
  if (value === null || typeof value !== "object") return value;
  const next = Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, disownOutsideFolders(item, stateDir)]),
  );
  if (
    next.owned === true &&
    typeof next.directory === "string" &&
    !next.directory.startsWith(`${stateDir}/`)
  ) {
    next.owned = false;
  }
  return next;
}

/** Only file-backed copies can be updated without an explicit Keychain transfer. */
export function vaultProtection(stateDir) {
  const secrets = NodePath.join(stateDir, "secrets");
  const sentinel = readBytes(NodePath.join(secrets, `${VAULT_SENTINEL}.bin`));
  if (sentinel === undefined) return "none";
  if (sentinel[0] === 2 && sentinel.length === 46) return "helper";
  if (sentinel[0] === 1) return "keychain";
  return sentinel[0] === 0 && exists(NodePath.join(secrets, `${VAULT_KEY_FILE}.bin`))
    ? "file"
    : "unreadable";
}

/** Same name `ProviderCredentialStore` gives a provider instance's sign-in slot. */
const providerAuthName = (driver, instanceId) =>
  `provider-auth-${NodeCrypto.createHash("sha256")
    .update(`${String(driver.length)}:${driver}${instanceId}`)
    .digest("hex")}.bin`;

/** Cursor keeps a fixed API key in its slot; Codex's managed sign-in is refreshed in place. */
function portableProviderAuthNames(settings) {
  const instances = settings?.providerInstances;
  const names = new Set([providerAuthName("cursor", "cursor")]);
  if (instances !== null && typeof instances === "object") {
    for (const [id, instance] of Object.entries(instances)) {
      if (instance?.driver === "cursor") names.add(providerAuthName("cursor", id));
    }
  }
  return names;
}

function identitySecretNames(secretsDir, settings) {
  const providerAuth = portableProviderAuthNames(settings);
  let names;
  try {
    names = NodeFS.readdirSync(secretsDir);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  return names.filter((name) => IDENTITY_SECRET.test(name) || providerAuth.has(name));
}

const base64url = (value) => Buffer.from(value, "utf8").toString("base64url");

/**
 * The slot each stored secret in settings lives in, named as `settingsSecrets.ts` names them. A
 * stored secret shows in settings as the redaction marker, alone or per server host.
 */
export function derivedSecretNames(settings) {
  const names = [];
  const fields = (group, slot) => {
    if (group === null || typeof group !== "object" || Array.isArray(group)) return;
    for (const [field, value] of Object.entries(group)) {
      if (value === SECRET_REDACTED) names.push(`${slot(field, null)}.bin`);
      else if (value !== null && typeof value === "object" && !Array.isArray(value)) {
        for (const [host, entry] of Object.entries(value)) {
          if (entry === SECRET_REDACTED) {
            names.push(`${slot(field, host.trim().toLowerCase())}.bin`);
          }
        }
      }
    }
  };
  const withHost = (base, host) => (host === null ? base : `${base}-${base64url(host)}`);
  for (const [id, instance] of Object.entries(settings?.providerInstances ?? {})) {
    const driver = typeof instance?.driver === "string" ? instance.driver : "";
    fields(instance?.config, (field, host) =>
      withHost(`provider-config-${base64url(id)}-${base64url(driver)}-${base64url(field)}`, host),
    );
    for (const variable of Array.isArray(instance?.environment) ? instance.environment : []) {
      if (typeof variable?.name !== "string") continue;
      if (variable.valueRedacted === true || variable.value === SECRET_REDACTED) {
        names.push(`provider-env-${base64url(id)}-${base64url(variable.name)}.bin`);
      }
    }
  }
  for (const [kind, group] of Object.entries(settings?.sourceControlHosts ?? {})) {
    fields(group, (field, host) =>
      withHost(`source-control-${base64url(kind)}-${base64url(field)}`, host),
    );
  }
  for (const [id, generator] of Object.entries(settings?.textGenerators ?? {})) {
    fields(generator, (field, host) =>
      withHost(`text-generator-${base64url(id)}-${base64url(field)}`, host),
    );
  }
  return names;
}

const vaultEncrypt = (key, name, value) => {
  const nonce = NodeCrypto.randomBytes(12);
  const cipher = NodeCrypto.createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(name));
  const ciphertext = Buffer.concat([cipher.update(value), cipher.final()]);
  return Buffer.concat([Buffer.from([1]), nonce, cipher.getAuthTag(), ciphertext]);
};

const vaultDecrypt = (key, name, blob) => {
  if (blob[0] !== 1 || blob.length < 29) throw new Error(`${name} is not a vault record.`);
  const decipher = NodeCrypto.createDecipheriv("aes-256-gcm", key, blob.subarray(1, 13));
  decipher.setAAD(Buffer.from(name));
  decipher.setAuthTag(blob.subarray(13, 29));
  return Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()]);
};

const makeSentinel = (key) =>
  Buffer.concat([Buffer.from([0]), vaultEncrypt(key, VAULT_SENTINEL, Buffer.alloc(0))]);

/** A fresh file-protected vault: the key file plus the sentinel the vault checks it against. */
export function makePortableVault() {
  const key = NodeCrypto.randomBytes(32);
  return { key, sentinel: makeSentinel(key) };
}

/**
 * Gives a home a file key before its first launch would make a Keychain one. A Keychain vault is
 * left as it is (the seed moves it); a file key whose sentinel is missing is kept and the
 * sentinel rebuilt from it; a vault holding any record no usable key opens is left untouched.
 */
export function ensurePortableVault(stateDir) {
  const protection = vaultProtection(stateDir);
  if (protection === "file" || protection === "keychain" || protection === "helper") return false;
  let target;
  try {
    target = readTargetVault(stateDir);
  } catch (error) {
    if (error instanceof TargetVaultError) return false;
    throw error;
  }
  const secrets = NodePath.join(stateDir, "secrets");
  const key = target.key ?? makePortableVault().key;
  const changes = new StagedChanges(stateDir);
  if (target.key === undefined) changes.write(NodePath.join(secrets, `${VAULT_KEY_FILE}.bin`), key);
  changes.write(NodePath.join(secrets, `${VAULT_SENTINEL}.bin`), makeSentinel(key));
  changes.commit();
  return true;
}

/** Re-encrypts one identity record from the source vault key to the target vault key. */
export function reencryptSecret(name, bytes, sourceKey, targetKey) {
  const record = name.replace(/\.bin$/u, "");
  if (record === VAULT_SENTINEL || record === VAULT_KEY_FILE) return undefined;
  if (VAULT_RECORD.test(record)) {
    // A connector record from before the vault is plain JSON and moves as it is.
    if (bytes[0] !== 1 && record.startsWith("connector-")) return bytes;
    return vaultEncrypt(targetKey, record, vaultDecrypt(sourceKey, record, bytes));
  }
  if (bytes[0] === SEALED) {
    const value = vaultDecrypt(sourceKey, record, bytes.subarray(1));
    return Buffer.concat([Buffer.from([SEALED]), vaultEncrypt(targetKey, record, value)]);
  }
  return bytes;
}

/**
 * A connector record's envelope (AccountsConnectorCredentials): vault-sealed, or plain JSON from
 * before the vault. Undefined when it cannot be read; such a record is never copied.
 */
export function readConnectorEnvelope(name, bytes, key) {
  const record = name.replace(/\.bin$/u, "");
  try {
    const plain =
      bytes[0] === 123
        ? bytes
        : bytes[0] === 1 && key
          ? vaultDecrypt(key, record, bytes)
          : undefined;
    if (plain === undefined) return undefined;
    const envelope = JSON.parse(plain.toString("utf8"));
    return typeof envelope?.kind === "string" && typeof envelope.material === "string"
      ? envelope
      : undefined;
  } catch {
    return undefined;
  }
}

/** The OAuth material inside a sign-in envelope, or undefined when it is not one. */
const oauthMaterialOf = (envelope) => {
  if (envelope?.kind !== OAUTH_GRANT_KIND) return undefined;
  try {
    const material = JSON.parse(Buffer.from(envelope.material, "base64").toString("utf8"));
    return material?.format === 1 ? material : undefined;
  } catch {
    return undefined;
  }
};

/**
 * A sign-in envelope with its grant and client registrations removed: refresh tokens rotate, so
 * only one app may hold them. The owner's own OAuth client stays, as it does not rotate.
 */
export function withoutOAuthGrant(envelope) {
  const material = oauthMaterialOf(envelope);
  if (material === undefined) return undefined;
  const kept = {
    format: 1,
    ...(material.ownClient === undefined ? {} : { ownClient: material.ownClient }),
    registrations: [],
  };
  return { ...envelope, material: Buffer.from(JSON.stringify(kept)).toString("base64") };
}

/** The grant id of a sign-in envelope, when it holds a grant. */
const grantIdOf = (envelope) => {
  const grantId = oauthMaterialOf(envelope)?.session?.grantId;
  return typeof grantId === "string" ? grantId : undefined;
};

const sealConnectorEnvelope = (name, envelope, key) => {
  const bytes = Buffer.from(JSON.stringify(envelope));
  return key === undefined ? bytes : vaultEncrypt(key, name.replace(/\.bin$/u, ""), bytes);
};

const oauthConnectorsOf = (extensions) =>
  Array.isArray(extensions?.connectors)
    ? extensions.connectors.filter(
        (connector) =>
          connector?.auth?.type === "oauth" && typeof connector.connectorId === "string",
      )
    : [];

/** The app whose sign-in a record holds, as the server records it at sign-in. */
const grantOwnerOf = (envelope) => {
  const material = oauthMaterialOf(envelope);
  return material?.session !== undefined &&
    typeof material.ownerEnvironmentId === "string" &&
    material.ownerEnvironmentId !== ""
    ? material.ownerEnvironmentId
    : undefined;
};

/**
 * The target's own connector sign-ins, which a copy keeps: a grant the target's server recorded
 * as its own, under a key that opens it. A copied grant names the app it came from.
 */
function ownOAuthGrants({ targetStateDir, targetKey, capture, targetRecords }) {
  const owned = new Map();
  const environmentId = readEnvironmentId(targetStateDir);
  if (targetKey === undefined || environmentId === undefined) return owned;
  const sourceById = new Map(
    oauthConnectorsOf(capture.extensions).map((connector) => [connector.connectorId, connector]),
  );
  const targetExtensions = readJsonObject(NodePath.join(targetStateDir, "scient-extensions.json"));
  for (const connector of oauthConnectorsOf(targetExtensions)) {
    const ref = connector.auth.credentialRef;
    const source = sourceById.get(connector.connectorId);
    if (typeof ref !== "string" || source === undefined || source.url !== connector.url) continue;
    const name = `${ref}.bin`;
    if (!CONNECTOR_RECORD.test(name)) continue;
    const bytes =
      targetRecords?.get(name) ?? readBytes(NodePath.join(targetStateDir, "secrets", name));
    if (bytes === undefined) continue;
    if (grantOwnerOf(readConnectorEnvelope(name, bytes, targetKey)) !== environmentId) continue;
    owned.set(connector.connectorId, { name, connector });
  }
  return owned;
}

/** The home's signed-in OAuth connectors, which a dev app borrows instead of copying. */
function borrowableOAuthConnectors({ capture, sourceKey, owned }) {
  const borrowed = new Map();
  for (const connector of oauthConnectorsOf(capture.extensions)) {
    if (connector.status !== "connected" || owned.has(connector.connectorId)) continue;
    const ref = connector.auth.credentialRef;
    const name = typeof ref === "string" ? `${ref}.bin` : undefined;
    const bytes = name === undefined ? undefined : capture.secrets.get(name);
    if (
      bytes === undefined ||
      grantIdOf(readConnectorEnvelope(name, bytes, sourceKey)) === undefined
    ) {
      continue;
    }
    if (typeof connector.url === "string")
      borrowed.set(connector.connectorId, { url: connector.url });
  }
  return borrowed;
}

/**
 * Connector states for the target: a sign-in it made stays as it is; every other OAuth connector
 * waits for its own sign-in, keeping a reference only to a record the copy wrote.
 */
function connectorStatesFor({ extensions, owned, written, borrowed = new Set() }) {
  if (!Array.isArray(extensions?.connectors)) return extensions;
  return {
    ...extensions,
    connectors: extensions.connectors.map((connector) => {
      if (connector?.auth?.type !== "oauth") return connector;
      const own = owned.get(connector.connectorId);
      if (own !== undefined) {
        return {
          ...connector,
          auth: own.connector.auth,
          status: own.connector.status,
          authRevision: own.connector.authRevision ?? connector.authRevision,
          ...(own.connector.lastError === undefined
            ? { lastError: undefined }
            : { lastError: own.connector.lastError }),
        };
      }
      const { credentialRef, ...auth } = connector.auth;
      const keepsRef = typeof credentialRef === "string" && written.has(`${credentialRef}.bin`);
      return {
        ...connector,
        auth: keepsRef ? { ...auth, credentialRef } : auth,
        status:
          connector.status === "connected" && !borrowed.has(connector.connectorId)
            ? "needs-auth"
            : connector.status,
        lastError: undefined,
      };
    }),
  };
}

/**
 * Retires connector grants a dev app holds but did not sign in itself, which only a copy from
 * the home or the installed app could have left: removed here only, never revoked, since the app
 * it came from may still hold it. A profile that never took a copy, or a record no key here
 * opens, is left as it is.
 */
export function retireCopiedOAuthGrants(stateDir, { isRunning = () => false } = {}) {
  if (!exists(NodePath.join(stateDir, DEV_IDENTITY_MARKER))) return false;
  const secrets = NodePath.join(stateDir, "secrets");
  const extensionsPath = NodePath.join(stateDir, "scient-extensions.json");
  const extensions = readJsonObject(extensionsPath);
  const key = readBytes(NodePath.join(secrets, `${VAULT_KEY_FILE}.bin`));
  const usableKey = key?.length === 32 ? key : undefined;
  const environmentId = readEnvironmentId(stateDir);
  const retired = [];
  for (const connector of oauthConnectorsOf(extensions)) {
    const ref = connector.auth.credentialRef;
    const name = typeof ref === "string" ? `${ref}.bin` : undefined;
    if (name === undefined || !CONNECTOR_RECORD.test(name)) continue;
    const bytes = readBytes(NodePath.join(secrets, name));
    const envelope =
      bytes === undefined ? undefined : readConnectorEnvelope(name, bytes, usableKey);
    const material = oauthMaterialOf(envelope);
    // Its own only when both ids exist and match; two missing ids prove nothing.
    if (
      material?.session === undefined ||
      (environmentId !== undefined && grantOwnerOf(envelope) === environmentId)
    ) {
      continue;
    }
    const stripped = withoutOAuthGrant(envelope);
    if (stripped !== undefined)
      retired.push({ name, bytes, stripped, connectorId: connector.connectorId });
  }
  if (retired.length === 0 || isRunning()) return false;
  const changes = new StagedChanges(stateDir);
  try {
    for (const { name, bytes, stripped } of retired) {
      changes.write(
        NodePath.join(secrets, name),
        sealConnectorEnvelope(name, stripped, bytes[0] === 1 ? usableKey : undefined),
      );
    }
    const retiredIds = new Set(retired.map((entry) => entry.connectorId));
    changes.write(
      extensionsPath,
      jsonBytes({
        ...extensions,
        connectors: extensions.connectors.map((connector) =>
          retiredIds.has(connector?.connectorId) && connector.status === "connected"
            ? { ...connector, status: "needs-auth", lastError: undefined }
            : connector,
        ),
      }),
    );
  } catch (error) {
    changes.abort();
    throw error;
  }
  changes.commit();
  return true;
}

/**
 * A dev app started with its own accounts only: it stops borrowing the home's sign-ins, and the
 * connectors it borrowed wait for a sign-in of its own.
 */
export function stopBorrowing(stateDir) {
  const bindingPath = NodePath.join(stateDir, CONNECTOR_BROKER);
  const binding = readJsonObject(bindingPath);
  if (binding === undefined) return false;
  const borrowed = new Set(Object.keys(binding.connectors ?? {}));
  const secrets = NodePath.join(stateDir, "secrets");
  const key = readBytes(NodePath.join(secrets, `${VAULT_KEY_FILE}.bin`));
  const extensionsPath = NodePath.join(stateDir, "scient-extensions.json");
  const extensions = readJsonObject(extensionsPath);
  const hasOwnGrant = (connector) => {
    const ref = connector.auth.credentialRef;
    const name = typeof ref === "string" ? `${ref}.bin` : undefined;
    const bytes = name === undefined ? undefined : readBytes(NodePath.join(secrets, name));
    return (
      bytes !== undefined &&
      oauthMaterialOf(readConnectorEnvelope(name, bytes, key?.length === 32 ? key : undefined))
        ?.session !== undefined
    );
  };
  const changes = new StagedChanges(stateDir);
  if (Array.isArray(extensions?.connectors)) {
    changes.write(
      extensionsPath,
      jsonBytes({
        ...extensions,
        connectors: extensions.connectors.map((connector) =>
          connector?.auth?.type === "oauth" &&
          borrowed.has(connector.connectorId) &&
          connector.status === "connected" &&
          !hasOwnGrant(connector)
            ? { ...connector, status: "needs-auth", lastError: undefined }
            : connector,
        ),
      }),
    );
  }
  changes.remove(bindingPath);
  changes.commit();
  return true;
}

/** The owner's accounts, without the senders, keys, choices and sharing of the source install. */
export function scrubAccountsState(state) {
  const next = { ...state };
  for (const key of LOCAL_ACCOUNTS_KEYS) delete next[key];
  if (Array.isArray(next.accounts)) {
    next.accounts = next.accounts.map((account) => {
      if (account === null || typeof account !== "object") return account;
      const { pendingCopies: _pending, ...rest } = account;
      return rest;
    });
  }
  if (Array.isArray(next.profiles)) {
    next.profiles = next.profiles.map((profile) => {
      if (profile === null || typeof profile !== "object") return profile;
      const copy = { ...profile };
      for (const key of LOCAL_PROFILE_KEYS) delete copy[key];
      return copy;
    });
  }
  return next;
}

const accountIdOf = (account) => account?.summary?.accountId;
const profileIdOf = (profile) => profile?.profileId;

/** `emptyState` in AccountPersistence.ts: the Accounts document of an app with no accounts. */
const EMPTY_ACCOUNTS = {
  format: 1,
  agentAccess: true,
  accounts: [],
  profiles: [],
  onePasswordStatus: { state: "not-connected" },
};

/**
 * The owner's accounts copied over a target, keeping what is the target's own: its senders,
 * sender keys and thread choices, each profile's sharing records, its own accounts (`ownAccounts`)
 * whole, and any browser profile only it has, so those controls aren't reset to the defaults.
 */
export function keepLocalAccounts(next, local, copied) {
  if (local === null || typeof local !== "object") return next;
  const merged = { ...next };
  // An import must never turn agent access back on in a disabled destination.
  if (local.agentAccess === false) merged.agentAccess = false;
  for (const key of LOCAL_ACCOUNTS_KEYS) {
    if (Object.hasOwn(local, key)) merged[key] = local[key];
  }
  const keep = (items, localItems, idOf, keys) => {
    if (!Array.isArray(localItems)) return items;
    const list = Array.isArray(items) ? items : [];
    const own = new Map(
      localItems
        .filter((item) => item !== null && typeof item === "object" && idOf(item) !== undefined)
        .map((item) => [idOf(item), item]),
    );
    return list.map((item) => {
      const mine = idOf(item) === undefined ? undefined : own.get(idOf(item));
      if (mine === undefined) return item;
      const copy = { ...item };
      for (const key of keys) if (Object.hasOwn(mine, key)) copy[key] = mine[key];
      return copy;
    });
  };
  const pending = ownAccounts(local, next, copied);
  if (pending.length > 0) {
    const list = Array.isArray(merged.accounts) ? merged.accounts : [];
    const mine = new Map(pending.map((account) => [accountIdOf(account), account]));
    const listed = new Set(list.map(accountIdOf));
    merged.accounts = [
      ...list.map((account) => mine.get(accountIdOf(account)) ?? account),
      ...pending.filter((account) => !listed.has(accountIdOf(account))),
    ];
  }
  merged.profiles = keep(merged.profiles, local.profiles, profileIdOf, LOCAL_PROFILE_KEYS);
  if (Array.isArray(local.profiles)) {
    const present = new Set((merged.profiles ?? []).map(profileIdOf));
    merged.profiles = [
      ...(merged.profiles ?? []),
      ...local.profiles.filter(
        (profile) => profileIdOf(profile) !== undefined && !present.has(profileIdOf(profile)),
      ),
    ];
  }
  return merged;
}

const hasPendingCopies = (account) =>
  account?.pendingCopies !== null &&
  typeof account?.pendingCopies === "object" &&
  Object.values(account.pendingCopies).some((stores) => Array.isArray(stores) && stores.length > 0);

/**
 * A target's own accounts, kept records and all: those with copies still waiting for its password
 * stores, and those the home doesn't have that no copy brought (`copied.ids`). A row a copy brought
 * and the home has since removed goes. An older marker has only the copy's time (`copied.at`).
 */
const ownAccounts = (local, home, copied = {}) => {
  if (!Array.isArray(local?.accounts)) return [];
  const homeIds = new Set(Array.isArray(home?.accounts) ? home.accounts.map(accountIdOf) : []);
  const addedHere = (account) => {
    if (homeIds.has(accountIdOf(account))) return false;
    if (copied.ids !== undefined) return !copied.ids.has(accountIdOf(account));
    const created = account?.summary?.createdAt;
    return copied.at === undefined || (typeof created === "string" && created > copied.at);
  };
  return local.accounts.filter(
    (account) =>
      accountIdOf(account) !== undefined && (hasPendingCopies(account) || addedHere(account)),
  );
};

/** The value records a target's own accounts point at, kept as the target has them. */
const pendingRecords = (local, home, copied) =>
  new Set(
    collectStrings(ownAccounts(local, home, copied))
      .filter((text) => RECORD_REFERENCE.test(text))
      .map((reference) => `${reference}.bin`),
  );

/** A target whose own accounts would be lost by the copy; it keeps the identity it has. */
class TargetVaultError extends Error {}

/** Every record sealed under a vault key, other than the key and its sentinel. */
function vaultSealedNames(secretsDir) {
  let names;
  try {
    names = NodeFS.readdirSync(secretsDir);
  } catch (error) {
    if (error?.code === "ENOENT") return [];
    throw error;
  }
  return names.filter((name) => {
    const record = name.replace(/\.bin$/u, "");
    if (record === name || record === VAULT_SENTINEL || record === VAULT_KEY_FILE) return false;
    const path = NodePath.join(secretsDir, name);
    if (!NodeFS.lstatSync(path).isFile()) return false;
    const first = readBytes(path)?.[0];
    // A connector record from before the vault is plain JSON and needs no key.
    if (record === "personal-details-v1" || record.startsWith("personal-details-v2-")) return true;
    if (VAULT_RECORD.test(record)) return !(record.startsWith("connector-") && first !== 1);
    return first === SEALED && SEALED_RECORD.test(record);
  });
}

/** Records a copy replaces from the home; the Accounts document keeps the target's own part. */
const replacedByCopy = (name) => name !== `${ACCOUNTS_STATE}.bin` && IDENTITY_SECRET.test(name);

/**
 * The target's own vault: its key and Accounts document when a file key opens them. A file key
 * whose sentinel is missing is kept too: the app rebuilds the sentinel from it. A Keychain,
 * unreadable or keyless vault is replaced only when no sealed record but those `replaced`
 * names would be lost with it.
 */
function readTargetVault(stateDir, { replaced = () => false } = {}) {
  const secrets = NodePath.join(stateDir, "secrets");
  const ownData = vaultSealedNames(secrets).some((name) => !replaced(name));
  const protection = vaultProtection(stateDir);
  if (protection === "helper") throw new TargetVaultError("its vault needs a protected sync");
  const key = readBytes(NodePath.join(secrets, `${VAULT_KEY_FILE}.bin`));
  if (protection === "file" || (protection === "none" && key !== undefined)) {
    try {
      if (key?.length !== 32) throw new Error("no usable key");
      const sentinel = readBytes(NodePath.join(secrets, `${VAULT_SENTINEL}.bin`));
      if (sentinel !== undefined) vaultDecrypt(key, VAULT_SENTINEL, sentinel.subarray(1));
      const blob = readBytes(NodePath.join(secrets, `${ACCOUNTS_STATE}.bin`));
      const accounts =
        blob === undefined
          ? undefined
          : JSON.parse(vaultDecrypt(key, ACCOUNTS_STATE, blob).toString("utf8"));
      return { key, accounts, sentinel: sentinel !== undefined };
    } catch (error) {
      if (!ownData) return {};
      throw new TargetVaultError("its accounts key does not open its own accounts", {
        cause: error,
      });
    }
  }
  if (ownData) {
    throw new TargetVaultError(
      protection === "keychain"
        ? "its accounts key is in the Keychain, and replacing it would lose this app's own accounts data"
        : "its accounts data has no key here to open it, and replacing it would lose that data",
    );
  }
  return {};
}

/**
 * Reads one app's identity as a single consistent snapshot. Accounts and connectors write a value
 * before publishing its reference, so the snapshot is retaken until the anchors stayed the same
 * across the read and every reference resolves. A snapshot that never settles is refused.
 */
export function captureIdentity(
  stateDir,
  { vaultKey, transfer, attempts = CAPTURE_ATTEMPTS, afterRead = () => {} } = {},
) {
  const secretsDir = NodePath.join(stateDir, "secrets");
  const anchors = () =>
    [
      readBytes(NodePath.join(secretsDir, `${ACCOUNTS_STATE}.bin`)),
      readBytes(NodePath.join(secretsDir, `${VAULT_SENTINEL}.bin`)),
      readBytes(NodePath.join(stateDir, "settings.json")),
      readBytes(NodePath.join(stateDir, "scient-extensions.json")),
    ].map((bytes) => (bytes === undefined ? "" : bytes.toString("base64")));
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) sleep(100 * attempt);
    const before = anchors();
    const settingsText = readText(NodePath.join(stateDir, "settings.json"));
    const extensionsText = readText(NodePath.join(stateDir, "scient-extensions.json"));
    const settings = settingsText === undefined ? undefined : parseJsonObject(settingsText);
    const extensions = extensionsText === undefined ? undefined : parseJsonObject(extensionsText);
    if (
      (settingsText !== undefined && settings === undefined) ||
      (extensionsText !== undefined && extensions === undefined)
    ) {
      continue;
    }
    const secrets = new Map();
    for (const name of identitySecretNames(secretsDir, settings)) {
      const bytes = readBytes(NodePath.join(secretsDir, name));
      if (bytes !== undefined) secrets.set(name, bytes);
    }
    afterRead(attempt);
    if (before.join() !== anchors().join()) continue;
    if (transfer) {
      // Rewrap an immutable snapshot before the usual reference checks. No
      // automatic second prompt if this snapshot turns out to be incomplete.
      if (attempts !== 1) throw new Error("A native transfer must be single use.");
      const records = Object.create(null);
      const prefixes = new Map();
      for (const [file, bytes] of secrets) {
        const name = file.replace(/\.bin$/u, "");
        const sentinel = name === VAULT_SENTINEL;
        // identitySecretNames already excludes conversation-only secret requests.
        // Keep the native transfer allowlist just as narrow if new sealed families appear.
        const sealed = bytes[0] === SEALED && name.startsWith("custom-model-");
        if (!sentinel && !sealed && !(VAULT_RECORD.test(name) && bytes[0] === 1)) continue;
        const prefix = sentinel && bytes[0] === 2 ? 17 : sentinel || sealed ? 1 : 0;
        records[name] = bytes.subarray(prefix).toString("base64");
        prefixes.set(name, sentinel ? Buffer.from([0]) : bytes.subarray(0, prefix));
      }
      const moved = transfer(
        records,
        vaultKey,
        NodeCrypto.createHash("sha256").update(stateDir).digest("hex"),
        secrets.get("accounts-vault.bin")?.[0] === 2
          ? secrets.get("accounts-vault.bin").subarray(1, 17)
          : undefined,
      );
      for (const [name, prefix] of prefixes) {
        if (typeof moved[name] !== "string") throw new Error("Incomplete Accounts transfer.");
        secrets.set(name + ".bin", Buffer.concat([prefix, Buffer.from(moved[name], "base64")]));
      }
    }
    const key = vaultKey ?? secrets.get(`${VAULT_KEY_FILE}.bin`);
    const sentinel = secrets.get(`${VAULT_SENTINEL}.bin`);
    let accounts;
    try {
      if (key !== undefined && sentinel !== undefined) {
        vaultDecrypt(key, VAULT_SENTINEL, sentinel.subarray(1));
      }
      const stateBlob = secrets.get(`${ACCOUNTS_STATE}.bin`);
      if (stateBlob !== undefined && key !== undefined) {
        accounts = JSON.parse(vaultDecrypt(key, ACCOUNTS_STATE, stateBlob).toString("utf8"));
      }
    } catch {
      continue;
    }
    const missing = [
      ...collectStrings([settings, extensions, accounts])
        .filter((text) => RECORD_REFERENCE.test(text))
        .map((reference) => `${reference}.bin`),
      ...derivedSecretNames(settings),
    ].filter((name) => !secrets.has(name));
    if (missing.length > 0) continue;
    return { stateDir, secrets, settings, extensions, accounts };
  }
  return undefined;
}

/**
 * Stages a captured identity's secrets for a target under the target's own vault key, or a new
 * file key when it has none; a record that cannot be re-encrypted stops the copy. The target's
 * other records sealed under its key stay, and so does its own part of the Accounts document.
 */
function stageSecrets({
  changes,
  capture,
  sourceKey,
  targetStateDir,
  target,
  ownGrants = new Map(),
}) {
  const targetSecrets = NodePath.join(targetStateDir, "secrets");
  NodeFS.mkdirSync(targetSecrets, { recursive: true, mode: 0o700 });
  const key = target.key ?? makePortableVault().key;
  const removed = new Set(
    identitySecretNames(
      targetSecrets,
      readJsonObject(NodePath.join(targetStateDir, "settings.json")),
    ),
  );
  for (const name of [`${VAULT_KEY_FILE}.bin`, `${VAULT_SENTINEL}.bin`]) removed.delete(name);
  const kept = pendingRecords(target.accounts, capture.accounts, target.copied);
  for (const { name } of ownGrants.values()) kept.add(name);
  for (const name of kept) removed.delete(name);
  const sealAccounts = (accounts) =>
    vaultEncrypt(
      key,
      ACCOUNTS_STATE,
      Buffer.from(JSON.stringify(keepLocalAccounts(accounts, target.accounts, target.copied))),
    );
  const written = [];
  for (const [name, bytes] of capture.secrets) {
    if (kept.has(name)) continue;
    let output;
    try {
      if (CONNECTOR_RECORD.test(name)) {
        // Only records positively read as connector credentials travel, and a sign-in only
        // without its grant.
        const envelope = readConnectorEnvelope(name, bytes, sourceKey ?? key);
        if (envelope === undefined) continue;
        output =
          envelope.kind === OAUTH_GRANT_KIND
            ? (() => {
                const stripped = withoutOAuthGrant(envelope);
                return stripped === undefined
                  ? undefined
                  : sealConnectorEnvelope(name, stripped, key);
              })()
            : sealConnectorEnvelope(name, envelope, key);
      } else {
        output =
          name === `${ACCOUNTS_STATE}.bin` && capture.accounts !== undefined
            ? sealAccounts(scrubAccountsState(capture.accounts))
            : reencryptSecret(name, bytes, sourceKey ?? key, key);
      }
    } catch (error) {
      throw new Error(`${name.replace(/\.bin$/u, "")} could not be decrypted.`, { cause: error });
    }
    if (output === undefined) continue;
    removed.delete(name);
    changes.write(NodePath.join(targetSecrets, name), output);
    written.push(name);
  }
  // A home without an Accounts document yet still leaves the target its own part of one.
  if (!capture.secrets.has(`${ACCOUNTS_STATE}.bin`) && target.accounts !== undefined) {
    removed.delete(`${ACCOUNTS_STATE}.bin`);
    changes.write(
      NodePath.join(targetSecrets, `${ACCOUNTS_STATE}.bin`),
      sealAccounts(EMPTY_ACCOUNTS),
    );
  }
  if (target.key === undefined) {
    changes.write(NodePath.join(targetSecrets, `${VAULT_KEY_FILE}.bin`), key);
  }
  if (!target.sentinel) {
    changes.write(NodePath.join(targetSecrets, `${VAULT_SENTINEL}.bin`), makeSentinel(key));
  }
  for (const name of removed) changes.remove(NodePath.join(targetSecrets, name));
  return written;
}

const preferenceDigest = (value) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Record the last source fingerprint, never the value. Keep local edits and deletions.
// Only remove a dropped setting when a copy brought it and nobody changed it here.
function preferenceMerge(history, replace) {
  const previous = { ...history };
  const baseline = Object.create(null);
  const merge = (prefix, source, target, skip = new Set()) => {
    const result = { ...target };
    for (const [key, value] of Object.entries(source)) {
      if (skip.has(key) || key === "__proto__") continue;
      const name = prefix + key;
      baseline[name] = preferenceDigest(value);
      const unchanged = Object.hasOwn(target, key)
        ? previous[name] === preferenceDigest(target[key])
        : previous[name] === undefined;
      if (replace || unchanged) result[key] = value;
    }
    for (const [name, last] of Object.entries(previous)) {
      if (!name.startsWith(prefix)) continue;
      const key = name.slice(prefix.length);
      if (skip.has(key) || Object.hasOwn(source, key) || !Object.hasOwn(target, key)) continue;
      if (replace || last === preferenceDigest(target[key])) delete result[key];
    }
    return result;
  };
  /** A document that could not be read this time is not one whose settings were all deleted. */
  const keep = (prefix) => {
    for (const [name, last] of Object.entries(previous))
      if (name.startsWith(prefix)) baseline[name] = last;
  };
  return { previous, baseline, merge, keep };
}

/**
 * The installed app's plain settings, read at every candidate start so nobody has to refresh them.
 * Only for a home seeded from that installation; otherwise the home's own settings are used. A
 * settings file that is missing or unreadable is left out alone, and the dev app keeps what it has.
 */
function readInstalledProfile(home, installed) {
  const marker = readJsonObject(NodePath.join(home.stateDir, DEV_IDENTITY_MARKER));
  if (marker?.seededFrom !== installed.stateDir) return undefined;
  if (!NodeFS.existsSync(installed.stateDir)) {
    throw new Error("The installed app's settings folder is unavailable.");
  }
  const settings = readJsonObject(NodePath.join(installed.stateDir, "settings.json"));
  const extensions = readJsonObject(NodePath.join(installed.stateDir, "scient-extensions.json"));
  return {
    stateDir: installed.stateDir,
    settings,
    extensions,
    seededAt: marker.seededAt,
    seededConnectors: marker.seededConnectors,
  };
}

/** Settings whose stored tokens stay in the app that saved them; an entry with one stays there too. */
const UNSHARED_SECRET_GROUPS = [
  "mcpServers",
  "deviceHosts",
  "easDeviceHosts",
  "simlockDeviceHosts",
  "cloudSpeechCredentials",
  "usageLimitSources",
];

const holdsStoredSecret = (value) =>
  value === SECRET_REDACTED ||
  (value !== null &&
    typeof value === "object" &&
    (value.valueRedacted === true || Object.values(value).some(holdsStoredSecret)));

/**
 * The installed settings with every entry whose key the home does not hold yet replaced by the
 * home's version, or left out: a model or provider without its key would only look broken.
 */
export function holdBackMissingKeys(settings, capture) {
  const accounts = new Set((capture.accounts?.accounts ?? []).map(accountIdOf));
  const usable = (entry, derived = []) =>
    [
      ...collectStrings(entry)
        .filter((text) => RECORD_REFERENCE.test(text))
        .map((reference) => `${reference}.bin`),
      ...(typeof entry?.credentialId === "string"
        ? [`custom-model-${entry.credentialId}.bin`]
        : []),
      ...derived,
    ].every((name) => capture.secrets.has(name)) &&
    (typeof entry?.accountId !== "string" || accounts.has(entry.accountId));
  const next = { ...settings };
  const waiting = [];
  const connections = settings.customModels?.connections;
  if (Array.isArray(connections)) {
    const known = capture.settings?.customModels?.connections;
    next.customModels = {
      ...settings.customModels,
      connections: connections.flatMap((connection) => {
        if (usable(connection)) return [connection];
        waiting.push(String(connection?.name ?? connection?.id));
        const earlier = Array.isArray(known)
          ? known.find((item) => item?.id === connection?.id)
          : undefined;
        return earlier !== undefined && usable(earlier) ? [earlier] : [];
      }),
    };
  }
  for (const group of ["providerInstances", "sourceControlHosts", "textGenerators"]) {
    const entries = settings[group];
    if (entries === null || typeof entries !== "object" || Array.isArray(entries)) continue;
    const ready = (id, entry) =>
      entry !== undefined && usable(entry, derivedSecretNames({ [group]: { [id]: entry } }));
    next[group] = Object.fromEntries(
      Object.entries(entries).flatMap(([id, entry]) => {
        if (ready(id, entry)) return [[id, entry]];
        waiting.push(String(entry?.displayName ?? id));
        const earlier = capture.settings?.[group]?.[id];
        return ready(id, earlier) ? [[id, earlier]] : [];
      }),
    );
  }
  for (const group of UNSHARED_SECRET_GROUPS) {
    const entries = settings[group];
    if (Array.isArray(entries)) next[group] = entries.filter((entry) => !holdsStoredSecret(entry));
    else if (entries !== null && typeof entries === "object") {
      next[group] = Object.fromEntries(
        Object.entries(entries).filter(([, entry]) => !holdsStoredSecret(entry)),
      );
    }
  }
  return { settings: next, waiting };
}

/** Records that change while the installed app is merely used, so they never mean a new key. */
const ROUTINE_SECRET = /^(?:accounts-(?:master-key|vault|state|activity)|connector-.+)\.bin$/u;

/**
 * What only a refresh can bring, told apart without opening a single installed record. `key`
 * identifies this exact news, so a second change with the same wording is still new.
 */
function refreshNews({ installedProfile, capture, waiting, home }) {
  const secrets = NodePath.join(installedProfile.stateDir, "secrets");
  const since = Date.parse(installedProfile.seededAt);
  const changed = identitySecretNames(secrets, installedProfile.settings).flatMap((name) => {
    if (ROUTINE_SECRET.test(name)) return [];
    const saved = NodeFS.statSync(NodePath.join(secrets, name), { throwIfNoEntry: false });
    if (saved === undefined || (capture.secrets.has(name) && saved.mtimeMs <= since)) return [];
    return [[name, saved.mtimeMs]];
  });
  // What the owner set up, in the form a refresh writes it; the rest changes as a connector runs.
  const setups = (extensions) =>
    new Map(
      (Array.isArray(extensions?.connectors) ? extensions.connectors : []).map((connector) => [
        connector?.connectorId,
        JSON.stringify([
          connector?.url,
          connector?.local,
          connector?.enabled !== false,
          connector?.auth?.type,
          connector?.auth?.type === "oauth" ? null : connector?.authRevision,
        ]),
      ]),
    );
  const homeDir = homeServerStateDir(home);
  const known = setups(capture.extensions);
  const current = setups(
    disownOutsideFolders(
      rebasePaths(installedProfile.extensions, [installedProfile.stateDir], homeDir),
      homeDir,
    ),
  );
  const connectors = [...current].filter(([id, setup]) => known.get(id) !== setup);
  // The home may have connectors of its own. Only a known import can be a deletion.
  const removed =
    Array.isArray(installedProfile.extensions?.connectors) &&
    Array.isArray(installedProfile.seededConnectors)
      ? installedProfile.seededConnectors.filter((id) => known.has(id) && !current.has(id))
      : [];
  const count = (items, one, many) =>
    items.length === 0 ? [] : [items.length === 1 ? `1 ${one}` : `${String(items.length)} ${many}`];
  const notice = [
    ...(waiting.length > 0 ? [`${waiting.join(", ")} waiting for a key`] : []),
    ...count(changed, "saved password or key changed", "saved passwords or keys changed"),
    ...count(connectors, "connector added or changed", "connectors added or changed"),
    ...count(removed, "connector removed", "connectors removed"),
  ].join("; ");
  if (notice === "") return undefined;
  const key = NodeCrypto.createHash("sha256")
    .update(JSON.stringify([waiting, changed, connectors, removed]))
    .digest("hex");
  return { notice, key };
}

/** Hash and copy the same files. Follow working links once per path, ignoring generated caches. */
function visitPersonalFile(path, visit, relative = "", ancestors = new Set()) {
  let stat;
  try {
    stat = NodeFS.statSync(path);
  } catch (error) {
    if (["ENOENT", "ELOOP", "ENOTDIR"].includes(error?.code) && isLink(path)) return;
    throw error;
  }
  if (stat.isFile()) {
    visit(path, relative, false);
    return;
  }
  if (!stat.isDirectory()) return;
  const id = `${stat.dev}:${stat.ino}`;
  if (ancestors.has(id)) return;
  ancestors.add(id);
  visit(path, relative, true);
  for (const name of NodeFS.readdirSync(path).sort()) {
    if (name === "__pycache__" || name === ".DS_Store") continue;
    visitPersonalFile(NodePath.join(path, name), visit, `${relative}/${name}`, ancestors);
  }
  ancestors.delete(id);
}

/** Materialize nested links too, including on Node versions where cpSync preserves them. */
function copyPersonalFile(source, destination) {
  visitPersonalFile(source, (path, relative, directory) => {
    const to = NodePath.join(destination, relative);
    if (directory) NodeFS.mkdirSync(to, { mode: 0o700 });
    else NodeFS.copyFileSync(path, to, NodeFS.constants.COPYFILE_EXCL);
  });
}

/** Content hashes of the personal files, one per file or per folder entry. */
function profileFiles(stateDir, onLink) {
  const files = {};
  for (const name of PROFILE_PATHS) {
    const path = NodePath.join(stateDir, name);
    if (!NodeFS.existsSync(path)) continue;
    const entries = NodeFS.statSync(path).isDirectory()
      ? NodeFS.readdirSync(path)
          .filter((entry) => !entry.startsWith(".") && !isCopyArtifact(entry))
          .map((entry) => NodePath.join(name, entry))
      : [name];
    for (const entry of entries) {
      const file = NodePath.join(stateDir, entry);
      if (!NodeFS.existsSync(file)) continue;
      const hash = NodeCrypto.createHash("sha256");
      visitPersonalFile(file, (current, relative, directory) => {
        if (onLink && isLink(current)) onLink(entry, current, relative);
        hash.update(jsonBytes([relative, directory]));
        if (!directory) hash.update(NodeFS.readFileSync(current));
      });
      files[entry] = hash.digest("hex");
    }
  }
  return files;
}

function stageProfileFiles({
  changes,
  sourceStateDir,
  targetStateDir,
  preferences,
  homeStateDir,
  legacy,
}) {
  const inSource = (name) => NodePath.join(sourceStateDir, name);
  const inTarget = (name) => NodePath.join(targetStateDir, name);
  // Older launchers could leave a whole folder linked. Make all edits inside a private staged
  // replacement, including removal of old staged entries. Never clean up through the link.
  const detached = new Map();
  for (const folder of ["themes", "skills"]) {
    const path = inTarget(folder);
    if (isLink(path)) {
      const staged = changes.copyTree(path, path, { personal: true });
      if (!NodeFS.existsSync(staged)) NodeFS.mkdirSync(staged, { mode: 0o700 });
      detached.set(folder, staged);
    }
    clearAbandonedCopies(detached.get(folder) ?? path);
  }
  const source = profileFiles(sourceStateDir);
  const materialize = new Set();
  const target = profileFiles(targetStateDir, (name, path, relative) => {
    if (
      within(path, sourceStateDir) ||
      within(path, homeStateDir) ||
      sameFile(path, NodePath.join(inSource(name), relative))
    ) {
      materialize.add(name);
    }
  });
  // Older candidates copied these files once from the home. Adopt only copies that still match it.
  if (legacy) {
    for (const [name, hash] of Object.entries(profileFiles(homeStateDir))) {
      if (target[name] === hash) preferences.previous["file:" + name] ??= preferenceDigest(hash);
    }
  }
  // On a case-insensitive disk `Sky.json` and `sky.json` are one file; use the source's spelling.
  for (const name of Object.keys(target)) {
    if (Object.hasOwn(source, name)) continue;
    const same = Object.keys(source).find(
      (other) =>
        other.toLowerCase() === name.toLowerCase() && sameFile(inTarget(other), inTarget(name)),
    );
    if (same === undefined) continue;
    preferences.previous["file:" + same] ??= preferences.previous["file:" + name];
    materialize.add(same);
    target[same] = target[name];
    delete target[name];
  }
  const next = preferences.merge("file:", source, target);
  for (const name of new Set([...Object.keys(target), ...Object.keys(next)])) {
    const unchanged = target[name] === next[name];
    if (unchanged && !materialize.has(name)) continue;
    const from = unchanged ? inTarget(name) : inSource(name);
    const folder = detached.get(NodePath.dirname(name));
    if (folder) {
      const path = NodePath.join(folder, NodePath.basename(name));
      NodeFS.rmSync(path, { recursive: true, force: true });
      if (Object.hasOwn(next, name)) copyPersonalFile(from, path);
    } else if (Object.hasOwn(next, name)) {
      changes.copyTree(from, inTarget(name), { personal: true });
    } else changes.remove(inTarget(name));
  }
}

/** Installed packages: thousands of files that only a package manager changes. */
const DEPENDENCY_DIRS = new Set([".venv", "venv", "node_modules"]);
/** Deep enough to list each installed package by name (`.venv/lib/python3.x/site-packages/*`). */
const DEPENDENCY_DEPTH = 4;

/**
 * Tells whether a connector folder changed without reading it: every file's size and time, and
 * inside installed packages only the package list, whose names carry the versions.
 */
function connectorSignature(root) {
  const hash = NodeCrypto.createHash("sha256");
  const visit = (path, relative, depth) => {
    const stat = NodeFS.lstatSync(path);
    const link = stat.isSymbolicLink() ? NodeFS.readlinkSync(path) : "";
    const file = stat.isFile() ? [stat.size, stat.mtimeMs, stat.mode] : [];
    hash.update(jsonBytes([relative, link, ...file]));
    if (!stat.isDirectory() || depth === 0) return;
    for (const name of NodeFS.readdirSync(path).sort()) {
      // Python writes these when a connector merely runs.
      if (name === "__pycache__") continue;
      const next = DEPENDENCY_DIRS.has(name) ? DEPENDENCY_DEPTH : depth - 1;
      visit(NodePath.join(path, name), `${relative}/${name}`, Math.min(next, depth - 1));
    }
  };
  visit(root, "", Number.POSITIVE_INFINITY);
  return hash.digest("hex");
}

/** Copies the connector folders that differ from the last copy; returns what the next one skips. */
function stageConnectorFolders({ changes, from, to, previous }) {
  clearAbandonedCopies(to);
  const names = (path) =>
    exists(path) ? NodeFS.readdirSync(path).filter((name) => !isCopyArtifact(name)) : [];
  const record = Object.create(null);
  for (const name of names(from)) {
    const source = connectorSignature(NodePath.join(from, name));
    const target = NodePath.join(to, name);
    const last = previous?.[name];
    if (last?.source === source && exists(target) && connectorSignature(target) === last.target) {
      record[name] = last;
      continue;
    }
    const staged = changes.copyTree(NodePath.join(from, name), target);
    record[name] = { source, target: connectorSignature(staged) };
  }
  for (const name of names(to)) {
    if (Object.hasOwn(record, name)) continue;
    const target = NodePath.join(to, name);
    // A case-only rename on macOS otherwise removes the folder we just published.
    const renamed = Object.keys(record).some(
      (other) =>
        other.toLowerCase() === name.toLowerCase() && sameFile(NodePath.join(to, other), target),
    );
    if (!renamed) changes.remove(target);
  }
  return record;
}

function stageSettings({
  changes,
  capture,
  targetStateDir,
  sourceDirs,
  targetDir,
  fullProfile,
  preferences,
}) {
  if (capture.settings === undefined) {
    preferences.keep("server:");
    return;
  }
  const source = rebasePaths(capture.settings, sourceDirs, targetDir);
  const targetPath = NodePath.join(targetStateDir, "settings.json");
  const local = readJsonObject(targetPath) ?? {};
  const next = preferences.merge("server:", source, local, LOCAL_SETTINGS_KEYS);
  const keys = fullProfile
    ? Object.keys(source).filter((key) => !LOCAL_SETTINGS_KEYS.has(key))
    : IDENTITY_SETTINGS_KEYS;
  for (const key of keys) {
    if (Object.hasOwn(source, key)) next[key] = source[key];
    else delete next[key];
  }
  // Only the candidate itself may re-enable access, including after replace-preferences.
  for (const key of ["enableAgentBrowserAccess", "enableAgentDeviceAccess"]) {
    if (local[key] === false) next[key] = false;
  }
  changes.write(targetPath, jsonBytes(next));
}

function stageConnectors({
  changes,
  capture,
  targetStateDir,
  sourceDirs,
  targetDir,
  ownGrants = new Map(),
  written = new Set(),
  borrowed = new Map(),
  homeStateDir,
  previousFolders,
}) {
  const from = NodePath.join(capture.stateDir, "connectors");
  const to = NodePath.join(targetStateDir, "connectors");
  let folders = {};
  if (exists(from))
    folders = stageConnectorFolders({ changes, from, to, previous: previousFolders });
  else changes.remove(to);
  // Undo history describes the connectors being replaced; it must not act on the copies.
  changes.remove(NodePath.join(targetStateDir, "connector-history"));
  const path = NodePath.join(targetStateDir, "scient-extensions.json");
  if (capture.extensions === undefined) {
    changes.remove(path);
    return folders;
  }
  const extensions = connectorStatesFor({
    extensions: capture.extensions,
    owned: ownGrants,
    written,
    borrowed: new Set(borrowed.keys()),
  });
  const bindingPath = NodePath.join(targetStateDir, CONNECTOR_BROKER);
  if (borrowed.size > 0 && homeStateDir !== undefined) {
    changes.write(
      bindingPath,
      jsonBytes({ version: 1, homeStateDir, connectors: Object.fromEntries(borrowed) }),
    );
  } else if (exists(bindingPath)) {
    changes.remove(bindingPath);
  }
  changes.write(
    path,
    jsonBytes(disownOutsideFolders(rebasePaths(extensions, sourceDirs, targetDir), targetDir)),
  );
  return folders;
}

/** Same two on-disk shapes as decodeClientSettingsJson. Desktop writes the flat form. */
function readClientSettings(stateDir) {
  const doc = readJsonObject(NodePath.join(stateDir, "client-settings.json"));
  if (!doc || !Object.hasOwn(doc, "settings")) return doc;
  const value = doc.settings;
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : undefined;
}

/** Merge browser profiles by id and make sure the resulting default still resolves. */
function stageClientSettings({ changes, sourceStateDir, targetStateDir, preferences }) {
  const source = readClientSettings(sourceStateDir);
  if (source === undefined) {
    for (const prefix of ["client:", "profile:"]) preferences.keep(prefix);
    return undefined;
  }
  const targetPath = NodePath.join(targetStateDir, "client-settings.json");
  const target = readClientSettings(targetStateDir) ?? {};
  const index = (values) =>
    Object.fromEntries(
      (Array.isArray(values) ? values : [])
        .filter((p) => typeof p?.id === "string")
        .map((p) => [p.id, p]),
    );
  // Older launchers tracked the entire wrapped document as one preference.
  if (preferences.previous["client:settings"] === preferenceDigest(target)) {
    for (const [key, value] of Object.entries(target))
      preferences.previous["client:" + key] = preferenceDigest(value);
    for (const [id, profile] of Object.entries(index(target.browserProfiles)))
      preferences.previous["profile:" + id] = preferenceDigest(profile);
  }
  const merged = preferences.merge("client:", source, target, new Set(["browserProfiles"]));
  if (Array.isArray(source.browserProfiles) || Array.isArray(target.browserProfiles)) {
    merged.browserProfiles = Object.values(
      preferences.merge("profile:", index(source.browserProfiles), index(target.browserProfiles)),
    );
  }
  const resolves = (id) =>
    id === DEFAULT_BROWSER_PROFILE_ID ||
    merged.browserProfiles?.some((profile) => profile?.id === id);
  if (!resolves(merged.browserDefaultProfileId)) {
    if (resolves(source.browserDefaultProfileId))
      merged.browserDefaultProfileId = source.browserDefaultProfileId;
    else delete merged.browserDefaultProfileId;
  }
  changes.write(targetPath, jsonBytes(merged), 0o644);
  return merged;
}

/** Same bytes BrowserSession hashes: a backslash is escaped, and so is a lone UTF-16 surrogate. */
const encodeScopeForDigest = (scope) =>
  scope
    .replace(/\\/gu, "\\\\")
    .replace(
      /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/gu,
      (unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );

/** The folder Electron keeps a preview profile's site data in (partition name minus `persist:`). */
export function previewPartitionDirectory(environmentId, profileId) {
  const named = profileId !== undefined && profileId !== DEFAULT_BROWSER_PROFILE_ID;
  const scope = named ? JSON.stringify([environmentId, profileId]) : environmentId;
  const digest = NodeCrypto.createHash("sha256").update(encodeScopeForDigest(scope)).digest("hex");
  return `${PREVIEW_PARTITION_DIR_PREFIX}${named ? PROFILE_MARKER : ""}${digest.slice(0, 20)}`;
}

const readEnvironmentId = (stateDir) => {
  const value = readText(NodePath.join(stateDir, "environment-id"))?.trim();
  return value === undefined || value === "" ? undefined : value;
};

/** A new dev app gets its id now, so its website sign-ins can be placed before it first runs. */
function ensureEnvironmentId(stateDir) {
  const existing = readEnvironmentId(stateDir);
  if (existing !== undefined) return existing;
  NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  try {
    NodeFS.writeFileSync(
      NodePath.join(stateDir, "environment-id"),
      `${NodeCrypto.randomUUID()}\n`,
      { flag: "wx" },
    );
  } catch (error) {
    if (error?.code !== "EEXIST") throw error;
  }
  return readEnvironmentId(stateDir);
}

const browserProfileIds = (clientSettings) => {
  const profiles = clientSettings?.browserProfiles;
  return Array.isArray(profiles)
    ? profiles.map((profile) => profile?.id).filter((id) => typeof id === "string")
    : [];
};

/** Maps each source partition folder to the folder the same profile uses in the target. */
export function mapPreviewPartitions({ sourceEnvironmentId, targetEnvironmentId, profileIds }) {
  const mapping = new Map();
  for (const profileId of [DEFAULT_BROWSER_PROFILE_ID, ...profileIds]) {
    mapping.set(
      previewPartitionDirectory(sourceEnvironmentId, profileId),
      previewPartitionDirectory(targetEnvironmentId, profileId),
    );
  }
  return mapping;
}

/**
 * Where Chromium keeps a partition's cookie jar: under `Network/` once the checkpoint
 * `Network/NetworkDataMigrated` exists, at the partition root before that.
 */
export function cookieDatabasePath(partitionDir) {
  return exists(NodePath.join(partitionDir, "Network", "NetworkDataMigrated"))
    ? NodePath.join(partitionDir, "Network", "Cookies")
    : NodePath.join(partitionDir, "Cookies");
}

/**
 * A standalone, checked copy of a cookie jar, made in the destination's private staging folder:
 * the jar may hold plain values, so it never sits outside the dev state folders. The jar and its
 * journal are copied first, so SQLite never creates files beside the source; a copy taken
 * mid-write is taken again.
 */
async function snapshotCookieDatabase(sourcePath, stagingRoot) {
  NodeFS.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < COOKIE_COPY_ATTEMPTS; attempt += 1) {
    const stagingDir = NodeFS.mkdtempSync(NodePath.join(stagingRoot, "cookies-"));
    try {
      const copy = NodePath.join(stagingDir, "Cookies.source");
      for (const suffix of ["", "-journal", "-wal"]) {
        const from = `${sourcePath}${suffix}`;
        if (exists(from)) NodeFS.copyFileSync(from, `${copy}${suffix}`);
      }
      const staged = NodePath.join(stagingDir, "Cookies");
      const source = new NodeSqlite.DatabaseSync(copy);
      try {
        await NodeSqlite.backup(source, staged);
      } finally {
        source.close();
      }
      const check = new NodeSqlite.DatabaseSync(staged, { readOnly: true });
      let healthy;
      try {
        healthy = check.prepare("PRAGMA quick_check").get()?.quick_check === "ok";
      } finally {
        check.close();
      }
      if (healthy) return { stagingDir, staged };
    } catch {
      // A jar caught mid-write; the next attempt copies it again.
    }
    NodeFS.rmSync(stagingDir, { recursive: true, force: true });
    sleep(100 * (attempt + 1));
  }
  return undefined;
}

/**
 * Stages website sign-ins for profiles that have no cookie jar yet in the target. A profile the
 * target already signed into keeps its own. Returns the profiles staged and those skipped.
 */
async function stageWebsiteSignIns({ changes, source, target, profileIds, getDecrypter }) {
  const targetStateDir = NodePath.dirname(target.userData);
  const sourcePartitions = NodePath.join(source.userData, "Partitions");
  let entries;
  try {
    entries = NodeFS.readdirSync(sourcePartitions).filter((name) =>
      name.startsWith(PREVIEW_PARTITION_DIR_PREFIX),
    );
  } catch (error) {
    if (error?.code === "ENOENT") return { copied: [], skipped: [] };
    throw error;
  }
  const mapping = mapPreviewPartitions({
    sourceEnvironmentId: source.environmentId,
    targetEnvironmentId: target.environmentId,
    profileIds,
  });
  const copied = [];
  const skipped = [];
  for (const name of entries) {
    const from = cookieDatabasePath(NodePath.join(sourcePartitions, name));
    if (!exists(from)) continue;
    const targetName = mapping.get(name) ?? name;
    const targetDir = NodePath.join(target.userData, "Partitions", targetName);
    if (isLink(targetDir)) throw new Error(`${targetDir} is a link; nothing was copied into it.`);
    const to = cookieDatabasePath(targetDir);
    if (exists(to)) continue;
    const jarParent = NodePath.dirname(to);
    if (isLink(jarParent) || !within(jarParent, targetStateDir)) {
      throw new Error(`${jarParent} leads outside this app's data; nothing was copied into it.`);
    }
    const snapshot = await snapshotCookieDatabase(from, NodePath.join(targetStateDir, STAGING_DIR));
    if (snapshot === undefined) {
      skipped.push(targetName);
      continue;
    }
    try {
      if (getDecrypter) {
        const db = new NodeSqlite.DatabaseSync(snapshot.staged, { readOnly: true });
        let encrypted;
        try {
          encrypted = db
            .prepare("SELECT 1 FROM cookies WHERE length(encrypted_value) > 0 LIMIT 1")
            .get();
        } finally {
          db.close();
        }
        if (encrypted) {
          const decrypt = await getDecrypter();
          if (!decrypt) {
            skipped.push(targetName);
            continue;
          }
          decryptCookieDatabase(snapshot.staged, decrypt);
        }
      }
      changes.write(to, NodeFS.readFileSync(snapshot.staged));
    } finally {
      NodeFS.rmSync(snapshot.stagingDir, { recursive: true, force: true });
    }
    copied.push(targetName);
  }
  return { copied, skipped };
}

export const homeCheckout = (home) => {
  const checkout = readJsonObject(NodePath.join(home.root, HOME_RECORD))?.checkout;
  return typeof checkout === "string" ? checkout : undefined;
};

const homeStateDirs = (home) => {
  const checkout = homeCheckout(home);
  const dirs = [home.stateDir, realpathOrSelf(home.stateDir)];
  if (checkout !== undefined) dirs.push(NodePath.join(checkout, ".scient-next", STATE_SUBDIR));
  return [...new Set(dirs)];
};

/** The path the home's own server uses for its state: through its checkout's link, if set up. */
const homeServerStateDir = (home) => {
  const checkout = homeCheckout(home);
  return checkout === undefined
    ? home.stateDir
    : NodePath.join(checkout, ".scient-next", STATE_SUBDIR);
};

const processIsAlive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error?.code === "EPERM";
  }
};

const openHomeLock = (home, timeout) => {
  NodeFS.mkdirSync(home.root, { recursive: true, mode: 0o700 });
  return new NodeSqlite.DatabaseSync(NodePath.join(home.root, HOME_LOCK), { timeout });
};

const isBusy = (error) => /database is locked|SQLITE_BUSY/u.test(String(error?.message ?? error));

/** Whether a seed or setup holds the home now; the home app must not start under it. */
export function homeIsLocked(home = resolveDevIdentityHome()) {
  if (!exists(NodePath.join(home.root, HOME_LOCK))) return false;
  const database = openHomeLock(home, 0);
  try {
    // A shared read: refused while a seed holds the lock, never in the way of another check.
    database.exec("BEGIN");
    database.prepare("SELECT count(*) FROM sqlite_master").get();
    database.exec("ROLLBACK");
    return false;
  } catch (error) {
    if (isBusy(error)) return true;
    throw error;
  } finally {
    database.close();
  }
}

/**
 * Holds the home for one seed or setup. The lock lives as long as this process holds it open, so
 * a seed that dies frees it at once and no stale lock is ever cleared by hand.
 */
export function acquireHomeLock(home) {
  // Waits out a brief check by another process, never a seed.
  const database = openHomeLock(home, 2_000);
  try {
    database.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    database.close();
    if (isBusy(error)) {
      throw new Error("Another seed or setup is using the dev identity home.", { cause: error });
    }
    throw error;
  }
  return () => {
    database.exec("ROLLBACK");
    database.close();
  };
}

/** No folder the copy writes into may be a link that leads outside the target. */
function assertPlainTarget(stateDir) {
  for (const relative of WRITTEN_DIRS) {
    const path = NodePath.join(stateDir, relative);
    if (isLink(path) || (exists(path) && !within(path, stateDir))) {
      throw new DevIdentityFatalError(`${path} leads outside ${stateDir}; nothing was copied.`);
    }
  }
}

/** Whether a target path is, or lies inside, or holds, the home or the installed app's state. */
function isProtectedTarget(targetStateDir, home, installed) {
  return [home.root, installed.stateDir].some(
    (root) =>
      within(targetStateDir, root) ||
      within(NodePath.dirname(targetStateDir), root) ||
      within(root, targetStateDir),
  );
}

const isHomeTarget = (targetStateDir, home) =>
  sameFile(NodePath.dirname(targetStateDir), home.root) &&
  NodePath.basename(targetStateDir) === STATE_SUBDIR;

/**
 * A checkout whose app data, or the state folder inside it, is or lies in the identity home must
 * be the checkout the home was set up with; any other would run a second app on the home's vault
 * and databases. Called before the launcher touches the checkout's runner or app state.
 */
export function assertHomeCheckout({ checkoutRoot, stateRoot, home = resolveDevIdentityHome() }) {
  if (!within(stateRoot, home.root) && !within(NodePath.join(stateRoot, STATE_SUBDIR), home.root)) {
    return;
  }
  const registered = homeCheckout(home);
  if (
    sameFile(stateRoot, home.root) &&
    registered !== undefined &&
    sameFile(checkoutRoot, registered)
  ) {
    return;
  }
  throw new Error(
    `${stateRoot} leads into the dev identity home's data, which only its own checkout (${
      registered ?? "none yet; run pnpm dev:identity setup"
    }) may run. Remove that link from ${checkoutRoot} before starting it.`,
  );
}

/**
 * Readies an app about to open `stateRoot`: "not-home" for any app but the home's own; for the
 * home, "seeding" while a seed or setup holds it, else "ready" once the home's layout is checked
 * and a seed that stopped while publishing is finished. Every way of starting an app calls it.
 */
export function prepareHomeStart({
  checkoutRoot,
  stateRoot,
  home = resolveDevIdentityHome(),
  installed = resolveInstalledApp(),
}) {
  assertHomeCheckout({ checkoutRoot, stateRoot, home });
  if (!sameFile(stateRoot, home.root)) return "not-home";
  if (homeIsLocked(home)) return "seeding";
  assertMaintenanceFinished(home);
  assertHomeLayout(home, installed);
  recoverInterruptedCopy(home.stateDir);
  clearStaging(home.stateDir);
  // A home seeded by an earlier version holds copies of the installed app's sign-ins.
  retireCopiedOAuthGrants(home.stateDir, {
    // This start's own runner receipt is not another app.
    isRunning: () => homeAppIsRunning(home, (pid) => pid !== process.pid && processIsAlive(pid)),
  });
  return "ready";
}

const RUNNERS_DIR = "dev-identity-runners";
/** The launcher's own grace for a runner folder whose receipt is not written yet. */
const RUNNER_START_GRACE_MS = 5_000;

/**
 * Claims the state a runner opens. Another app: finish its stopped copy first. The home: record the
 * runner before checking the seed lock (a seed locks before checking runners), held while the runner
 * or any `holdGroup` group lives, until `release`.
 */
export function claimHomeStart({
  checkoutRoot,
  stateRoot,
  home = resolveDevIdentityHome(),
  installed = resolveInstalledApp(),
  pid = process.pid,
  environment = process.env,
  // eslint-disable-next-line t3code/no-global-process-runtime -- The launcher runs before any app runtime exists.
  platform = NodeOS.platform(),
}) {
  assertHomeCheckout({ checkoutRoot, stateRoot, home });
  if (!sameFile(stateRoot, home.root)) {
    const stateDir = NodePath.join(stateRoot, STATE_SUBDIR);
    if (!isProtectedTarget(stateDir, home, installed)) {
      assertPlainTarget(stateDir);
      const releaseState = lockStateDir(stateDir);
      try {
        recoverInterruptedCopy(stateDir);
        clearStaging(stateDir);
        // A second start of an app that already runs must not rewrite its connectors under it.
        // Asked only when something would change; without lsof (Windows) it counts as running.
        const running = () => platform === "win32" || processesUsingState(stateDir).length > 0;
        retireCopiedOAuthGrants(stateDir, { isRunning: running });
        if (
          environment[DEV_IDENTITY_ENV] === "off" &&
          exists(NodePath.join(stateDir, CONNECTOR_BROKER)) &&
          !running()
        ) {
          stopBorrowing(stateDir);
        }
      } finally {
        releaseState();
      }
    }
    return { status: "not-home", release: () => {}, holdGroup: () => {} };
  }
  const receipt = NodePath.join(home.root, RUNNERS_DIR, `${String(pid)}.json`);
  const groups = [];
  const record = () => writeFileAtomic(receipt, jsonBytes({ pid, processGroups: groups }));
  record();
  const release = () => NodeFS.rmSync(receipt, { force: true });
  let readiness;
  try {
    readiness = prepareHomeStart({ checkoutRoot, stateRoot, home, installed });
  } catch (error) {
    release();
    throw error;
  }
  if (readiness === "seeding") {
    release();
    return { status: "seeding", release: () => {}, holdGroup: () => {} };
  }
  const holdGroup = (group) => {
    if (!Number.isInteger(group) || group <= 1) return;
    groups.push(group);
    record();
  };
  return { status: "ready", release, holdGroup };
}

/**
 * Processes other than this one with a file open directly in the home's state or browser data:
 * an app's databases, however it was started and whatever started it.
 */
const processesUsingHome = (home) => processesUsingState(home.stateDir);

/** Processes other than this one with a file open in an app's state or browser data. */
const processesUsingState = (stateDir) => {
  const dirs = [stateDir, NodePath.join(stateDir, "electron-userdata")].filter(exists);
  if (dirs.length === 0) return [];
  const result = NodeChildProcess.spawnSync("lsof", ["-t", ...dirs.flatMap((dir) => ["+d", dir])], {
    encoding: "utf8",
    // lsof answers in seconds; a stuck one fails below instead of hanging the app's start.
    timeout: 120_000,
  });
  // lsof exits 1 when nothing is open; anything else without output means it could not look.
  if (result.error || (result.status !== 0 && result.status !== 1)) {
    throw new Error("Could not check which processes use the dev identity home (lsof).", {
      cause: result.error,
    });
  }
  return [...new Set(result.stdout.split(/\s+/u).map(Number))].filter(
    (pid) => Number.isInteger(pid) && pid > 0 && pid !== process.pid,
  );
};

/**
 * What the home looked like with no seed or setup in it: undefined while one holds the home or
 * left a journal. Two equal readings around a copy mean nothing was published in between.
 */
const homeGeneration = (home) => {
  if (
    homeIsLocked(home) ||
    exists(maintenanceMarker(home)) ||
    exists(NodePath.join(home.stateDir, JOURNAL))
  )
    return undefined;
  return [
    readBytes(NodePath.join(home.stateDir, DEV_IDENTITY_MARKER))?.toString("base64") ?? "",
    readBytes(NodePath.join(home.stateDir, "secrets", `${VAULT_SENTINEL}.bin`))?.toString(
      "base64",
    ) ?? "",
  ].join("|");
};

/** Removes the private staging folder an earlier copy left behind if it stopped. */
const clearStaging = (stateDir) =>
  NodeFS.rmSync(NodePath.join(stateDir, STAGING_DIR), { recursive: true, force: true });

/**
 * Copies the home's identity into a dev app that is about to start. Runs while no app of that
 * checkout is running; the home may be running, so its files are read as one snapshot, and a
 * seed that published, held or stopped in the home during the read voids the copy. Nothing in
 * the target changes until every replacement is staged, and an interrupted copy is finished.
 */
export async function importDevIdentity({
  targetStateDir,
  home = resolveDevIdentityHome(),
  installed = resolveInstalledApp(),
  environment = process.env,
  now = () => new Date(),
} = {}) {
  if (isHomeTarget(targetStateDir, home)) {
    let readiness;
    try {
      readiness = prepareHomeStart({
        checkoutRoot: NodePath.dirname(NodePath.dirname(targetStateDir)),
        stateRoot: NodePath.dirname(targetStateDir),
        home,
        installed,
      });
    } catch (error) {
      if (error?.fatal) throw error;
      throw new DevIdentityFatalError(error instanceof Error ? error.message : String(error), {
        cause: error,
      });
    }
    return { status: readiness === "seeding" ? "home-seeding" : "home" };
  }
  if (isProtectedTarget(targetStateDir, home, installed)) return { status: "refused-target" };
  assertPlainTarget(targetStateDir);
  // One copy or recovery at a time per app: a direct start may race a managed one.
  const releaseState = lockStateDir(targetStateDir);
  try {
    return await copyIdentity({ targetStateDir, home, installed, environment, now });
  } finally {
    releaseState();
  }
}

const STATE_LOCK = "dev-identity-copy-lock.sqlite";

/**
 * Holds one app's copy lock, the same kind of process-held SQLite lock as the seed's: a copy, a
 * recovery and a staging cleanup in that app never interleave, whichever command runs them.
 */
function lockStateDir(stateDir) {
  NodeFS.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  // Waits for another start of the same app to finish its copy.
  const database = new NodeSqlite.DatabaseSync(NodePath.join(stateDir, STATE_LOCK), {
    timeout: 60_000,
  });
  try {
    database.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    database.close();
    throw new DevIdentityFatalError(
      isBusy(error)
        ? "Another start of this dev app is still copying its identity; start it again when it finishes."
        : `Could not lock ${stateDir} for the identity copy.`,
      { cause: error },
    );
  }
  return () => {
    database.exec("ROLLBACK");
    database.close();
  };
}

/** What the target's copies brought from the home: account ids, else the last copy's time. */
function lastCopied(stateDir) {
  const marker = readJsonObject(NodePath.join(stateDir, DEV_IDENTITY_MARKER));
  if (marker?.status !== "imported") return {};
  return {
    ...(typeof marker.importedAt === "string" ? { at: marker.importedAt } : {}),
    ...(Array.isArray(marker.importedAccounts)
      ? { ids: new Set(marker.importedAccounts.filter((id) => typeof id === "string")) }
      : {}),
  };
}

/** The copy itself, run under the app's copy lock. */
async function copyIdentity({
  targetStateDir,
  home,
  installed = resolveInstalledApp(),
  environment,
  now,
  approved,
}) {
  if (
    exists(NodePath.join(targetStateDir, "secrets", ".accounts-key-move")) ||
    exists(NodePath.join(targetStateDir, ".move-accounts-request"))
  )
    return { status: "protected" };
  if (exists(NodePath.join(home.stateDir, "secrets", ".accounts-key-move")))
    return { status: "home-busy" };
  recoverInterruptedCopy(targetStateDir);
  clearStaging(targetStateDir);
  retireCopiedOAuthGrants(targetStateDir);
  if (environment[DEV_IDENTITY_ENV] === "off") {
    stopBorrowing(targetStateDir);
    return { status: "disabled" };
  }
  if (exists(maintenanceMarker(home))) return { status: "home-busy" };
  const checkout = homeCheckout(home);
  const reason = checkout && protocolProblem(checkout);
  if (reason) return { status: "protocol-mismatch", reason };
  if (
    !approved &&
    (vaultProtection(targetStateDir) === "helper" ||
      vaultProtection(home.stateDir) === "helper" ||
      exists(NodePath.join(home.root, "worktree-grants")))
  ) {
    return { status: "protected" };
  }
  if (!exists(home.stateDir)) return { status: "no-home" };
  if (exists(NodePath.join(home.stateDir, JOURNAL))) return { status: "home-interrupted" };
  const generation = homeGeneration(home);
  if (generation === undefined) return { status: "home-busy" };
  const sourceProtected = vaultProtection(home.stateDir) === "helper";
  const protection = sourceProtected && approved ? "file" : vaultProtection(home.stateDir);
  if (protection !== "file" && protection !== "none") {
    return { status: "home-vault-not-portable", protection };
  }
  const capture = captureIdentity(
    home.stateDir,
    sourceProtected ? approved.captureOptions : undefined,
  );
  if (capture === undefined) return { status: "home-busy" };
  let target = {};
  if (protection === "file") {
    try {
      target = {
        ...(approved?.target ?? readTargetVault(targetStateDir, { replaced: replacedByCopy })),
        // Rows no copy brought are its own.
        copied: lastCopied(targetStateDir),
      };
    } catch (error) {
      if (!(error instanceof TargetVaultError)) throw error;
      return { status: "target-vault-not-portable", reason: error.message };
    }
  }
  const firstStart =
    !exists(NodePath.join(targetStateDir, "settings.json")) &&
    !exists(NodePath.join(targetStateDir, "client-settings.json"));
  NodeFS.mkdirSync(targetStateDir, { recursive: true, mode: 0o700 });
  const paths = { sourceDirs: homeStateDirs(home), targetDir: targetStateDir };

  const seededAt = readJsonObject(NodePath.join(home.stateDir, DEV_IDENTITY_MARKER))?.seededAt;
  const previous = readJsonObject(NodePath.join(targetStateDir, DEV_IDENTITY_MARKER));
  const preferences = preferenceMerge(
    previous?.preferences,
    firstStart || environment[DEV_IDENTITY_ENV] === "replace-preferences",
  );
  const changes = new StagedChanges(targetStateDir);
  let secrets = [];
  let websites = { copied: [], skipped: [] };
  let connectorFolders = {};
  let news;
  let installedProfile;
  try {
    installedProfile = readInstalledProfile(home, installed);
    const live =
      installedProfile?.settings === undefined
        ? { settings: undefined, waiting: [] }
        : holdBackMissingKeys(installedProfile.settings, capture);
    if (installedProfile !== undefined)
      news = refreshNews({ installedProfile, capture, waiting: live.waiting, home });
    const settingsStateDir = installedProfile?.stateDir ?? home.stateDir;
    const sourceKey = sourceProtected
      ? approved.target.key
      : capture.secrets.get(`${VAULT_KEY_FILE}.bin`);
    const ownGrants =
      protection === "file"
        ? ownOAuthGrants({
            targetStateDir,
            targetKey: target.key,
            capture,
            targetRecords: target.targetRecords,
          })
        : new Map();
    if (protection === "file") {
      const args = { capture, sourceKey, targetStateDir, target, ownGrants };
      secrets = approved ? await approved.stage(changes, args) : stageSecrets({ changes, ...args });
    }
    stageSettings({
      changes,
      capture: installedProfile === undefined ? capture : live,
      targetStateDir,
      // A provider entry held back above still comes from the home.
      sourceDirs: [settingsStateDir, ...paths.sourceDirs],
      targetDir: targetStateDir,
      fullProfile: firstStart,
      preferences,
    });
    connectorFolders = stageConnectors({
      changes,
      capture,
      targetStateDir,
      ...paths,
      ownGrants,
      written: new Set(secrets),
      borrowed:
        protection === "file"
          ? borrowableOAuthConnectors({ capture, sourceKey, owned: ownGrants })
          : new Map(),
      homeStateDir: home.stateDir,
      previousFolders: previous?.connectorFolders,
    });
    const profileSource = {
      changes,
      sourceStateDir: settingsStateDir,
      targetStateDir,
      preferences,
    };
    const clientSettings = stageClientSettings(profileSource);
    stageProfileFiles({
      ...profileSource,
      homeStateDir: home.stateDir,
      legacy:
        installedProfile !== undefined &&
        previous?.status === "imported" &&
        previous.home === home.root &&
        previous.settingsFrom === undefined,
    });
    const homeEnvironmentId = readEnvironmentId(home.stateDir);
    if (homeEnvironmentId !== undefined) {
      websites = await stageWebsiteSignIns({
        changes,
        source: {
          userData: NodePath.join(home.stateDir, "electron-userdata"),
          environmentId: homeEnvironmentId,
        },
        target: {
          userData: NodePath.join(targetStateDir, "electron-userdata"),
          environmentId: ensureEnvironmentId(targetStateDir),
        },
        profileIds: browserProfileIds(clientSettings ?? readClientSettings(targetStateDir)),
      });
    }
  } catch (error) {
    changes.abort();
    return {
      status: "copy-failed",
      reason: error instanceof Error ? error.message : String(error),
    };
  } finally {
    clearStaging(targetStateDir);
  }
  // A seed that began, held, finished or stopped in the home during the read voids what was read.
  const after = homeGeneration(home);
  if (after === undefined || after !== generation) {
    changes.abort();
    return { status: "home-busy" };
  }
  const summary = {
    // Without the installed app to compare with, age is the only sign that the home is stale.
    ...(installedProfile === undefined &&
    typeof seededAt === "string" &&
    now().getTime() - Date.parse(seededAt) >= 7 * 86400000
      ? { lastSeed: seededAt }
      : {}),
    ...(installedProfile === undefined ? {} : { settingsFrom: installedProfile.stateDir }),
    ...(news === undefined
      ? {}
      : {
          refreshNotice: news.notice,
          noticeKey: news.key,
          newNotice: previous?.noticeKey !== news.key,
        }),
    status: "imported",
    importedAt: now().toISOString(),
    home: home.root,
    firstStart,
    secrets: secrets.length,
    websiteProfiles: websites.copied.length,
    websiteProfilesSkipped: websites.skipped.length,
  };
  // The home's account ids, in the same transaction: the next copy knows which rows it brought.
  const importedAccounts = Array.isArray(capture.accounts?.accounts)
    ? capture.accounts.accounts.map(accountIdOf).filter((id) => typeof id === "string")
    : [];
  changes.write(
    NodePath.join(targetStateDir, DEV_IDENTITY_MARKER),
    jsonBytes({
      ...summary,
      importedAccounts,
      preferences: preferences.baseline,
      connectorFolders,
      ...approved?.commit(),
    }),
    0o600,
  );
  changes.commit();
  return summary;
}

export function describeImport(result) {
  switch (result.status) {
    case "protected":
      return "Using this app's local vault. For a protected update, run pnpm dev:identity sync <checkout> from the identity home.";
    case "imported":
      return `Copied your dev identity from ${result.home}: ${String(result.secrets)} saved secrets, settings and connectors${
        result.websiteProfiles > 0
          ? `, website sign-ins for ${String(result.websiteProfiles)} browser profile${result.websiteProfiles === 1 ? "" : "s"}`
          : ""
      }${
        result.websiteProfilesSkipped > 0
          ? ` (${String(result.websiteProfilesSkipped)} busy profile${result.websiteProfilesSkipped === 1 ? "" : "s"} left for next start)`
          : ""
      }.${result.settingsFrom ? " Models, preferences, themes and skills come from the installed app." : ""}${
        result.refreshNotice
          ? ` In the installed app: ${result.refreshNotice}. Run pnpm dev:identity refresh --apply to bring them.`
          : ""
      }${result.lastSeed ? " Last installed import " + result.lastSeed + ". Run pnpm dev:identity refresh to review updates." : ""}`;
    case "no-home":
      return "No dev identity home yet (pnpm dev:identity setup); this dev app starts with its own accounts.";
    case "protocol-mismatch":
      return `${result.reason} Using this app's existing accounts.`;
    case "home-vault-not-portable":
      return "The dev identity home keeps its accounts key in the Keychain, which other dev apps cannot open; run pnpm dev:identity seed to move it to a shared key. Starting with this app's own accounts.";
    case "home-interrupted":
      return "A seed of the dev identity home stopped partway; start the identity home app or run the seed again to finish it. This dev app starts with the identity it already had.";
    case "target-vault-not-portable":
      return `This dev app keeps its own accounts (${result.reason}). Move its .scient-next aside to start it with your dev identity.`;
    case "home-busy":
      return "The dev identity home was changing while it was being copied; this dev app starts with the identity it already had. Restart it to try again.";
    case "copy-failed":
      return `Could not copy your dev identity (${result.reason}); this dev app starts with the identity it already had.`;
    case "disabled":
      return `${DEV_IDENTITY_ENV}=off: this dev app keeps its own accounts.`;
    default:
      return undefined;
  }
}

/** Chromium on macOS: AES-128-CBC under PBKDF2(Safe Storage secret); v24+ prefixes SHA-256(host). */
export function makeChromiumCookieDecrypter(safeStorageSecret) {
  const key = NodeCrypto.pbkdf2Sync(safeStorageSecret, "saltysalt", 1003, 16, "sha1");
  return (encrypted, { hostKey, hashPrefix }) => {
    if (encrypted.length === 0) return undefined;
    if (encrypted.subarray(0, 3).toString("latin1") !== "v10") return undefined;
    const decipher = NodeCrypto.createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
    const plain = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]);
    if (!hashPrefix) return plain.toString("utf8");
    const expected = NodeCrypto.createHash("sha256").update(hostKey).digest();
    if (plain.length < 32 || !plain.subarray(0, 32).equals(expected)) return undefined;
    return plain.subarray(32).toString("utf8");
  };
}

/** Rewrites a copied cookie database with plain values, which a dev app reads without a key. */
export function decryptCookieDatabase(path, decrypt) {
  const database = new NodeSqlite.DatabaseSync(path);
  try {
    const version = Number(
      database.prepare("SELECT value FROM meta WHERE key = 'version'").get()?.value ?? 0,
    );
    const rows = database
      .prepare(
        "SELECT rowid, host_key, encrypted_value FROM cookies WHERE length(encrypted_value) > 0",
      )
      .all();
    const update = database.prepare(
      "UPDATE cookies SET value = ?, encrypted_value = X'' WHERE rowid = ?",
    );
    const remove = database.prepare("DELETE FROM cookies WHERE rowid = ?");
    database.exec("BEGIN");
    for (const row of rows) {
      let value;
      try {
        value = decrypt(Buffer.from(row.encrypted_value), {
          hostKey: row.host_key,
          hashPrefix: version >= 24,
        });
      } catch {
        value = undefined;
      }
      if (value === undefined) remove.run(row.rowid);
      else update.run(value, row.rowid);
    }
    database.exec("COMMIT");
  } finally {
    database.close();
  }
}

export function resolveInstalledApp(homeDir = NodeOS.homedir()) {
  const stateDir = NodePath.join(homeDir, ".scient-next", "userdata");
  return {
    stateDir,
    userData: NodePath.join(homeDir, "Library", "Application Support", "scient-next"),
    vaultKeychainAccount: NodeCrypto.createHash("sha256").update(stateDir).digest("hex"),
    // Electron names the cookie key after the app; installs have used both of these names.
    cookieKeychains: [
      { service: "scient-next Safe Storage", account: "scient-next Key" },
      { service: "Scient Safe Storage", account: "Scient" },
    ],
  };
}

/**
 * The home's app writes its own files; seeding and moving the home wait until it is closed. It
 * counts as running while any process has the home's databases open, while a runner that claimed
 * the home lives, and while a launcher runner lives or briefly before it records its process.
 */
export function homeAppIsRunning(
  home = resolveDevIdentityHome(),
  isAlive = processIsAlive,
  now = Date.now,
  usingHome = processesUsingHome,
) {
  for (const file of ["electron.pid", "backend.pid"]) {
    const pid = Number.parseInt(
      readText(NodePath.join(home.root, "local-dev-app-runtime", file)) ?? "",
      10,
    );
    if (Number.isInteger(pid) && pid > 0 && isAlive(pid)) return true;
  }
  const runners = NodePath.join(home.root, RUNNERS_DIR);
  for (const name of exists(runners) ? NodeFS.readdirSync(runners) : []) {
    if (!name.endsWith(".json")) continue;
    const receipt = readJsonObject(NodePath.join(runners, name));
    if (receipt === undefined) return true;
    if (Number.isInteger(receipt.pid) && receipt.pid > 0 && isAlive(receipt.pid)) return true;
    for (const group of Array.isArray(receipt.processGroups) ? receipt.processGroups : []) {
      if (Number.isInteger(group) && group > 1 && isAlive(-group)) return true;
    }
  }
  if (usingHome(home).length > 0) return true;
  const runnerDir = NodePath.join(home.root, "local-dev-app-runner");
  if (!exists(runnerDir)) return false;
  const pid = readJsonObject(NodePath.join(runnerDir, "state.json"))?.pid;
  if (Number.isInteger(pid) && pid > 0) return isAlive(pid);
  return now() - NodeFS.statSync(runnerDir).mtimeMs < RUNNER_START_GRACE_MS;
}

/** The home's state must be a real folder inside the home, apart from the installed app. */
export function assertHomeLayout(home, installed) {
  if (within(home.root, installed.stateDir) || within(installed.stateDir, home.root)) {
    throw new Error("The installed app's data and the identity home overlap; nothing was copied.");
  }
  if (isLink(home.stateDir) || !within(home.stateDir, home.root)) {
    throw new Error(`${home.stateDir} leads outside ${home.root}; nothing was copied.`);
  }
  if (exists(home.stateDir)) assertPlainTarget(home.stateDir);
}

// Read the declaration, never execute code from the other checkout. Older
// homes have no version in their registration, and can be updated in place.
export function identityProtocol(source) {
  const value = /^\s*export\s+const\s+DEV_IDENTITY_PROTOCOL\s*=\s*(\d+)\s*;?\s*$/mu.exec(
    source ?? "",
  )?.[1];
  return value === undefined ? undefined : Number(value);
}

export function checkoutProtocol(checkout) {
  return identityProtocol(readText(NodePath.join(checkout, "scripts", "dev-identity.mjs")));
}

function protocolProblem(checkout) {
  const version = checkoutProtocol(checkout);
  if (version === DEV_IDENTITY_PROTOCOL) return undefined;
  const direction =
    version === undefined ? "unknown" : version < DEV_IDENTITY_PROTOCOL ? "older" : "newer";
  return `${checkout} runs ${direction === "newer" ? "a" : "an"} ${direction} dev identity version (${version ?? "unknown"}, expected ${DEV_IDENTITY_PROTOCOL}). Run pnpm dev:identity status from an updated checkout.`;
}

/** The shared ChatGPT sign-in dev apps use when its owner turned it on (see the runbook). */
export async function sharedSignInProblem({
  homeDir = NodeOS.homedir(),
  environment = process.env,
  timeout = 1_000,
} = {}) {
  const root = NodePath.join(homeDir, ".local", "share", "scient-dev-chatgpt");
  if (environment[DEV_IDENTITY_ENV] === "off") return undefined;
  if (!exists(NodePath.join(root, "share-with-dev-apps"))) return undefined;
  const reachable = await new Promise((resolve) => {
    const socket = NodeNet.connect(NodePath.join(root, "broker.sock"));
    const finish = (answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.setTimeout(timeout, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
  return reachable
    ? undefined
    : "The shared ChatGPT sign-in for Scient Agent is not running, so this dev app needs its own.";
}

export async function identityUpdateNotice() {
  try {
    const { checkIdentityVersion } = await import("./lib/dev-identity-maintenance.mjs");
    return checkIdentityVersion(resolveDevIdentityHome(), { protocolOnly: true });
  } catch {
    return "Could not check the identity checkout. Run pnpm dev:identity status for details.";
  }
}

export const maintenanceMarker = (home) => NodePath.join(home.root, "identity-rollback.json");

function assertMaintenanceFinished(home) {
  if (exists(maintenanceMarker(home))) {
    throw new DevIdentityFatalError(
      "Identity rollback was interrupted. Run pnpm dev:identity rollback --apply from the maintenance checkout.",
    );
  }
}

function assertHomeCheckoutMatches(home) {
  assertMaintenanceFinished(home);
  const checkout = homeCheckout(home);
  const problem = checkout && protocolProblem(checkout);
  if (problem) throw new Error(problem);
}

/**
 * Fills the home from the installed app. `readKeychain(service, account)` returns a secret string
 * or null; macOS asks the owner once for each item. The home changes only when the installed
 * app's accounts key was given and every record re-encrypted, all in one publication.
 */
export async function seedDevIdentityHome({
  home = resolveDevIdentityHome(),
  installed = resolveInstalledApp(),
  readKeychain,
  transfer,
  exchange,
  force = false,
  refresh = false,
  replacePreferences = false,
  isRunning = homeAppIsRunning,
} = {}) {
  const release = acquireHomeLock(home);
  let protectedHome;
  try {
    if (
      exists(NodePath.join(home.stateDir, "secrets", ".accounts-key-move")) ||
      exists(NodePath.join(home.stateDir, ".move-accounts-request")) ||
      exists(NodePath.join(installed.stateDir, "secrets", ".accounts-key-move"))
    )
      throw new Error("Finish the vault move before refreshing.");
    if (isRunning(home)) {
      throw new Error("Quit Scient (Dev) · identity first (pnpm dev:app:stop in its checkout).");
    }
    if (!exists(installed.stateDir)) {
      throw new Error(`No installed Scient data at ${installed.stateDir}.`);
    }
    assertHomeLayout(home, installed);
    assertHomeCheckoutMatches(home);
    recoverInterruptedCopy(home.stateDir);
    clearStaging(home.stateDir);
    const marker = readJsonObject(NodePath.join(home.stateDir, DEV_IDENTITY_MARKER));
    if (refresh && marker?.seededFrom !== installed.stateDir) {
      throw new Error(
        "Refresh requires an identity seeded from this installation. Use pnpm dev:identity seed for the first import.",
      );
    }
    if (marker?.seededFrom !== undefined && !force && !refresh) {
      throw new Error(
        `The dev identity home was already seeded on ${String(marker.seededAt)}. Pass --force to replace its accounts with the installed app's again.`,
      );
    }
    NodeFS.mkdirSync(home.stateDir, { recursive: true, mode: 0o700 });

    const protection = vaultProtection(installed.stateDir);
    if (refresh && (protection === "none" || protection === "unreadable")) {
      throw new Error("The installed vault is unavailable. The identity home was left unchanged.");
    }
    let sourceKey;
    if (protection === "file") {
      sourceKey = readBytes(NodePath.join(installed.stateDir, "secrets", `${VAULT_KEY_FILE}.bin`));
    } else if ((protection === "helper" || protection === "keychain") && transfer) {
      sourceKey = NodeCrypto.randomBytes(32);
    } else if (protection === "keychain") {
      const encoded = await readKeychain("Scient Accounts", installed.vaultKeychainAccount);
      if (encoded) sourceKey = Buffer.from(encoded, "base64");
    }
    if (protection !== "none" && sourceKey?.length !== 32) {
      throw new Error(
        "The Keychain did not give the installed app's accounts key, so nothing was copied. Run the seed again and click Allow.",
      );
    }
    const capture = captureIdentity(installed.stateDir, {
      vaultKey: sourceKey,
      ...((protection === "helper" || protection === "keychain") && transfer
        ? { transfer, attempts: 1 }
        : {}),
    });
    if (capture === undefined) {
      throw new Error(
        "The installed app kept changing its accounts while they were read; try again.",
      );
    }
    let cookieDecrypter;
    const getDecrypter = async () => {
      if (cookieDecrypter !== undefined) return cookieDecrypter;
      for (const item of installed.cookieKeychains) {
        const secret = await readKeychain(item.service, item.account);
        if (secret) {
          cookieDecrypter = makeChromiumCookieDecrypter(secret);
          return cookieDecrypter;
        }
      }
      cookieDecrypter = null;
      return null;
    };

    const report = { secrets: 0, websiteProfiles: 0, skipped: [] };
    const paths = { sourceDirs: [installed.stateDir], targetDir: homeServerStateDir(home) };
    let target;
    try {
      if (vaultProtection(home.stateDir) === "helper") {
        if (!exchange) throw new Error("Protected refresh needs the development tool.");
        protectedHome = await protectedTransfer({
          home,
          targetStateDir: home.stateDir,
          action: "refresh",
          exchange,
        });
      }
      target =
        protectedHome?.target ?? readTargetVault(home.stateDir, { replaced: replacedByCopy });
    } catch (error) {
      if (!(error instanceof TargetVaultError)) throw error;
      throw new Error(`The identity home was left as it was: ${error.message}.`, { cause: error });
    }
    if (refresh && target.accounts && !capture.accounts)
      throw new Error("The installed Accounts snapshot is missing. Nothing was replaced.");
    if (refresh && Array.isArray(marker.importedAccounts)) {
      target.copied = { ids: new Set(marker.importedAccounts) };
    }
    const preferences = preferenceMerge(marker?.preferences, !refresh || replacePreferences);
    const ownGrants = ownOAuthGrants({
      targetStateDir: home.stateDir,
      targetKey: target.key,
      targetRecords: target.targetRecords,
      capture,
    });
    const changes = new StagedChanges(home.stateDir);
    try {
      const args = { capture, sourceKey, targetStateDir: home.stateDir, target, ownGrants };
      const written = protectedHome
        ? await protectedHome.stage(changes, args)
        : stageSecrets({ changes, ...args });
      report.secrets = written.length;
      stageSettings({
        changes,
        capture,
        targetStateDir: home.stateDir,
        ...paths,
        fullProfile: !refresh,
        preferences,
      });
      stageConnectors({
        changes,
        capture,
        targetStateDir: home.stateDir,
        ...paths,
        ownGrants,
        written: new Set(written),
      });
      const clientSettings = stageClientSettings({
        changes,
        sourceStateDir: installed.stateDir,
        targetStateDir: home.stateDir,
        preferences,
      });
      for (const path of PROFILE_PATHS) {
        const to = NodePath.join(home.stateDir, path);
        if (refresh && !isLink(to)) continue;
        const from = refresh ? to : NodePath.join(installed.stateDir, path);
        if (NodeFS.existsSync(from)) changes.copyTree(from, to, { personal: true });
      }
      const installedEnvironmentId = readEnvironmentId(installed.stateDir);
      if (installedEnvironmentId !== undefined) {
        const websites = await stageWebsiteSignIns({
          changes,
          source: { userData: installed.userData, environmentId: installedEnvironmentId },
          target: {
            userData: NodePath.join(home.stateDir, "electron-userdata"),
            environmentId: ensureEnvironmentId(home.stateDir),
          },
          profileIds: browserProfileIds(clientSettings),
          getDecrypter,
        });
        report.websiteProfiles = websites.copied.length;
        if (websites.skipped.length > 0) {
          report.skipped.push(
            `website sign-ins for ${String(websites.skipped.length)} profiles that were busy or needed Keychain access`,
          );
        }
      } else {
        report.skipped.push("website sign-ins (no installed environment)");
      }
      changes.write(
        NodePath.join(home.stateDir, DEV_IDENTITY_MARKER),
        jsonBytes({
          seededFrom: installed.stateDir,
          seededConnectors: Array.isArray(capture.extensions?.connectors)
            ? capture.extensions.connectors.map((connector) => connector.connectorId)
            : [],
          importedAccounts: Array.isArray(capture.accounts?.accounts)
            ? capture.accounts.accounts.map(accountIdOf).filter((id) => typeof id === "string")
            : [],
          preferences: preferences.baseline,
          seededAt: new Date().toISOString(),
          secrets: report.secrets,
          websiteProfiles: report.websiteProfiles,
          skipped: report.skipped,
        }),
        0o600,
      );
    } catch (error) {
      changes.abort();
      throw error;
    } finally {
      clearStaging(home.stateDir);
    }
    changes.commit();
    return report;
  } finally {
    protectedHome?.close();
    release();
  }
}

/**
 * Makes the checkout the home app runs from: a detached worktree of this clone, named so the app
 * is labelled "identity", at a commit that has this module. Its `.scient-next` points at the home,
 * so removing or recreating the checkout never loses the owner's accounts.
 */
export function setupHomeCheckout({
  repoRoot,
  checkout,
  ref = "origin/main",
  home = resolveDevIdentityHome(),
  installed = resolveInstalledApp(),
  run = (command, args, options) =>
    NodeChildProcess.execFileSync(command, args, { stdio: "inherit", ...options }),
  readGitFile = (cwd, spec) => {
    try {
      return NodeChildProcess.execFileSync("git", ["-C", cwd, "show", spec], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      return undefined;
    }
  },
  isRunning = homeAppIsRunning,
}) {
  if (NodePath.basename(checkout) !== HOME_CHECKOUT_NAME) {
    throw new Error(`The home checkout folder must be named ${HOME_CHECKOUT_NAME}.`);
  }
  const link = NodePath.join(checkout, ".scient-next");
  if (exists(link)) {
    if (!isLink(link)) {
      throw new Error(
        `${link} already holds an app's data; move it aside before using this checkout.`,
      );
    }
    if (!sameFile(link, home.root)) {
      throw new Error(`${link} points somewhere other than ${home.root}.`);
    }
  }
  const release = acquireHomeLock(home);
  try {
    assertHomeLayout(home, installed);
    assertMaintenanceFinished(home);
    // Moving the home to another checkout while its app runs would let a second app open it.
    const registered = homeCheckout(home);
    if (registered !== undefined && !sameFile(registered, checkout) && isRunning(home)) {
      throw new Error(
        `The identity home is running from ${registered}; stop it there (pnpm dev:app:stop) before moving it to ${checkout}.`,
      );
    }
    NodeFS.mkdirSync(home.stateDir, { recursive: true, mode: 0o700 });
    if (!exists(checkout)) {
      if (ref === "origin/main") run("git", ["-C", repoRoot, "fetch", "--quiet", "origin", "main"]);
      const blob = readGitFile(repoRoot, `${ref}:scripts/dev-identity.mjs`) ?? "";
      if (identityProtocol(blob) !== DEV_IDENTITY_PROTOCOL) {
        throw new Error(`${ref} does not have this dev identity version; pass a compatible --ref.`);
      }
      run("git", ["-C", repoRoot, "worktree", "add", "--detach", checkout, ref]);
    }
    const problem = protocolProblem(checkout);
    if (problem) throw new Error(problem);
    if (!exists(link)) NodeFS.symlinkSync(home.root, link);
    writeFileAtomic(NodePath.join(home.root, HOME_RECORD), jsonBytes({ checkout }), 0o644);
    recoverInterruptedCopy(home.stateDir);
    ensurePortableVault(home.stateDir);
  } finally {
    release();
  }
  return { checkout, home: home.root };
}

// The registry prevents accidental sharing. It cannot sandbox programs running
// as this user. Each protected sync authenticates the owner in the home tool.
function checkoutBinding(checkout) {
  const root = NodeFS.realpathSync(checkout);
  if (
    !exists(NodePath.join(root, ".git")) ||
    !exists(NodePath.join(root, "scripts/dev-identity.mjs"))
  )
    throw new Error("Choose a Scient Desktop checkout.");
  const problem = protocolProblem(root);
  if (problem) throw new Error(problem);
  return {
    root,
    identity: fileIdentity(root),
    bundle:
      "com.scientfactory.scient.next.dev." +
      NodePath.basename(root)
        .toLowerCase()
        .replaceAll(/[^a-z0-9]+/gu, ""),
  };
}
function grantPath(home, root) {
  return NodePath.join(
    home.root,
    "worktree-grants",
    NodeCrypto.createHash("sha256").update(root).digest("hex") + ".json",
  );
}
function requireGrant(home, binding) {
  const grant = readJsonObject(grantPath(home, binding.root));
  if (
    !grant ||
    grant.revoked ||
    grant.root !== binding.root ||
    grant.bundle !== binding.bundle ||
    grant.identity !== binding.identity ||
    !Number.isSafeInteger(grant.sequence) ||
    typeof grant.id !== "string"
  )
    throw new Error("This worktree needs approval from the identity home.");
  return grant;
}
export async function manageDevTrust({ home, checkout, action, authorize }) {
  const owner = homeCheckout(home);
  if (!owner) throw new Error("Set up the identity home first.");
  const root = realpathOrSelf(checkout);
  if (root === realpathOrSelf(owner)) throw new Error("Choose a candidate, not the identity home.");
  const file = grantPath(home, root);
  if (action === "revoke") {
    writeFileAtomic(file, jsonBytes({ root, revoked: true }));
    return;
  }
  assertHomeCheckoutMatches(home);
  const binding = checkoutBinding(root);
  if (
    action !== "trust" ||
    !(await authorize(owner, {
      action,
      checkout: root,
      key: NodeCrypto.randomBytes(32).toString("base64"),
      source: {},
      target: {},
    }))
  )
    throw new Error("Owner confirmation is required.");
  if (fileIdentity(root) !== binding.identity) throw new Error("Checkout changed during approval.");
  writeFileAtomic(file, jsonBytes({ ...binding, id: NodeCrypto.randomUUID(), sequence: 0 }));
}

function transferRecords(stateDir, targetOnly) {
  const dir = NodePath.join(stateDir, "secrets"),
    records = Object.create(null);
  for (const file of NodeFS.readdirSync(dir)) {
    if (!file.endsWith(".bin")) continue;
    const name = file.slice(0, -4);
    if (name !== VAULT_SENTINEL && !VAULT_RECORD.test(name) && !name.startsWith("custom-model-"))
      continue;
    if (
      targetOnly &&
      name !== VAULT_SENTINEL &&
      name !== ACCOUNTS_STATE &&
      !CONNECTOR_RECORD.test(file)
    )
      continue;
    const bytes = NodeFS.readFileSync(NodePath.join(dir, file));
    if (name === VAULT_SENTINEL) {
      if (bytes[0] !== 2 || bytes.length !== 46)
        throw new Error("Expected a protected development vault.");
      records[name] = bytes.subarray(17).toString("base64");
    } else if (VAULT_RECORD.test(name) && bytes[0] === 1) records[name] = bytes.toString("base64");
    else if (name.startsWith("custom-model-") && bytes[0] === SEALED)
      records[name] = bytes.subarray(1).toString("base64");
  }
  return records;
}
async function protectedTransfer({ home, targetStateDir, action, exchange }) {
  const local = action === "refresh";
  const owner = homeCheckout(home);
  const checkout = local ? owner : NodePath.dirname(NodePath.dirname(targetStateDir));
  if (!owner || !checkout) throw new Error("Missing identity home.");
  const key = NodeCrypto.randomBytes(32);
  const source =
    !local && vaultProtection(home.stateDir) === "helper"
      ? transferRecords(home.stateDir, false)
      : {};
  const grant = local ? undefined : requireGrant(home, checkoutBinding(checkout));
  const session = await exchange(owner, {
    action,
    checkout,
    grant: grant?.id,
    sequence: grant?.sequence,
    key: key.toString("base64"),
    source,
    target: transferRecords(targetStateDir, true),
  });
  try {
    const targetRecords = new Map(
      Object.entries(session.load.target).map(([name, bytes]) => [
        name + ".bin",
        Buffer.from(bytes, "base64"),
      ]),
    );
    vaultDecrypt(key, VAULT_SENTINEL, targetRecords.get("accounts-vault.bin"));
    const state = targetRecords.get("accounts-state.bin");
    const accounts =
      state === undefined
        ? undefined
        : JSON.parse(vaultDecrypt(key, ACCOUNTS_STATE, state).toString("utf8"));
    const target = { key, accounts, sentinel: true, targetRecords };
    const captureOptions = {
      vaultKey: key,
      attempts: 1,
      transfer: (records) => {
        if (
          Object.keys(records).length !== Object.keys(source).length ||
          Object.entries(records).some(([n, v]) => v !== source[n])
        )
          throw new Error("Identity changed. Retry sync.");
        return session.load.source;
      },
    };
    async function stage(changes, args) {
      const pending = [];
      const rows = stageSecrets({
        ...args,
        changes: {
          remove: (path) => changes.remove(path),
          write: (path, bytes) => pending.push({ path, bytes }),
        },
      });
      const records = Object.create(null);
      for (const row of pending) {
        const n = NodePath.basename(row.path, ".bin");
        if (n === VAULT_KEY_FILE || n === VAULT_SENTINEL)
          throw new Error("Refusing to replace a protected vault.");
        if (VAULT_RECORD.test(n) || row.bytes[0] === SEALED) {
          row.name = n;
          row.sealed = row.bytes[0] === SEALED;
          records[n] = row.bytes.subarray(row.sealed ? 1 : 0).toString("base64");
        }
      }
      const result = await session.save(records);
      for (const row of pending) {
        let bytes = row.bytes;
        if (row.name) {
          const blob = Buffer.from(result[row.name], "base64");
          if (blob[0] !== 1 || blob.length !== bytes.length - Number(row.sealed))
            throw new Error("Incomplete protected copy.");
          bytes = row.sealed ? Buffer.concat([Buffer.from([SEALED]), blob]) : blob;
        }
        changes.write(row.path, bytes);
      }
      return rows;
    }
    return {
      target,
      captureOptions,
      stage,
      close: () => {
        key.fill(0);
        session.close();
      },
    };
  } catch (error) {
    session.close();
    key.fill(0);
    throw error;
  }
}

export async function syncProtectedCheckout({
  home,
  checkout,
  exchange,
  installed = resolveInstalledApp(),
}) {
  assertHomeCheckoutMatches(home);
  const binding = checkoutBinding(checkout);
  const targetStateDir = NodePath.join(binding.root, ".scient-next", STATE_SUBDIR);
  const grant = requireGrant(home, binding);
  if (
    isProtectedTarget(targetStateDir, home, installed) ||
    realpathOrSelf(targetStateDir) !== targetStateDir
  )
    throw new Error("Choose a separate candidate.");
  assertPlainTarget(targetStateDir);
  if (processesUsingState(targetStateDir).length)
    throw new Error("Stop the candidate before syncing.");
  const release = lockStateDir(targetStateDir);
  let db;
  try {
    db = new NodeSqlite.DatabaseSync(NodePath.join(targetStateDir, "server-owner.sqlite"));
    if (
      homeGeneration(home) === undefined ||
      [home.stateDir, targetStateDir].some(
        (state) =>
          exists(NodePath.join(state, "secrets", ".accounts-key-move")) ||
          exists(NodePath.join(state, ".move-accounts-request")),
      )
    )
      throw new Error("Finish the pending identity update before syncing.");
    db.exec("BEGIN EXCLUSIVE");
    recoverInterruptedCopy(targetStateDir);
    if (vaultProtection(targetStateDir) !== "helper")
      throw new Error(
        "Open the signed candidate with SCIENT_DEV_IDENTITY=off and move its vault to Keychain before syncing.",
      );
    const marker = readJsonObject(NodePath.join(targetStateDir, DEV_IDENTITY_MARKER));
    if (marker?.grant === grant.id && marker.sequence > grant.sequence)
      throw new Error("Stale development grant.");
    const approved = await protectedTransfer({ home, targetStateDir, action: "sync", exchange });
    try {
      function commit() {
        const latest = requireGrant(home, checkoutBinding(binding.root));
        if (latest.id !== grant.id || latest.sequence !== grant.sequence)
          throw new Error("Development approval changed.");
        writeFileAtomic(
          grantPath(home, binding.root),
          jsonBytes({ ...grant, sequence: grant.sequence + 1 }),
        );
        return { grant: grant.id, sequence: grant.sequence + 1 };
      }
      return await copyIdentity({
        targetStateDir,
        home,
        installed,
        environment: {},
        now: () => new Date(),
        approved: { ...approved, commit },
      });
    } finally {
      approved.close();
    }
  } finally {
    try {
      db?.close();
    } finally {
      release();
    }
  }
}

const flagValue = (flags, name) => {
  const at = flags.indexOf(name);
  return at >= 0 ? flags[at + 1] : undefined;
};

const isMain = process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  const [command, ...flags] = process.argv.slice(2);
  const repoRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
  const run = async () => {
    if (["trust", "revoke", "sync"].includes(command)) {
      const home = resolveDevIdentityHome();
      if (flags.length !== 1 || !homeCheckout(home) || !sameFile(repoRoot, homeCheckout(home)))
        throw new Error(
          "Run pnpm dev:identity trust|sync|revoke <checkout> in the registered identity home.",
        );
      const { developmentTransfer } = await import("./dev-identity-transfer.mjs");
      const checkout = NodePath.resolve(flags[0]);
      if (command === "sync") {
        const result = await syncProtectedCheckout({
          home,
          checkout,
          exchange: developmentTransfer,
        });
        if (result.status !== "imported") throw new Error(describeImport(result));
        console.log(describeImport(result));
      } else {
        await manageDevTrust({ home, checkout, action: command, authorize: developmentTransfer });
        console.log(
          command === "trust"
            ? "Approved for protected sync."
            : "Future copies stopped. Existing local data was kept.",
        );
      }
      return;
    }
    if (
      command === "refresh" &&
      flags.some((flag) => !["--apply", "--replace-preferences"].includes(flag))
    ) {
      throw new Error("Usage: pnpm dev:identity refresh [--apply] [--replace-preferences]");
    }
    if (command === "refresh" && !flags.includes("--apply")) {
      const home = resolveDevIdentityHome();
      const installed = resolveInstalledApp();
      const marker = readJsonObject(NodePath.join(home.stateDir, DEV_IDENTITY_MARKER));
      const settings = readJsonObject(NodePath.join(installed.stateDir, "settings.json"));
      const client = readClientSettings(installed.stateDir);
      console.log("Last import:", marker?.seededAt ?? "never");
      if (!marker?.preferences)
        console.log(
          "No preference history. Existing settings stay local unless you add --replace-preferences.",
        );
      if (flags.includes("--replace-preferences"))
        console.log("Matching preferences and profile details will be overwritten.");
      const providers = Object.keys(settings?.providerInstances ?? {}).length;
      const profiles = browserProfileIds(client).length;
      console.log(
        `Installed Scient has ${providers} configured provider${providers === 1 ? "" : "s"} and ${profiles} named browser profile${profiles === 1 ? "" : "s"}.`,
      );
      console.log(
        "Refresh replaces shared providers, models, connectors and matching saved credentials. Existing web sessions stay. Stop the identity app and run pnpm dev:identity refresh --apply to import.",
      );
      return;
    }
    if (command === "seed" || command === "refresh") {
      const { transferInstalledRecords, developmentTransfer } =
        await import("./dev-identity-transfer.mjs");
      const report = await seedDevIdentityHome({
        transfer: transferInstalledRecords,
        exchange: developmentTransfer,
        // An installed website session must be refreshed deliberately inside the app.
        // Never present Node as the requester for a browser Safe Storage key.
        readKeychain: async () => null,
        force: flags.includes("--force"),
        refresh: command === "refresh",
        replacePreferences: flags.includes("--replace-preferences"),
      });
      console.log(
        `Seeded the dev identity home from the installed app: ${String(report.secrets)} saved secrets, settings, connectors and website sign-ins for ${String(report.websiteProfiles)} browser profiles.`,
      );
      for (const item of report.skipped) console.log(`Not copied: ${item}.`);
      return;
    }
    if (command === "setup") {
      const checkout = NodePath.resolve(
        flagValue(flags, "--checkout") ?? NodePath.join(NodeOS.homedir(), HOME_CHECKOUT_NAME),
      );
      setupHomeCheckout({ repoRoot, checkout, ref: flagValue(flags, "--ref") ?? "origin/main" });
      console.log(
        `Identity home checkout ready at ${checkout}. Start it with: cd ${checkout} && pnpm install && pnpm dev:app:start`,
      );
      return;
    }
    if (["status", "check", "update", "rollback"].includes(command)) {
      const { runMaintenance } = await import("./lib/dev-identity-maintenance.mjs");
      console.log(runMaintenance(command, flags, { candidateCheckout: repoRoot }));
      return;
    }
    throw new Error(
      "Usage: pnpm dev:identity setup [--checkout <path>] [--ref <commit>] | seed [--force] | refresh [--apply] [--replace-preferences] | status | check | update [--apply] | rollback [--apply]",
    );
  };
  run().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
