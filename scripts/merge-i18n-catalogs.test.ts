// oxlint-disable effecttsgo/node-builtin-import -- drives the real merge driver through Git in temporary repositories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, assert, describe, it } from "@effect/vitest";

import { type Catalog, formatCatalog, mergeCatalogs } from "./lib/i18n-catalog-merge.ts";
import {
  SOURCES_ENV,
  driverConfig,
  readTerms,
  reportCatalogs,
  runDriver,
} from "./merge-i18n-catalogs.ts";

const temporary: string[] = [];
afterAll(() => {
  for (const directory of temporary) NodeFS.rmSync(directory, { recursive: true, force: true });
});
const tempDir = (prefix: string) => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  temporary.push(directory);
  return directory;
};

const SNOOZE = readTerms().pl ?? [];
const SOURCES: Record<string, string> = {
  snooze: "Snooze",
  other: "Edit",
  // Mobile's computer-sleep setting: its Polish says "usypia", but it is not about snoozing.
  "6422aaf10e826a7a":
    "Stop the computer from sleeping while agents work. Closing a laptop lid still sleeps it.",
};
const source = (key: string) => SOURCES[key];

/** Runs `run` with `env` set in this process, for the in-process driver. */
function withEnv<T>(env: Record<string, string>, run: () => T): T {
  const previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  try {
    return run();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}

describe("mergeCatalogs", () => {
  it("takes a change made on one side", () => {
    const { catalog, disputes } = mergeCatalogs({
      base: { a: "Alt", b: "Bas" },
      ours: { a: "Alt", b: "Scient" },
      incoming: { a: "T3", b: "Bas" },
    });
    assert.deepStrictEqual(catalog, { a: "T3", b: "Scient" });
    assert.deepStrictEqual(disputes, []);
  });

  it("takes the incoming wording when both sides changed a key, and reports both", () => {
    const { catalog, disputes } = mergeCatalogs({
      base: { a: "Rename" },
      ours: { a: "Cambiar nombre" },
      incoming: { a: "Renombrar" },
    });
    assert.deepStrictEqual(catalog, { a: "Renombrar" });
    assert.deepStrictEqual(disputes, [
      {
        key: "a",
        base: "Rename",
        ours: "Cambiar nombre",
        incoming: "Renombrar",
        choice: "incoming",
      },
    ]);
  });

  it("treats a key both sides added differently as a dispute", () => {
    const { catalog, disputes } = mergeCatalogs({
      base: {},
      ours: { a: "Pré-visualização indisponível" },
      incoming: { a: "Prévia indisponível" },
    });
    assert.deepStrictEqual(catalog, { a: "Prévia indisponível" });
    assert.strictEqual(disputes[0]?.base, undefined);
  });

  it("keeps a key T3 deleted, with Scient's value, for the generator to judge", () => {
    const { catalog, keptDeletions } = mergeCatalogs({
      base: { t3Gone: "x", changedThenGone: "z", gone: "w", scientGoneT3Changed: "v" },
      ours: { t3Gone: "x", changedThenGone: "z (Scient)" },
      incoming: { scientGoneT3Changed: "v (T3)" },
    });
    assert.deepStrictEqual(catalog, {
      t3Gone: "x",
      changedThenGone: "z (Scient)",
      scientGoneT3Changed: "v (T3)",
    });
    assert.deepStrictEqual(keptDeletions, { ours: 1, incoming: 2 });
  });

  it("lets Scient's deletion of a key T3 left as it was stand, as Git does", () => {
    const { catalog, keptDeletions } = mergeCatalogs({
      base: { scientGone: "y", kept: "k" },
      ours: { kept: "k" },
      incoming: { scientGone: "y", kept: "k" },
    });
    assert.deepStrictEqual(catalog, { kept: "k" });
    assert.deepStrictEqual(keptDeletions, { ours: 0, incoming: 0 });
  });

  it("keeps Scient's wording when it uses a Scient term the incoming wording lacks", () => {
    const { catalog, disputes } = mergeCatalogs({
      base: { snooze: "Snooze", other: "Edit" },
      ours: { snooze: "Uśpij", other: "Edytuj" },
      incoming: { snooze: "Odrocz", other: "Zmień" },
      terms: SNOOZE,
      source,
    });
    assert.deepStrictEqual(catalog, { snooze: "Uśpij", other: "Zmień" });
    assert.deepStrictEqual(
      disputes.map(({ key, choice, term }) => ({ key, choice, term })),
      [
        { key: "snooze", choice: "ours", term: "snooze" },
        { key: "other", choice: "incoming", term: undefined },
      ],
    );
  });

  it("applies a term only to keys whose English source names its concept", () => {
    const ours = {
      "6422aaf10e826a7a":
        "Powstrzymuj komputer przed usypianiem, gdy pracują agenci. Zamknięcie pokrywy laptopa nadal go usypia.",
    };
    const incoming = { "6422aaf10e826a7a": "Nie pozwalaj komputerowi zasnąć, gdy pracują agenci." };
    for (const known of [source, undefined]) {
      const { catalog, disputes } = mergeCatalogs({
        base: { "6422aaf10e826a7a": "Stop the computer from sleeping." },
        ours,
        incoming,
        terms: SNOOZE,
        ...(known ? { source: known } : {}),
      });
      assert.deepStrictEqual(catalog, incoming);
      assert.deepStrictEqual(
        disputes.map(({ choice, term }) => ({ choice, term })),
        [{ choice: "incoming", term: undefined }],
      );
    }
  });

  it("reports incoming text that brings in wording a Scient term replaces", () => {
    const { catalog, termWarnings } = mergeCatalogs({
      base: { old: "Snooze" },
      ours: { old: "Snooze" },
      incoming: { old: ["Odrocz (", ["count"], ")"], added: "Nie udało się odroczyć wątku" },
      terms: SNOOZE,
    });
    assert.deepStrictEqual(catalog, {
      old: ["Odrocz (", ["count"], ")"],
      added: "Nie udało się odroczyć wątku",
    });
    assert.deepStrictEqual(
      termWarnings.map(({ key, avoided }) => ({ key, avoided })),
      [
        { key: "old", avoided: "odrocz" },
        { key: "added", avoided: "odrocz" },
      ],
    );
  });

  it("keeps ours' order and puts each new key after the key that precedes it incoming", () => {
    const { catalog } = mergeCatalogs({
      base: { a: "1", c: "3" },
      ours: { s1: "Scient", a: "1", s2: "Scient", c: "3" },
      incoming: { new0: "0", a: "1", new1: "x", new2: "y", c: "3", new3: "z" },
    });
    assert.deepStrictEqual(Object.keys(catalog), [
      "new0",
      "s1",
      "a",
      "new1",
      "new2",
      "s2",
      "c",
      "new3",
    ]);
  });
});

describe("formatCatalog", () => {
  it("writes what vp fmt leaves: short arrays inline, objects and long arrays broken", () => {
    const catalog: Catalog = {
      short: ["Thread on ", ["machine"]],
      long: [
        ["organization"],
        " zarządza aktualizacjami Scient. Można zainstalować tylko stabilne wersje.",
      ],
      // 101 characters, but the four bidi isolates take no column: 97.
      "603418af376eb578": [
        "גרסה ⁨",
        ["version"],
        "⁩. Scient ינסה שוב ברקע. יומנים: ⁨",
        ["logDir"],
        "⁩",
      ],
      // 64 characters, but wide characters count two columns: 103.
      wide: [
        "プレビューを利用できません。名前を確認してから、もう一度お試しください。今すぐ",
        ["name"],
      ],
      jsx: { t: "Select", i: 1, d: { b: { other: [{ i: 2, v: "v" }, " tabs"] }, t: "s" } },
      last: "end",
    };
    assert.strictEqual(
      formatCatalog(catalog),
      `{
  "short": ["Thread on ", ["machine"]],
  "long": [
    ["organization"],
    " zarządza aktualizacjami Scient. Można zainstalować tylko stabilne wersje."
  ],
  "603418af376eb578": ["גרסה ⁨", ["version"], "⁩. Scient ינסה שוב ברקע. יומנים: ⁨", ["logDir"], "⁩"],
  "wide": [
    "プレビューを利用できません。名前を確認してから、もう一度お試しください。今すぐ",
    ["name"]
  ],
  "jsx": {
    "t": "Select",
    "i": 1,
    "d": {
      "b": {
        "other": [
          {
            "i": 2,
            "v": "v"
          },
          " tabs"
        ]
      },
      "t": "s"
    }
  },
  "last": "end"
}
`,
    );
  });

  it("reproduces every committed catalog byte for byte", () => {
    const root = NodePath.resolve(import.meta.dirname, "..");
    for (const app of ["apps/web", "apps/mobile", "apps/desktop"]) {
      const directory = NodePath.join(root, app, "src/i18n/translations");
      for (const file of NodeFS.readdirSync(directory)) {
        const text = NodeFS.readFileSync(NodePath.join(directory, file), "utf8");
        assert.strictEqual(formatCatalog(JSON.parse(text)) === text, true, `${app}/${file}`);
      }
    }
  });
});

describe("Git merge driver", () => {
  const script = (name: string) =>
    NodeFS.readFileSync(NodePath.join(import.meta.dirname, name), "utf8");

  function repository() {
    const root = tempDir("scient-i18n-merge-");
    const git = (...args: string[]) =>
      NodeChildProcess.spawnSync("git", args, { cwd: root, encoding: "utf8" });
    const write = (file: string, text: string) => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, file), text);
    };
    const commit = (message: string) => {
      git("add", "--all");
      git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", message);
    };
    git("init", "-q", "-b", "main");
    // CI has no global identity, and `git merge` needs one even with --no-commit.
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    write("scripts/merge-i18n-catalogs.ts", script("merge-i18n-catalogs.ts"));
    write("scripts/lib/i18n-catalog-merge.ts", script("lib/i18n-catalog-merge.ts"));
    write("scripts/i18n-scient-terms.json", script("i18n-scient-terms.json"));
    write(".gitattributes", "apps/web/src/i18n/translations/*.json merge=scient-i18n-catalog\n");
    return { root, git, write, commit };
  }

  const catalogFile = (locale: string) => `apps/web/src/i18n/translations/${locale}.json`;
  const lines = (count: number, prefix: string, value: (index: number) => string) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`${prefix}${index}`, value(index)]),
    );

  it("merges catalogs that conflict line by line, leaves Hebrew alone and logs disputes", () => {
    const { root, git, write, commit } = repository();
    const base = { ...lines(6, "k", (i) => `Wert ${i}`) };
    write(catalogFile("de"), formatCatalog(base));
    commit("base");
    git("checkout", "-qb", "t3");
    const { k0, k1, k4, k5 } = base;
    write(
      catalogFile("de"),
      formatCatalog({ k0, k1, k2: "T3 Wert", k3: "T3 Streit", t3: "Neu", k4, k5 }),
    );
    commit("t3");
    git("checkout", "-q", "main");
    const scient = {
      k0: "Wert 0",
      k1: "Wert 1",
      s1: "Scient",
      k2: "Wert 2",
      s2: "Scient",
      k3: "Scient Streit",
      k4: "Wert 4",
      k5: "Wert 5",
    };
    const hebrew = '{\n  "k0": "ערך ⁨0⁩"\n}\n';
    write(catalogFile("de"), formatCatalog(scient));
    write(catalogFile("he"), hebrew);
    commit("scient");

    // Without the driver configured, Git merges line by line and conflicts.
    assert.strictEqual(git("merge", "--no-commit", "t3").status, 1);
    git("merge", "--abort");

    const log = NodePath.join(root, "merge.log");
    const merge = NodeChildProcess.spawnSync(
      "git",
      [...driverConfig(), "merge", "--no-commit", "t3"],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, SCIENT_I18N_MERGE_LOG: log },
      },
    );
    assert.strictEqual(merge.status, 0, merge.stdout + merge.stderr);
    const merged = JSON.parse(NodeFS.readFileSync(NodePath.join(root, catalogFile("de")), "utf8"));
    assert.deepStrictEqual(Object.entries(merged), [
      ["k0", "Wert 0"],
      ["k1", "Wert 1"],
      ["s1", "Scient"],
      ["k2", "T3 Wert"],
      ["s2", "Scient"],
      ["k3", "T3 Streit"],
      ["t3", "Neu"],
      ["k4", "Wert 4"],
      ["k5", "Wert 5"],
    ]);
    assert.strictEqual(NodeFS.readFileSync(NodePath.join(root, catalogFile("he")), "utf8"), hebrew);
    const entry = NodeFS.readFileSync(log, "utf8");
    assert.include(entry, `### ${catalogFile("de")}`);
    assert.include(entry, "- `k3`: took incoming (incoming wording wins)");
    assert.include(entry, '  - ours (HEAD): "Scient Streit"');
    assert.include(entry, '  - incoming (t3): "T3 Streit"');
  });

  it("returns ours byte for byte when the incoming side changed nothing", () => {
    const directory = tempDir("scient-i18n-driver-");
    const hebrew = '{\n  "a": "ערך",   "b": ["⁨", ["name"], "⁩"]\n}\n';
    const original = '{ "a": "ערך" }\n';
    const [base, ours, incoming] = ["base", "ours", "incoming"].map((name) =>
      NodePath.join(directory, name),
    ) as [string, string, string];
    NodeFS.writeFileSync(base, original);
    NodeFS.writeFileSync(ours, hebrew);
    NodeFS.writeFileSync(incoming, original);
    const previous = process.env.SCIENT_I18N_MERGE_LOG;
    process.env.SCIENT_I18N_MERGE_LOG = NodePath.join(directory, "log");
    try {
      assert.strictEqual(runDriver([base, ours, incoming, catalogFile("he")]), 0);
    } finally {
      if (previous === undefined) delete process.env.SCIENT_I18N_MERGE_LOG;
      else process.env.SCIENT_I18N_MERGE_LOG = previous;
    }
    assert.strictEqual(NodeFS.readFileSync(ours, "utf8"), hebrew);
  });

  it("leaves Git's line conflict and exits 1 when a side is not a JSON object", () => {
    const directory = tempDir("scient-i18n-driver-");
    const [base, ours, incoming] = ["base", "ours", "incoming"].map((name) =>
      NodePath.join(directory, name),
    ) as [string, string, string];
    NodeFS.writeFileSync(base, '{\n  "a": "1"\n}\n');
    NodeFS.writeFileSync(ours, '{\n  "a": "2"\n}\n');
    NodeFS.writeFileSync(incoming, '{\n  "a": "3",\n<<<<<<< broken\n');
    const result = NodeChildProcess.spawnSync(
      process.execPath,
      [
        NodePath.join(import.meta.dirname, "merge-i18n-catalogs.ts"),
        "upstream-driver",
        base,
        ours,
        incoming,
        catalogFile("de"),
      ],
      {
        encoding: "utf8",
        env: { ...process.env, SCIENT_I18N_MERGE_LOG: NodePath.join(directory, "log") },
      },
    );
    assert.strictEqual(result.status, 1);
    assert.include(result.stderr, "; leaving Git's line conflict.");
    assert.include(NodeFS.readFileSync(ours, "utf8"), "<<<<<<< ours");
  });

  /** Three files for one in-process driver run, with the merge log in the same folder. */
  function driverFiles(texts: { base: string; ours: string; incoming: string }) {
    const directory = tempDir("scient-i18n-driver-");
    const paths = {
      base: NodePath.join(directory, "base"),
      ours: NodePath.join(directory, "ours"),
      incoming: NodePath.join(directory, "incoming"),
    };
    for (const name of ["base", "ours", "incoming"] as const) {
      NodeFS.writeFileSync(paths[name], texts[name]);
    }
    const run = (path: string, options?: { upstream: boolean }, env: Record<string, string> = {}) =>
      withEnv({ SCIENT_I18N_MERGE_LOG: NodePath.join(directory, "log"), ...env }, () =>
        runDriver([paths.base, paths.ours, paths.incoming, path, "ours", "incoming"], options),
      );
    return { directory, paths, run, ours: () => NodeFS.readFileSync(paths.ours, "utf8") };
  }

  it("sends an empty or whitespace-only side to Git's line conflict, never an empty catalog", () => {
    const valid = '{\n  "a": "1"\n}\n';
    for (const [ours, incoming] of [
      ["", '{\n  "a": "3"\n}\n'],
      ['{\n  "a": "2"\n}\n', " \n\t"],
      ["", "\n"],
    ] as const) {
      const files = driverFiles({ base: valid, ours, incoming });
      assert.strictEqual(files.run(catalogFile("de")), 1, JSON.stringify([ours, incoming]));
    }
    // Only the base may be empty: both sides added the catalog.
    const added = driverFiles({
      base: "",
      ours: '{\n  "a": "1"\n}\n',
      incoming: '{\n  "b": "2"\n}\n',
    });
    assert.strictEqual(added.run(catalogFile("de")), 0);
    assert.deepStrictEqual(JSON.parse(added.ours()), { a: "1", b: "2" });
  });

  it("gives Hebrew Git's line merge, never a key-by-key merge", () => {
    const files = driverFiles({
      base: '{\n  "a": "ערך"\n}\n',
      ours: '{\n  "a": "ערך של Scient"\n}\n',
      incoming: '{\n  "a": "ערך אחר"\n}\n',
    });
    assert.strictEqual(files.run(catalogFile("he")), 1);
    assert.include(files.ours(), "<<<<<<< ours");
    assert.include(files.ours(), "ערך של Scient");
  });

  it("gives the driver command an earlier version registered in clone config Git's line merge", () => {
    const files = driverFiles({
      base: '{\n  "a": "Wert"\n}\n',
      ours: '{\n  "a": "Wert auf main"\n}\n',
      incoming: '{\n  "a": "Wert im Feature"\n}\n',
    });
    assert.strictEqual(files.run(catalogFile("de"), { upstream: false }), 1);
    assert.include(files.ours(), "<<<<<<< ours");
    assert.include(files.ours(), "Wert auf main");
  });

  it("keeps Scient's snooze wording only in Polish, for keys whose source is about snoozing", () => {
    const texts = {
      base: '{\n  "snooze": "Snooze"\n}\n',
      ours: '{\n  "snooze": "Uśpij"\n}\n',
      incoming: '{\n  "snooze": "Odrocz"\n}\n',
    };
    const sources = NodePath.join(tempDir("scient-i18n-sources-"), "sources.json");
    NodeFS.writeFileSync(sources, JSON.stringify({ snooze: "snooze" }));
    const env = { [SOURCES_ENV]: sources };
    const polish = driverFiles(texts);
    assert.strictEqual(polish.run(catalogFile("pl"), undefined, env), 0);
    assert.deepStrictEqual(JSON.parse(polish.ours()), { snooze: "Uśpij" });
    // Another locale has no Polish terms, even for the same wording.
    const czech = driverFiles(texts);
    assert.strictEqual(czech.run(catalogFile("cs"), undefined, env), 0);
    assert.deepStrictEqual(JSON.parse(czech.ours()), { snooze: "Odrocz" });
    // Without the English sources no term applies.
    const unknown = driverFiles(texts);
    assert.strictEqual(unknown.run(catalogFile("pl")), 0);
    assert.deepStrictEqual(JSON.parse(unknown.ours()), { snooze: "Odrocz" });
  });
});

