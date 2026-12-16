// Maintenance runs from a separate checkout. The registered checkout can
// change underneath it, including a rollback to a build without these commands.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";
import {
  acquireHomeLock,
  assertHomeLayout,
  checkoutProtocol,
  DEV_IDENTITY_MARKER,
  DEV_IDENTITY_PROTOCOL,
  homeAppIsRunning,
  homeCheckout,
  identityProtocol,
  maintenanceMarker,
  resolveDevIdentityHome,
  resolveInstalledApp,
  vaultProtection,
} from "../dev-identity.mjs";

const exists = (path) => NodeFS.lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const json = (path) => JSON.parse(NodeFS.readFileSync(path, "utf8"));
const hasGrants = (home) => exists(NodePath.join(home.root, "worktree-grants"));
const pointer = (home) => NodePath.join(home.root, "identity-backup.json");
const writeRecord = (path, value) => {
  const tmp = path + "." + NodeCrypto.randomUUID();
  NodeFS.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: "wx" });
  NodeFS.renameSync(tmp, path);
};

function git(root, ...args) {
  return NodeChildProcess.execFileSync("git", ["--no-optional-locks", "-C", root, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
    timeout: args[0] === "checkout" ? 120000 : 10000,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 32 * 1024 * 1024,
  }).trimEnd();
}

function revisions(checkout) {
  const current = git(checkout, "rev-parse", "--verify", "HEAD");
  const target = git(checkout, "rev-parse", "--verify", "refs/remotes/origin/main^{commit}");
  const protocol = checkoutProtocol(checkout);
  const next = identityProtocol(git(checkout, "show", target + ":scripts/dev-identity.mjs"));
  return { current, target, protocol, next };
}

// No fetch, state database, account store or Keychain access on periodic checks.
export function checkIdentityVersion(home, { protocolOnly = false } = {}) {
  const checkout = homeCheckout(home);
  if (!checkout) return undefined;
  if (exists(maintenanceMarker(home)))
    return "Identity rollback pending. Run pnpm dev:identity rollback --apply.";
  let versions;
  try {
    versions = revisions(checkout);
  } catch {
    return "Could not read checkout revisions. Check the registration with pnpm dev:identity status and fetch origin main.";
  }
  const { current, target, protocol, next } = versions;
  if ((protocolOnly || current === target) && protocol === next && next === DEV_IDENTITY_PROTOCOL)
    return undefined;
  return `Identity home ${current.slice(0, 12)} (protocol ${protocol ?? "unknown"}), local origin/main ${target.slice(0, 12)} (protocol ${next ?? "unknown"}). Review pnpm dev:identity update from an updated checkout.`;
}

function migration(state) {
  const file = NodePath.join(state, "statev2.sqlite");
  if (!exists(file)) return "no database";
  // Even a read-only SQLite connection can create WAL and shared memory files.
  // An immutable reader sees only the main file, so do not report a stale head.
  const unsettled = () =>
    exists(file + "-journal") ||
    NodeFS.statSync(file + "-wal", { throwIfNoEntry: false })?.size > 0;
  if (unsettled()) return "unknown (pending database writes)";
  let db;
  try {
    db = new NodeSqlite.DatabaseSync(NodeURL.pathToFileURL(file).href + "?immutable=1", {
      readOnly: true,
    });
    const latest =
      db.prepare("SELECT max(migration_id) AS id FROM effect_sql_migrations").get()?.id ?? "empty";
    return unsettled() ? "unknown" : latest;
  } catch {
    return "unknown";
  } finally {
    db?.close();
  }
}

