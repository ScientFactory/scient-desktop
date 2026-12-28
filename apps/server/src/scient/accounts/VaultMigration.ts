// oxlint-disable effecttsgo/node-builtin-import -- Local startup transaction under the exclusive server ownership lock.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import type { AccountsError } from "@t3tools/contracts/scient/accounts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Option from "effect/Option";
import { ServerConfig } from "../../config.ts";
import {
  decryptBlob,
  encryptBlob,
  helperAccount,
  standardMacKeychain,
  moveJournal as journal,
  movePending,
} from "./AccountVault.ts";
import {
  bundledMacVault,
  keychainFailures,
  type OpenMacVault,
  type VaultCipher,
} from "./MacVault.ts";

const check = "accounts-vault.bin";
const fileKey = "accounts-master-key.bin";
// A service-authenticated check, never a copy of the standard Keychain key.
const priorCheck = ".standard-keychain-check";

const encodeManifest = (entries: Map<string, string>) =>
  Buffer.from(JSON.stringify(Object.fromEntries(entries)));
const digest = (bytes: Uint8Array) => NodeCrypto.createHash("sha256").update(bytes).digest("hex");
const fail = (): never => {
  throw new Error("Could not safely finish the Scient Accounts Keychain move.");
};
const read = (file: string) => {
  const stat = NodeFS.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) fail();
  return NodeFS.readFileSync(file);
};
function sync(dir: string) {
  const fd = NodeFS.openSync(dir, "r");
  try {
    NodeFS.fsyncSync(fd);
  } finally {
    NodeFS.closeSync(fd);
  }
}
function create(file: string, bytes: Uint8Array) {
  NodeFS.writeFileSync(file, bytes, { flag: "wx", mode: 0o600, flush: true });
}
function clean(dir: string) {
  const staged = NodePath.join(dir, journal);
  // Retire the journal atomically before discarding it. A crash during cleanup is harmless.
  const retired = staged + "-done";
  NodeFS.renameSync(staged, retired);
  sync(dir);
  NodeFS.rmSync(retired, { recursive: true, force: true });
}
export { movePending };
type Step = (name: string) => void;
export function recoverMove(dir: string, step: Step = () => {}) {
  const staged = NodePath.join(dir, journal);
  if (NodeFS.existsSync(staged + "-done"))
    NodeFS.rmSync(staged + "-done", { recursive: true, force: true });
  if (!movePending(dir)) return;
  if (!NodeFS.lstatSync(dir).isDirectory() || !NodeFS.lstatSync(staged).isDirectory()) fail();
  const current = read(NodePath.join(dir, check));
  if (current[0] === 0 || current[0] === 1) {
    clean(dir);
    return;
  }
  if (current[0] !== 2) fail();
  // A return to standard Keychain commits the entire staged directory first.
  // Publish its legacy marker LAST: older readers do not understand this journal.
  const reverse = NodePath.join(staged, "restore");
  const restoring = NodeFS.existsSync(reverse);
  if (restoring && read(reverse).toString() !== digest(current)) fail();
  const nextCheck = NodePath.join(staged, check);
  const next = restoring ? read(nextCheck) : current;
  if (restoring && (next[0] !== 1 || next.length !== 30)) fail();
  const manifest: unknown = JSON.parse(read(NodePath.join(staged, "manifest")).toString());
  if (
    !manifest ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    Reflect.get(manifest, check) !== digest(next)
  )
    return fail();
  for (const [file, hash] of Object.entries(manifest)) {
    if (file === check) continue;
    if (
      (file !== priorCheck && !/^[^/\\\0]+\.bin$/u.test(file)) ||
      file === fileKey ||
      typeof hash !== "string"
    )
      fail();
    const src = NodePath.join(staged, file),
      dst = NodePath.join(dir, file);
    if (NodeFS.existsSync(src)) {
      if (digest(read(src)) !== hash) fail();
      NodeFS.renameSync(src, dst);
      step("publish");
    } else if (digest(read(dst)) !== hash) fail();
  }
  sync(dir);
  if (restoring) {
    NodeFS.renameSync(nextCheck, NodePath.join(dir, check));
  } else {
    NodeFS.rmSync(NodePath.join(dir, fileKey), { force: true });
  }
  sync(dir);
  step("retired-key");
  clean(dir);
}
const protectedName =
  /^(?:accounts-(?:state$|activity$|removed$|value-|model-escrow-v1-)|connector-[0-9a-f-]{36}$)/u;