describe("reportCatalogs", () => {
  function repository() {
    const root = tempDir("scient-i18n-report-");
    const git = (...args: string[]) => {
      const result = NodeChildProcess.spawnSync("git", args, { cwd: root, encoding: "utf8" });
      return { ...result, out: result.stdout.trim() };
    };
    const write = (file: string, text: string) => {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.join(root, file)), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(root, file), text);
    };
    const read = (file: string) => NodeFS.readFileSync(NodePath.join(root, file), "utf8");
    const commit = (message: string) => {
      git("add", "--all");
      git("commit", "-qm", message);
      return git("rev-parse", "HEAD").out;
    };
    git("init", "-q", "-b", "main");
    git("config", "user.name", "Test");
    git("config", "user.email", "test@example.com");
    const report = () =>
      withEnv({ SCIENT_I18N_MERGE_LOG: NodePath.join(root, ".git", "report.log") }, () =>
        reportCatalogs(root),
      );
    return { root, git, write, read, commit, report };
  }
  const de = "apps/web/src/i18n/translations/de.json";
  const fr = "apps/web/src/i18n/translations/fr.json";

  it("reports what Git took whole and changes nothing, even after a person edited it", () => {
    const r = repository();
    r.write(de, '{\n  "a": "Wert",\n  "gone": "Weg"\n}\n');
    r.write(fr, '{\n  "a": "Valeur"\n}\n');
    r.commit("base");
    r.git("switch", "-q", "-c", "t3");
    r.write(de, '{\n  "a": "Wert (T3)"\n}\n');
    NodeFS.rmSync(NodePath.join(r.root, fr));
    r.commit("t3");
    r.git("switch", "-q", "main");
    r.write("other.txt", "Scient\n");
    r.commit("scient");
    assert.strictEqual(r.git("merge", "--no-ff", "--no-commit", "t3").status, 0);
    // A person stages their own German and puts a French catalog back, untracked.
    r.write(de, '{\n  "a": "Eigener Wert"\n}\n');
    r.git("add", "--", de);
    r.write(fr, '{\n  "a": "Ma valeur"\n}\n');
    const report = r.report();
    assert.deepStrictEqual(report, {
      invalid: [],
      takenWhole: [{ path: de, dropped: ["gone"] }],
      deletedWhole: [fr],
    });
    assert.strictEqual(r.read(de), '{\n  "a": "Eigener Wert"\n}\n');
    assert.strictEqual(r.read(fr), '{\n  "a": "Ma valeur"\n}\n');
    assert.strictEqual(r.git("show", `:${de}`).out, '{\n  "a": "Eigener Wert"\n}');
    assert.strictEqual(r.git("ls-files", "--", fr).out, "");
    const log = r.read(".git/report.log");
    assert.include(log, '- `gone`: "Weg"');
    assert.include(log, `### ${fr}\n\nT3 deleted or renamed this catalog`);
  });

  it("reports a case-only rename as a deletion and leaves the merge abortable", () => {
    const r = repository();
    const upper = "apps/web/src/i18n/translations/pt-BR.json";
    const lower = "apps/web/src/i18n/translations/pt-br.json";
    r.write(upper, '{\n  "a": "Valor"\n}\n');
    const scient = r.commit("base");
    r.git("switch", "-q", "-c", "t3");
    r.git("mv", "--", upper, lower);
    r.commit("t3 renames");
    r.git("switch", "-q", "main");
    r.write("other.txt", "Scient\n");
    r.commit("scient");
    assert.strictEqual(r.git("merge", "--no-ff", "--no-commit", "t3").status, 0);
    const indexBefore = r.git("ls-files", "-s").out;
    assert.deepStrictEqual(r.report().deletedWhole, [upper]);
    assert.strictEqual(r.git("ls-files", "-s").out, indexBefore);
    assert.strictEqual(r.git("merge", "--abort").status, 0);
    assert.strictEqual(r.git("status", "--porcelain").out, "");
    assert.strictEqual(r.git("show", `${scient}:${upper}`).status, 0);
  });

  it("refuses to judge catalogs when the merge has several merge bases", () => {
    const r = repository();
    r.write(de, '{\n  "a": "Wert",\n  "gone": "Weg"\n}\n');
    r.commit("base");
    r.git("switch", "-q", "-c", "t3");
    r.write("t3.txt", "1\n");
    const t3 = r.commit("t3 one");
    r.git("switch", "-q", "main");
    r.write("scient.txt", "1\n");
    const scient = r.commit("scient one");
    // Criss-cross: each side merges the other's first commit.
    r.git("merge", "-q", "--no-ff", "-m", "scient merges t3", t3);
    r.git("switch", "-q", "t3");
    r.git("merge", "-q", "--no-ff", "-m", "t3 merges scient", scient);
    r.write(de, '{\n  "a": "Wert (T3)"\n}\n');
    r.commit("t3 drops a key");
    r.git("switch", "-q", "main");
    assert.strictEqual(r.git("merge", "--no-ff", "--no-commit", "t3").status, 0);
    const report = r.report();
    assert.deepStrictEqual(report.takenWhole, []);
    assert.match(report.unchecked ?? "", /^2 merge bases/u);
  });

  it("lists staged catalogs that are not JSON objects", () => {
    const r = repository();
    const it_ = "apps/web/src/i18n/translations/it.json";
    r.write(de, '{\n  "a": "Wert"\n}\n');
    r.commit("base");
    r.git("switch", "-q", "-c", "t3");
    r.write(de, '{\n<<<<<<< ours\n  "a": "Wert (T3)"\n}\n');
    r.write(it_, "");
    r.commit("t3 with broken catalogs");
    r.git("switch", "-q", "main");
    r.write("other.txt", "Scient\n");
    r.commit("scient");
    assert.strictEqual(r.git("merge", "--no-ff", "--no-commit", "t3").status, 0);
    assert.strictEqual(r.git("diff", "--name-only", "--diff-filter=U").out, "");
    assert.deepStrictEqual(r.report().invalid, [de, it_]);
  });
});