function status(home, checkout, candidateCheckout) {
  const marker = NodePath.join(home.stateDir, DEV_IDENTITY_MARKER);
  const last = exists(marker) ? json(marker).seededAt : undefined;
  const protection = vaultProtection(home.stateDir);
  const mode =
    checkoutProtocol(checkout) !== DEV_IDENTITY_PROTOCOL
      ? "paused (protocol mismatch)"
      : hasGrants(home) || protection === "helper"
        ? "protected (manual sync)"
        : protection === "file" || protection === "none"
          ? "automatic"
          : "unavailable";
  const lines = [`Identity home ${checkout}`, `Command protocol ${DEV_IDENTITY_PROTOCOL}`];
  try {
    const { current, target, protocol, next } = revisions(checkout);
    lines.push(
      `Checkout ${current} (protocol ${protocol ?? "unknown"})`,
      `Local origin/main ${target} (protocol ${next ?? "unknown"})`,
      protocol === DEV_IDENTITY_PROTOCOL
        ? "Home protocol matches this command."
        : "Home protocol mismatch. Review the code update before refresh.",
    );
  } catch {
    lines.push("Could not read checkout revisions. Check the registration and fetch origin main.");
  }
  lines.push(
    `Database migration ${migration(home.stateDir)} · vault ${protection} · candidate copies ${mode}`,
    `Last installed import ${last ?? "never"}`,
  );
  if (candidateCheckout && candidateCheckout !== checkout) {
    const candidateMarker = NodePath.join(
      candidateCheckout,
      ".scient-next",
      NodePath.basename(home.stateDir),
      DEV_IDENTITY_MARKER,
    );
    if (exists(candidateMarker)) {
      const candidate = json(candidateMarker);
      if (candidate.status === "imported" && candidate.home === home.root) {
        lines.push(`Last sync into this checkout ${candidate.importedAt ?? "unknown"}`);
      }
    }
  }
  if (exists(pointer(home))) lines.push(`Last recovery point ${json(pointer(home)).id}`);
  if (exists(maintenanceMarker(home)))
    lines.push("Rollback interrupted. Resume with pnpm dev:identity rollback --apply.");
  return lines.join("\n");
}

// Local IPC endpoints can outlive the stopped process. There are no bytes to
// restore. Use the same exclusion in both passes and the copy.
const transient = (stat) => stat.isSocket() || stat.isFIFO();

// Hash files incrementally, including SQLite sidecars. Never follow a profile
// link into another directory.
function fingerprint(root) {
  const hash = NodeCrypto.createHash("sha256");
  const buffer = Buffer.alloc(256 * 1024);
  function visit(path) {
    const st = NodeFS.lstatSync(path);
    if (transient(st)) return;
    hash.update(JSON.stringify([NodePath.relative(root, path), st.mode]));
    if (st.isDirectory()) {
      for (const name of NodeFS.readdirSync(path).sort()) visit(NodePath.join(path, name));
    } else if (st.isSymbolicLink()) {
      hash.update(JSON.stringify(NodeFS.readlinkSync(path)));
    } else if (st.isFile()) {
      hash.update(String(st.size) + "\n");
      const fd = NodeFS.openSync(path, "r");
      try {
        for (;;) {
          const n = NodeFS.readSync(fd, buffer);
          if (!n) break;
          hash.update(buffer.subarray(0, n));
        }
      } finally {
        NodeFS.closeSync(fd);
      }
    } else
      throw new Error("Unexpected special file in identity state. Check that the home is stopped.");
  }
  visit(root);
  return hash.digest("hex");
}

function requireCheckout(home, checkout) {
  if (
    NodePath.basename(checkout) !== "scient-desktop-identity" ||
    !NodeFS.lstatSync(NodePath.join(checkout, ".git")).isFile() ||
    NodeFS.realpathSync(git(checkout, "rev-parse", "--show-toplevel")) !==
      NodeFS.realpathSync(checkout) ||
    !NodeFS.lstatSync(NodePath.join(checkout, ".scient-next")).isSymbolicLink() ||
    NodeFS.realpathSync(NodePath.join(checkout, ".scient-next")) !==
      NodeFS.realpathSync(home.root) ||
    git(checkout, "branch", "--show-current") !== ""
  ) {
    throw new Error("Expected the registered detached identity worktree and its home link.");
  }
  // Untracked runtime downloads are common. Git refuses collisions, including ignored paths.
  if (
    git(checkout, "status", "--porcelain", "-uno") ||
    /^(?:[a-z]|S) /mu.test(git(checkout, "ls-files", "-v"))
  ) {
    throw new Error(
      "The identity checkout has local edits or hidden index entries. Preserve them first.",
    );
  }
}

function switchCode(checkout, oid) {
  try {
    git(checkout, "checkout", "--detach", "--no-overwrite-ignore", oid);
  } catch (error) {
    if (error.stderr?.trim())
      throw new Error(`Identity checkout failed. ${error.stderr.trim()}`, { cause: error });
    throw error;
  }
  if (git(checkout, "rev-parse", "HEAD") !== oid)
    throw new Error("Checkout did not reach the expected commit.");
}

