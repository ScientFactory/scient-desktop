import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, assert, it } from "vite-plus/test";
import {
  DEV_IDENTITY_PROTOCOL,
  describeImport,
  importDevIdentity,
  prepareHomeStart,
  resolveDevIdentityHome,
} from "./dev-identity.mjs";
import { checkIdentityVersion, runMaintenance } from "./lib/dev-identity-maintenance.mjs";

const scratch = [];
afterEach(() => {
  for (const root of scratch.splice(0)) NodeFS.rmSync(root, { recursive: true, force: true });
});

function fixture() {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "maintenance-")),
  );
  scratch.push(root);
  const home = resolveDevIdentityHome(root);
  const checkout = NodePath.join(root, "scient-desktop-identity");
  const repo = NodePath.join(root, "source");
  NodeFS.mkdirSync(repo);
  const git = (cwd, ...args) =>
    NodeChildProcess.execFileSync(
      "git",
      [
        "-c",
        "user.name=Fixture",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgsign=false",
        "-c",
        "core.hooksPath=" + NodePath.join(root, "no-hooks"),
        ...args,
      ],
      { cwd, encoding: "utf8", stdio: "pipe" },
    ).trim();
  git(repo, "init", "-b", "main");
  const file = NodePath.join("scripts", "dev-identity.mjs");
  NodeFS.mkdirSync(NodePath.join(repo, "scripts"));
  function commit(protocol) {
    NodeFS.writeFileSync(
      NodePath.join(repo, file),
      `export const DEV_IDENTITY_PROTOCOL = ${protocol};\n`,
    );
    git(repo, "add", ".");
    git(repo, "commit", "-m", "version " + protocol);
    git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
    return git(repo, "rev-parse", "HEAD");
  }
  const old = commit(DEV_IDENTITY_PROTOCOL - 1);
  git(repo, "worktree", "add", "--detach", checkout, old);
  const target = commit(DEV_IDENTITY_PROTOCOL);
  NodeFS.mkdirSync(home.stateDir, { recursive: true });
  NodeFS.symlinkSync(home.root, NodePath.join(checkout, ".scient-next"), "junction");
  NodeFS.writeFileSync(
    NodePath.join(home.root, "dev-identity-home.json"),
    JSON.stringify({ checkout }),
  );
  NodeFS.writeFileSync(
    NodePath.join(home.stateDir, "dev-identity.json"),
    JSON.stringify({ seededAt: "2026-01-01T00:00:00Z" }),
  );
  const settings = NodePath.join(home.stateDir, "settings.json");
  NodeFS.writeFileSync(settings, "original");
  const head = () => git(checkout, "rev-parse", "HEAD");
  const options = {
    home,
    installed: { stateDir: NodePath.join(root, "installed") },
    isRunning: () => false,
  };
  const run = (command, ...flags) => runMaintenance(command, flags, options);
  const backup = () =>
    NodePath.join(
      home.root,
      JSON.parse(NodeFS.readFileSync(NodePath.join(home.root, "identity-backup.json"), "utf8")).id,
    );
  return {
    root,
    repo,
    home,
    checkout,
    file,
    run,
    settings,
    head,
    old,
    target,
    options,
    backup,
    commit,
    git,
  };
}