const sealedName = /^(?:custom-model-|secret-request-[a-f0-9]{32}$)/u;
export const migrateVault = Effect.fn("Accounts.migrateVault")(function* (
  state: string,
  source: Redacted.Redacted<Uint8Array>,
  open: OpenMacVault,
  step: Step = () => {},
) {
  const dir = NodePath.join(state, "secrets"),
    staged = NodePath.join(dir, journal);
  const before = read(NodePath.join(dir, check));
  if (
    !NodeFS.lstatSync(dir).isDirectory() ||
    before.length !== 30 ||
    !(before[0] === 0 || before[0] === 1)
  )
    return fail();
  yield* decryptBlob(source, "accounts-vault", before.subarray(1));
  // A partially completed standard move can leave its file key behind.
  // Never have native migration delete a different vault's key.
  const previous = NodePath.join(dir, fileKey);
  if (
    NodeFS.lstatSync(previous, { throwIfNoEntry: false }) &&
    !read(previous).equals(Redacted.value(source))
  )
    return fail();
  const generation = NodeCrypto.randomBytes(16);
  const target = yield* open(helperAccount(state, generation), true, false, true);
  NodeFS.mkdirSync(staged, { mode: 0o700 });
  sync(dir);
  step("journal");
  const entries = yield* stageRecords(
    dir,
    staged,
    (name, data) => decryptBlob(source, name, data).pipe(Effect.option),
    target,
    step,
  );
  // An interrupted file-to-standard move may already have stored this key.
  const proof = yield* target.encrypt(priorCheck, Redacted.make(before.subarray(1)));
  create(NodePath.join(staged, priorCheck), proof);
  entries.set(priorCheck, digest(proof));
  const sentinel = yield* target.encrypt("accounts-vault", Redacted.make(new Uint8Array()));
  if (!target.probe || sentinel.length !== 29) return fail();
  yield* target.probe(sentinel);
  const updated = Buffer.concat([Buffer.from([2]), generation, sentinel]);
  prepareCommit(dir, staged, entries, before, updated);
  step("ready");
  NodeFS.renameSync(NodePath.join(staged, check), NodePath.join(dir, check));
  sync(dir);
  step("commit");
  recoverMove(dir, step);
});

const stageRecords = Effect.fn("Accounts.stageRecords")(function* (
  dir: string,
  staged: string,
  decrypt: (
    name: string,
    data: Uint8Array,
  ) => Effect.Effect<Option.Option<Redacted.Redacted<Uint8Array>>, AccountsError>,
  target: VaultCipher,
  step: Step,
) {
  const entries = new Map<string, string>();
  for (const file of NodeFS.readdirSync(dir).sort()) {
    if (file === check || file === fileKey || !file.endsWith(".bin")) continue;
    const name = file.slice(0, -4);
    const data = read(NodePath.join(dir, file));
    const sealed = data[0] === 255;
    const blob = sealed ? data.subarray(1) : data;
    // Authenticate every candidate using its name. Never silently skip a damaged known record.
    const decrypted = yield* decrypt(name, blob);
    if (Option.isNone(decrypted)) {
      if (
        (protectedName.test(name) && (!name.startsWith("connector-") || data[0] === 1)) ||
        (sealed && sealedName.test(name))
      )
        fail();
      continue;
    }
    const encrypted = yield* target.encrypt(name, decrypted.value);
    const next = sealed ? Buffer.concat([Buffer.from([255]), encrypted]) : Buffer.from(encrypted);
    const out = NodePath.join(staged, file);
    create(out, next);
    const saved = read(out);
    const verified = yield* target.decrypt(name, saved.subarray(sealed ? 1 : 0));
    if (
      !saved.equals(next) ||
      !Buffer.from(Redacted.value(verified)).equals(Redacted.value(decrypted.value))
    )
      fail();
    entries.set(file, digest(saved));
    step("stage");
  }
  return entries;
});