function requireIdle(home, installed, isRunning) {
  assertHomeLayout(home, installed);
  if (isRunning(home))
    throw new Error("Stop the registered identity app before applying maintenance.");
  if (
    ["dev-identity-journal.json", "secrets/.accounts-key-move", ".move-accounts-request"].some(
      (name) => exists(NodePath.join(home.stateDir, name)),
    )
  ) {
    throw new Error("Finish the pending identity copy or vault move first.");
  }
}

function update(home, checkout, apply, ready) {
  const { current, target, protocol, next } = revisions(checkout);
  if (next !== DEV_IDENTITY_PROTOCOL || !protocol || protocol > next)
    throw new Error("Unsupported identity protocol. Use an updated maintenance checkout.");
  if (current === target) return `Identity home already at local origin/main ${target}.`;
  if (git(checkout, "merge-base", current, target) !== current)
    throw new Error("Update requires a fast-forward to origin/main.");
  const plan = `Update ${current} (protocol ${protocol}) to local origin/main ${target} (protocol ${next}).`;
  if (!apply)
    return (
      plan +
      "\nStop the home. Run pnpm dev:identity update --apply to back up state and change code only."
    );
  const protection = vaultProtection(home.stateDir);
  if (protection === "unreadable")
    throw new Error("Cannot determine vault format. Update stopped.");
  const folder = NodeFS.mkdtempSync(NodePath.join(home.root, "identity-backup-"));
  let published = false;
  try {
    const saved = NodePath.join(folder, "saved");
    const digest = fingerprint(home.stateDir);
    NodeFS.cpSync(home.stateDir, saved, {
      recursive: true,
      filter: (source) => !transient(NodeFS.lstatSync(source)),
      verbatimSymlinks: true,
      mode: NodeFS.constants.COPYFILE_FICLONE,
    });
    if (fingerprint(saved) !== digest || fingerprint(home.stateDir) !== digest)
      throw new Error("Backup verification failed. Code unchanged.");
    const record = {
      id: NodePath.basename(folder),
      checkout,
      current,
      target,
      digest,
      savedDirectory: directoryId(saved),
      protection,
      grants: hasGrants(home),
    };
    writeRecord(NodePath.join(folder, "record.json"), record);
    ready();
    if (git(checkout, "rev-parse", "HEAD") !== current)
      throw new Error("Identity checkout changed while backing up.");
    // Publish the recovery point before Git can change the code.
    const previous = exists(pointer(home)) ? json(pointer(home)) : undefined;
    writeRecord(pointer(home), record);
    published = true;
    try {
      switchCode(checkout, target);
    } catch (error) {
      if (git(checkout, "rev-parse", "HEAD") === current) {
        if (previous) writeRecord(pointer(home), previous);
        else NodeFS.unlinkSync(pointer(home));
        published = false;
      }
      throw error;
    }
  } finally {
    if (!published) NodeFS.rmSync(folder, { recursive: true, force: true });
  }
  return (
    plan +
    `\nVerified backup ${folder}. Run pnpm install --frozen-lockfile and pnpm dev:app:start in ${checkout}. To revert, stop it and run pnpm dev:identity rollback --apply here.`
  );
}

function directoryId(path) {
  const stat = NodeFS.lstatSync(path, { bigint: true });
  if (!stat.isDirectory()) throw new Error("Expected a recovery directory.");
  return `${stat.dev}:${stat.ino}`;
}

