// oxlint-disable effecttsgo/node-builtin-import -- Local startup transaction under the exclusive server ownership lock.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeCrypto from "node:crypto";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import * as Option from "effect/Option";
import { ServerConfig } from "../../config.ts";
import {
  decryptBlob,
  detailReplicaFor,
  helperAccount,
  nativeKeychain,
  moveJournal as journal,
  movePending,
} from "./AccountVault.ts";
import { bundledMacVault, type OpenMacVault } from "./MacVault.ts";

const check = "accounts-vault.bin";
const fileKey = "accounts-master-key.bin";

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
  // After the sentinel rename, complete publication even without Keychain access.
  const manifest: unknown = JSON.parse(read(NodePath.join(staged, "manifest")).toString());
  if (
    !manifest ||
    typeof manifest !== "object" ||
    Array.isArray(manifest) ||
    Reflect.get(manifest, check) !== digest(current)
  )
    return fail();
  for (const [file, hash] of Object.entries(manifest)) {
    if (file === check) continue;
    if (!/^[^/\\\0]+\.bin$/u.test(file) || file === fileKey || typeof hash !== "string") fail();
    const src = NodePath.join(staged, file),
      dst = NodePath.join(dir, file);
    if (NodeFS.existsSync(src)) {
      if (digest(read(src)) !== hash) fail();
      NodeFS.renameSync(src, dst);
      step("publish");
    } else if (digest(read(dst)) !== hash) fail();
  }
  sync(dir);
  NodeFS.rmSync(NodePath.join(dir, fileKey), { force: true });
  sync(dir);
  step("retired-key");
  clean(dir);
}
const protectedName =
  /^(?:personal-details-v1$|personal-details-v2-|accounts-(?:state$|activity$|removed$|value-|model-escrow-v1-)|connector-[0-9a-f-]{36}$)/u;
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
  const entries = new Map<string, string>();
  for (const file of NodeFS.readdirSync(dir).sort()) {
    if (file === check || file === fileKey || !file.endsWith(".bin")) continue;
    const name = file.slice(0, -4);
    const data = read(NodePath.join(dir, file));
    const sealed = !name.startsWith("personal-details-") && data[0] === 255;
    const blob = sealed ? data.subarray(1) : data;
    // Authenticate every candidate using its name. Never silently skip a damaged known record.
    let decrypted = yield* decryptBlob(source, name, blob).pipe(Effect.option);
    if (Option.isNone(decrypted)) {
      // The source sentinel is already verified. Stage a fresh copy under
      // the damaged name and verify it like any other record before commit.
      const peer = detailReplicaFor(name);
      if (peer) {
        const path = NodePath.join(dir, peer + ".bin");
        if (NodeFS.lstatSync(path, { throwIfNoEntry: false }))
          decrypted = yield* decryptBlob(source, peer, read(path)).pipe(Effect.option);
      } else if (name === "personal-details-v2-pending") {
        // This contains orphan cleanup refs only, never values or grants.
        decrypted = Option.some(Redacted.make(new TextEncoder().encode("[]")));
      }
    }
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
  const sentinel = yield* target.encrypt("accounts-vault", Redacted.make(new Uint8Array()));
  if (!target.probe || sentinel.length !== 29) return fail();
  yield* target.probe(sentinel);
  const updated = Buffer.concat([Buffer.from([2]), generation, sentinel]);
  create(NodePath.join(staged, check), updated);
  entries.set(check, digest(updated));
  create(NodePath.join(staged, "manifest"), encodeManifest(entries));
  sync(staged);
  if (
    !read(NodePath.join(dir, check)).equals(before) ||
    !read(NodePath.join(staged, check)).equals(updated)
  )
    fail();
  step("ready");
  NodeFS.renameSync(NodePath.join(staged, check), NodePath.join(dir, check));
  sync(dir);
  step("commit");
  recoverMove(dir, step);
});

const runMoveAtStart = Effect.fn("Accounts.finishVaultMoveAtStart")(function* (
  helper: typeof bundledMacVault,
  readLegacy: typeof nativeKeychain.read,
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
  const move = Effect.gen(function* () {
    const marker = read(NodePath.join(dir, check));
    const [expires, fingerprint] = intent.value.split(" ");
    const ttl = Number(expires) - (yield* Clock.currentTimeMillis);
    if (!(ttl > 0 && ttl <= 120000) || digest(marker) !== fingerprint || marker[0] === 2)
      return fail();
    const open = yield* helper;
    if (!open) return fail();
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
    if (read(NodePath.join(dir, check))[0] !== 2) {
      if (!NodeFS.existsSync(result)) create(result, new Uint8Array());
      return;
    }
  }
  NodeFS.rmSync(result, { force: true });
});

export const finishVaultMoveAtStart = (
  helper: typeof bundledMacVault = bundledMacVault,
  readLegacy: typeof nativeKeychain.read = nativeKeychain.read,
) =>
  runMoveAtStart(helper, readLegacy).pipe(
    Effect.catchDefect(() =>
      Effect.logWarning(
        "Accounts migration could not finish. Any pending vault will remain closed until recovery succeeds.",
      ),
    ),
  );