function prepareCommit(
  dir: string,
  staged: string,
  entries: Map<string, string>,
  before: Buffer,
  updated: Buffer,
) {
  create(NodePath.join(staged, check), updated);
  entries.set(check, digest(updated));
  create(NodePath.join(staged, "manifest"), encodeManifest(entries));
  sync(staged);
  if (
    !read(NodePath.join(dir, check)).equals(before) ||
    !read(NodePath.join(staged, check)).equals(updated)
  )
    fail();
}

const restoreCompatibility = Effect.fn("Accounts.restoreCompatibility")(function* (
  state: string,
  before: Buffer,
  open: OpenMacVault,
  readLegacy: typeof standardMacKeychain.read,
  writeLegacy: typeof standardMacKeychain.write,
  step: Step,
) {
  const dir = NodePath.join(state, "secrets");
  if (
    before.length !== 46 ||
    !NodeFS.lstatSync(dir).isDirectory() ||
    NodeFS.lstatSync(NodePath.join(dir, fileKey), { throwIfNoEntry: false })
  )
    return fail();
  const source = yield* open(helperAccount(state, before.subarray(1, 17)), false, false, true);
  yield* source.decrypt("accounts-vault", before.subarray(17));
  const account = digest(Buffer.from(state));
  const existing = yield* readLegacy(account);
  const proofPath = NodePath.join(dir, priorCheck);
  const pendingProof = proofPath + "-pending";
  const key = Redacted.make(
    existing === null
      ? NodeCrypto.randomBytes(32)
      : Buffer.from(Redacted.value(existing), "base64"),
  );
  if (Redacted.value(key).length !== 32) return fail();
  if (existing !== null) {
    // Older versions can re-upgrade the vault without replacing a previous
    // generation's proof. Transport failures are never a reason to skip it.
    let verified = false;
    let mismatch = false;
    for (const path of [proofPath, pendingProof]) {
      if (!NodeFS.lstatSync(path, { throwIfNoEntry: false })) continue;
      const proof = yield* source.decrypt(priorCheck, read(path)).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error === keychainFailures.invalid,
          () => Effect.succeedNone,
        ),
      );
      if (Option.isNone(proof)) continue;
      if (
        yield* Effect.isSuccess(decryptBlob(key, "accounts-vault", Redacted.value(proof.value)))
      ) {
        verified = true;
        break;
      }
      mismatch = true;
    }
    if (!verified) {
      if (mismatch) return fail();
      // Earlier releases left the standard item without a check. Never overwrite
      // a backup's key or silently assume the owner trusts it for current records.
      if (!source.confirmLegacyReuse) return fail();
      yield* source.confirmLegacyReuse;
    }
  }
  const sentinel = yield* encryptBlob(key, "accounts-vault", Redacted.make(new Uint8Array()));
  if (existing === null) {
    // Preserve the previous proof if a competing create wins or macOS refuses.
    const proof = yield* source.encrypt(priorCheck, Redacted.make(sentinel));
    const temp = pendingProof + "-" + NodeCrypto.randomUUID();
    create(temp, proof);
    NodeFS.renameSync(temp, pendingProof);
    sync(dir);
    yield* writeLegacy(account, Redacted.make(Redacted.value(key).toString("base64")));
    step("created-item");
    NodeFS.renameSync(pendingProof, proofPath);
    sync(dir);
  }
  // Until the single directory rename, recovery can discard all staged data.
  const staged = NodePath.join(dir, journal + "-done");
  NodeFS.mkdirSync(staged, { mode: 0o700 });
  create(NodePath.join(staged, "restore"), Buffer.from(digest(before)));
  const entries = yield* stageRecords(
    dir,
    staged,
    (name, data) =>
      source.decrypt(name, data).pipe(
        Effect.asSome,
        Effect.catchIf(
          (error) => error === keychainFailures.invalid,
          () => Effect.succeedNone,
        ),
      ),
    {
      encrypt: (name, data) => encryptBlob(key, name, data),
      decrypt: (name, data) => decryptBlob(key, name, data),
    },
    step,
  );
  const verified = yield* readLegacy(account);
  if (!verified || Redacted.value(verified) !== Redacted.value(key).toString("base64"))
    return fail();
  prepareCommit(dir, staged, entries, before, Buffer.from([1, ...sentinel]));
  step("ready");
  NodeFS.renameSync(staged, NodePath.join(dir, journal));
  sync(dir);
  step("commit");
  recoverMove(dir, step);
});