it("previews local drift and round-trips a detached checkout, SQLite and post-update data", () => {
  const { home, checkout, run, settings, head, old, target, backup } = fixture();
  const file = NodePath.join(home.stateDir, "statev2.sqlite");
  const db = new NodeSqlite.DatabaseSync(file);
  db.exec(
    "CREATE TABLE effect_sql_migrations(migration_id INTEGER); INSERT INTO effect_sql_migrations VALUES(140)",
  );
  db.close();
  const runtime = NodePath.join(checkout, "runtime-output");
  NodeFS.writeFileSync(runtime, "keep");
  const list = () => NodeFS.readdirSync(home.root).sort();
  const before = list();
  assert.match(run("status"), /Database migration 140/u);
  assert.match(run("status"), /2026-01-01/u);
  assert.include(run("check"), old.slice(0, 12));
  assert.include(run("update"), target);
  assert.equal(head(), old);
  assert.deepEqual(list(), before);
  assert.include(run("update", "--apply"), "Verified backup");
  const folder = backup();
  assert.equal(head(), target);
  assert.match(run("check"), /matches/u);
  assert.match(run("update", "--apply"), /already/u);
  assert.equal(backup(), folder);
  NodeFS.writeFileSync(settings, "updated");
  const migrated = new NodeSqlite.DatabaseSync(file);
  migrated.exec("INSERT INTO effect_sql_migrations VALUES(158)");
  migrated.close();
  assert.match(run("status"), /Database migration 158/u);
  assert.include(run("rollback"), old);
  assert.equal(head(), target);
  run("rollback", "--apply");
  assert.equal(head(), old);
  assert.equal(NodeFS.readFileSync(settings, "utf8"), "original");
  assert.equal(
    NodeFS.readFileSync(NodePath.join(folder, "after-update", "settings.json"), "utf8"),
    "updated",
  );
  assert.match(run("status"), /Database migration 140/u);
  assert.equal(NodeFS.readFileSync(runtime, "utf8"), "keep");
  assert.throws(() => run("rollback", "--apply"), /No identity update/u);
});

it("refuses a live home, tracked edits, pending copies, branch checkouts and incompatible targets", () => {
  const { run, home, checkout, options, file, head, old, commit, git } = fixture();
  options.isRunning = () => true;
  assert.throws(() => run("update", "--apply"), /Stop/u);
  options.isRunning = () => false;
  const journal = NodePath.join(home.stateDir, "dev-identity-journal.json");
  NodeFS.writeFileSync(journal, "{}");
  assert.throws(() => run("update", "--apply"), /pending/u);
  NodeFS.unlinkSync(journal);
  NodeFS.appendFileSync(NodePath.join(checkout, file), "// local edit");
  assert.throws(() => run("update", "--apply"), /local edits/u);
  git(checkout, "restore", file);
  commit(DEV_IDENTITY_PROTOCOL + 1);
  assert.throws(() => run("update", "--apply"), /Unsupported/u);
  git(checkout, "switch", "-c", "feature");
  assert.throws(() => run("update", "--apply"), /detached/u);
  assert.equal(head(), old);
});

it("leaves the updated home untouched when the backup is incomplete", () => {
  const { run, settings, head, target, backup } = fixture();
  run("update", "--apply");
  NodeFS.writeFileSync(settings, "new");
  NodeFS.unlinkSync(NodePath.join(backup(), "saved", "settings.json"));
  assert.throws(() => run("rollback", "--apply"), /verification/u);
  assert.equal(head(), target);
  assert.equal(NodeFS.readFileSync(settings, "utf8"), "new");
});

it("resumes a rollback between directory renames and blocks startup until then", () => {
  const { run, backup, home, options, checkout, settings, head, old, git } = fixture();
  run("update", "--apply");
  const folder = backup();
  NodeFS.renameSync(
    NodePath.join(home.root, "identity-backup.json"),
    NodePath.join(home.root, "identity-rollback.json"),
  );
  git(checkout, "checkout", "--detach", old);
  NodeFS.renameSync(home.stateDir, NodePath.join(folder, "after-update"));
  assert.throws(
    () => prepareHomeStart({ ...options, stateRoot: home.root, checkoutRoot: checkout }),
    /interrupted/u,
  );
  run("rollback", "--apply");
  assert.equal(head(), old);
  assert.equal(NodeFS.readFileSync(settings, "utf8"), "original");
});