// Only the latest update can be rolled back. Keep the displaced state, including
// edits since the update. A receipt makes each rename resumable after interruption.
function rollback(home, checkout, apply, ready) {
  const marker = maintenanceMarker(home);
  const pending = exists(marker);
  const receipt = pending ? marker : pointer(home);
  if (!exists(receipt)) throw new Error("No identity update to roll back.");
  const record = json(receipt);
  const { id, current, target, digest, protection } = record;
  if (
    !/^identity-backup-[a-zA-Z0-9]{6}$/u.test(id) ||
    record.checkout !== checkout ||
    ![current, target].every((value) => /^[a-f0-9]{40}$/u.test(value)) ||
    (pending && exists(pointer(home)))
  )
    throw new Error("Invalid identity recovery record.");
  const folder = NodePath.join(home.root, id);
  const saved = NodePath.join(folder, "saved");
  const displaced = NodePath.join(folder, "after-update");
  if (
    !NodeFS.lstatSync(folder).isDirectory() ||
    JSON.stringify(json(NodePath.join(folder, "record.json"))) !== JSON.stringify(record)
  )
    throw new Error("Recovery point does not match this home.");
  const head = git(checkout, "rev-parse", "HEAD");
  if (head !== target && !(pending && head === current))
    throw new Error("Identity checkout has moved since this update.");
  const plan = `Restore ${current} and its state from ${folder}. More recent state will stay in ${displaced}.`;
  if (!apply)
    return plan + "\nStop the home and run pnpm dev:identity rollback --apply to proceed.";
  // The final rename can have completed even if the process died before
  // removing the receipt. The old app may have written to the restored state.
  if (!exists(saved)) {
    if (
      !pending ||
      head !== current ||
      !exists(displaced) ||
      directoryId(home.stateDir) !== record.savedDirectory
    )
      throw new Error("Missing or unexpected recovery state.");
    NodeFS.unlinkSync(marker);
    return "Rollback already restored the checkout and state. Cleared the pending receipt.";
  }
  if (directoryId(saved) !== record.savedDirectory || fingerprint(saved) !== digest)
    throw new Error("Backup verification failed.");
  if (hasGrants(home) !== record.grants)
    throw new Error("Protected sync mode changed since the update. Automatic rollback stopped.");
  if (!exists(displaced) && vaultProtection(home.stateDir) !== protection)
    throw new Error("Vault format changed since the update. Automatic rollback stopped.");
  if (exists(displaced) && (!pending || exists(home.stateDir)))
    throw new Error("Unexpected state during rollback. Both copies have been preserved.");
  ready();
  // Move the recovery receipt atomically. There is only one file to retire.
  if (!pending) NodeFS.renameSync(pointer(home), marker);
  if (head !== current) {
    try {
      switchCode(checkout, current);
    } catch (error) {
      // A file collision leaves both the new app and its state usable.
      if (!exists(displaced) && git(checkout, "rev-parse", "HEAD") === target)
        NodeFS.renameSync(marker, pointer(home));
      throw error;
    }
  }
  if (!exists(displaced)) NodeFS.renameSync(home.stateDir, displaced);
  if (exists(home.stateDir))
    throw new Error("Unexpected state during rollback. Both copies have been preserved.");
  NodeFS.renameSync(saved, home.stateDir);
  NodeFS.unlinkSync(marker);
  return (
    plan + `\nRestored. Run pnpm install --frozen-lockfile and pnpm dev:app:start in ${checkout}.`
  );
}

export function runMaintenance(
  command,
  flags,
  {
    home = resolveDevIdentityHome(),
    installed = resolveInstalledApp(),
    isRunning = homeAppIsRunning,
    candidateCheckout,
  } = {},
) {
  if (!["status", "check", "update", "rollback"].includes(command))
    throw new Error("Unknown maintenance command.");
  const apply = flags.length === 1 && flags[0] === "--apply";
  if (flags.length && (!apply || !["update", "rollback"].includes(command)))
    throw new Error("Only update and rollback accept --apply.");
  const checkout = homeCheckout(home);
  if (!checkout) {
    if (command === "status" || command === "check")
      return "No registered identity checkout. Run pnpm dev:identity setup.";
    throw new Error("No registered identity checkout.");
  }
  if (command === "status") return status(home, checkout, candidateCheckout);
  if (command === "check")
    return checkIdentityVersion(home) ?? "Identity checkout matches local origin/main.";
  const ready = () => {
    if (homeCheckout(home) !== checkout)
      throw new Error("The registered identity checkout changed.");
    requireCheckout(home, checkout);
    requireIdle(home, installed, isRunning);
  };
  const release = apply ? acquireHomeLock(home) : undefined;
  try {
    if (exists(maintenanceMarker(home)) && command !== "rollback")
      throw new Error("Resume the interrupted rollback first.");
    if (apply) ready();
    else requireCheckout(home, checkout);
    return command === "update"
      ? update(home, checkout, apply, ready)
      : rollback(home, checkout, apply, ready);
  } finally {
    release?.();
  }
}