const runMoveAtStart = Effect.fn("Accounts.finishVaultMoveAtStart")(function* (
  helper: typeof bundledMacVault,
  readLegacy: typeof standardMacKeychain.read,
  writeLegacy: typeof standardMacKeychain.write,
  step: Step,
) {
  const config = yield* ServerConfig;
  const dir = config.secretsDir;
  if (!NodeFS.existsSync(dir)) return;
  recoverMove(dir);
  if (config.mode !== "desktop" || config.desktopBackgroundRunning === undefined) return;
  const request = NodePath.join(config.stateDir, ".move-accounts-request");
  const result = NodePath.join(config.stateDir, ".move-accounts-failed");
  if (!NodeFS.lstatSync(request, { throwIfNoEntry: false })) {
    // A failed attempt is reported for one launch only.
    if (NodeFS.existsSync(result)) NodeFS.unlinkSync(result);
    return;
  }
  const intent = yield* Effect.try({
    try: () => {
      const value = read(request).toString();
      NodeFS.unlinkSync(request);
      return value;
    },
    catch: () => "unreadable" as const,
  }).pipe(Effect.option);
  if (Option.isNone(intent)) {
    // Free the exclusive request path without following links or deleting unknown contents.
    NodeFS.renameSync(request, request + ".invalid-" + NodeCrypto.randomUUID());
    if (!NodeFS.existsSync(result)) create(result, new Uint8Array());
    return;
  }
  const [expires, fingerprint, direction] = intent.value.split(" ");
  const restoring = direction === "standard";
  const move = Effect.gen(function* () {
    const marker = read(NodePath.join(dir, check));
    const ttl = Number(expires) - (yield* Clock.currentTimeMillis);
    if (
      !(ttl > 0 && ttl <= 120000) ||
      digest(marker) !== fingerprint ||
      (marker[0] === 2) !== restoring
    )
      return fail();
    const open = yield* helper;
    if (!open) return fail();
    if (restoring) {
      if (
        config.devUrl !== undefined &&
        (NodeFS.existsSync(NodePath.join(config.stateDir, "dev-identity.json")) ||
          NodeFS.existsSync(NodePath.join(config.stateDir, "..", "dev-identity-home.json")))
      )
        return fail();
      return yield* restoreCompatibility(
        config.stateDir,
        marker,
        open,
        readLegacy,
        writeLegacy,
        step,
      );
    }
    let source: Uint8Array;
    if (marker[0] === 0) source = read(NodePath.join(dir, fileKey));
    else if (marker[0] === 1) {
      const key = yield* readLegacy(digest(Buffer.from(config.stateDir)));
      if (!key) return fail();
      source = Buffer.from(Redacted.value(key), "base64");
    } else return fail();
    yield* migrateVault(config.stateDir, Redacted.make(source), open);
  });
  const outcome = yield* Effect.exit(move);
  if (outcome._tag === "Failure") {
    recoverMove(dir);
    if (read(NodePath.join(dir, check))[0] !== (restoring ? 1 : 2)) {
      if (!NodeFS.existsSync(result)) create(result, new Uint8Array());
      return;
    }
  }
  NodeFS.rmSync(result, { force: true });
});

export const finishVaultMoveAtStart = (
  helper: typeof bundledMacVault = bundledMacVault,
  readLegacy: typeof standardMacKeychain.read = standardMacKeychain.read,
  writeLegacy: typeof standardMacKeychain.write = standardMacKeychain.write,
  step: Step = () => {},
) =>
  runMoveAtStart(helper, readLegacy, writeLegacy, step).pipe(
    Effect.catchDefect(() =>
      Effect.logWarning(
        "Accounts migration could not finish. Any pending vault will remain closed until recovery succeeds.",
      ),
    ),
  );