it("identifies older and newer homes without copying identity data", async () => {
  const { root, home, checkout, file, options } = fixture();
  const targetStateDir = NodePath.join(root, "candidate", "scient-next-dev");
  for (const [version, direction] of [
    [DEV_IDENTITY_PROTOCOL - 1, "older"],
    [DEV_IDENTITY_PROTOCOL + 1, "newer"],
  ]) {
    NodeFS.writeFileSync(
      NodePath.join(checkout, file),
      `export const DEV_IDENTITY_PROTOCOL=${version}\n`,
    );
    const result = await importDevIdentity({ home, installed: options.installed, targetStateDir });
    assert.equal(result.status, "protocol-mismatch");
    assert.include(describeImport(result), direction);
    assert.isFalse(NodeFS.existsSync(NodePath.join(targetStateDir, "settings.json")));
  }
});

it("keeps the last recovery point and local files if a later checkout fails", () => {
  const { run, checkout, head, target, backup, repo, commit, home } = fixture();
  run("update", "--apply");
  const first = backup();
  const collision = NodePath.join(checkout, "download");
  NodeFS.writeFileSync(collision, "local");
  NodeFS.writeFileSync(NodePath.join(repo, "download"), "tracked");
  commit(DEV_IDENTITY_PROTOCOL);
  assert.throws(() => run("update", "--apply"), /checkout/u);
  assert.equal(backup(), first);
  assert.deepEqual(
    NodeFS.readdirSync(home.root).filter((name) => name.startsWith("identity-backup-")),
    [NodePath.basename(first)],
  );
  assert.equal(head(), target);
  assert.equal(NodeFS.readFileSync(collision, "utf8"), "local");
  run("rollback", "--apply");
});

it("does not roll a newly protected home back to older code", () => {
  const { run, home, head, target } = fixture();
  run("update", "--apply");
  const grants = NodePath.join(home.root, "worktree-grants");
  NodeFS.mkdirSync(grants);
  assert.include(run("status"), "protected");
  assert.throws(() => run("rollback", "--apply"), /sync mode changed/u);
  NodeFS.rmdirSync(grants);
  NodeFS.mkdirSync(NodePath.join(home.stateDir, "secrets"));
  const sentinel = Buffer.alloc(46);
  sentinel[0] = 2;
  NodeFS.writeFileSync(NodePath.join(home.stateDir, "secrets", "accounts-vault.bin"), sentinel);
  assert.throws(() => run("rollback", "--apply"), /Vault format changed/u);
  assert.equal(head(), target);
});

it("reports local copy time and reads a stopped WAL database without creating sidecars", () => {
  const { home, options, repo, run } = fixture();
  const file = NodePath.join(home.stateDir, "statev2.sqlite");
  const db = new NodeSqlite.DatabaseSync(file);
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE effect_sql_migrations(migration_id INTEGER); INSERT INTO effect_sql_migrations VALUES(140)",
  );
  db.close();
  const dest = NodePath.join(repo, ".scient-next", NodePath.basename(home.stateDir));
  NodeFS.mkdirSync(dest, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(dest, "dev-identity.json"),
    JSON.stringify({ status: "imported", home: home.root, importedAt: "2026-03-04T00:00:00Z" }),
  );
  options.candidateCheckout = repo;
  const before = NodeFS.readdirSync(home.stateDir);
  const report = run("status");
  assert.include(report, "Database migration 140");
  assert.include(report, "Last sync into this checkout 2026-03-04");
  assert.include(report, "paused (protocol mismatch)");
  assert.deepEqual(NodeFS.readdirSync(home.stateDir), before);
  const writer = new NodeSqlite.DatabaseSync(file);
  try {
    writer.exec("INSERT INTO effect_sql_migrations VALUES (158)");
    assert.include(run("status"), "pending database writes");
  } finally {
    writer.close();
  }
});

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "omits stale sockets and FIFOs while preserving adjacent data",
  () => {
    const { run, home, backup } = fixture();
    const store = NodePath.join(home.stateDir, "whatsapp", "store");
    NodeFS.mkdirSync(store, { recursive: true });
    NodeChildProcess.execFileSync(
      process.execPath,
      ["-e", "require('node:net').createServer().listen('.send.sock',()=>process.exit(0))"],
      { cwd: store },
    );
    assert.isTrue(NodeFS.lstatSync(NodePath.join(store, ".send.sock")).isSocket());
    NodeChildProcess.execFileSync("mkfifo", ["queue"], { cwd: store });
    NodeFS.writeFileSync(NodePath.join(store, "data"), "keep");
    run("update", "--apply");
    assert.deepEqual(NodeFS.readdirSync(NodePath.join(backup(), "saved", "whatsapp", "store")), [
      "data",
    ]);
    run("rollback", "--apply");
    assert.equal(NodeFS.readFileSync(NodePath.join(store, "data"), "utf8"), "keep");
  },
);

it("leaves the newer app usable when a local file blocks rollback, then retries", () => {
  const { repo, checkout, home, git, run, settings, head, commit } = fixture();
  const collision = NodePath.join(checkout, "old-build");
  NodeFS.writeFileSync(NodePath.join(repo, "old-build"), "tracked");
  const old = commit(DEV_IDENTITY_PROTOCOL);
  git(checkout, "checkout", "--detach", old);
  NodeFS.unlinkSync(NodePath.join(repo, "old-build"));
  NodeFS.writeFileSync(NodePath.join(repo, ".gitignore"), "old-build\n");
  const target = commit(DEV_IDENTITY_PROTOCOL);
  run("update", "--apply");
  NodeFS.writeFileSync(settings, "newer");
  NodeFS.writeFileSync(collision, "output");
  assert.throws(() => run("rollback", "--apply"), /old-build/u);
  assert.equal(head(), target);
  assert.equal(NodeFS.readFileSync(settings, "utf8"), "newer");
  assert.equal(NodeFS.readFileSync(collision, "utf8"), "output");
  assert.isFalse(NodeFS.existsSync(NodePath.join(home.root, "identity-rollback.json")));
  NodeFS.renameSync(collision, collision + "-moved");
  run("rollback", "--apply");
  assert.equal(head(), old);
  assert.equal(NodeFS.readFileSync(settings, "utf8"), "original");
});

it("reserves commit-only drift for an explicit check and explains a missing checkout", () => {
  const { run, home, checkout, repo, commit } = fixture();
  run("update", "--apply");
  NodeFS.writeFileSync(NodePath.join(repo, "other"), "unrelated");
  const target = commit(DEV_IDENTITY_PROTOCOL);
  assert.include(run("check"), target.slice(0, 12));
  assert.isUndefined(checkIdentityVersion(home, { protocolOnly: true }));
  NodeFS.renameSync(checkout, checkout + "-moved");
  assert.include(run("check"), "registration");
});

it("discards a partial backup when the home becomes busy during verification", () => {
  const { run, home, head, old, options } = fixture();
  let checks = 0;
  options.isRunning = () => ++checks === 2;
  assert.throws(() => run("update", "--apply"), /Stop/u);
  assert.equal(head(), old);
  assert.isFalse(NodeFS.readdirSync(home.root).some((name) => name.startsWith("identity-backup")));
});

it("finishes an interrupted receipt cleanup without replacing subsequent edits", () => {
  const { run, backup, home, checkout, settings, old, git } = fixture();
  run("update", "--apply");
  const folder = backup();
  NodeFS.renameSync(
    NodePath.join(home.root, "identity-backup.json"),
    NodePath.join(home.root, "identity-rollback.json"),
  );
  git(checkout, "checkout", "--detach", old);
  NodeFS.renameSync(home.stateDir, NodePath.join(folder, "after-update"));
  NodeFS.renameSync(NodePath.join(folder, "saved"), home.stateDir);
  NodeFS.writeFileSync(settings, "edited after restore");
  run("rollback", "--apply");
  assert.equal(NodeFS.readFileSync(settings, "utf8"), "edited after restore");
  assert.notInclude(run("status"), "interrupted");
  assert.notInclude(run("status"), "recovery point");
});
