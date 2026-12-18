// @effect-diagnostics nodeBuiltinImport:off -- drives the real merge driver through Git in temporary repositories.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterAll, assert, describe, it } from "@effect/vitest";

import { type Catalog, formatCatalog, mergeCatalogs } from "./lib/i18n-catalog-merge.ts";
import { readTerms, runDriver } from "./merge-i18n-catalogs.ts";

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

  it("keeps a key one side deleted, with the other side's value, for the generator to judge", () => {
    const { catalog, keptDeletions } = mergeCatalogs({
      base: { t3Gone: "x", scientGone: "y", changedThenGone: "z", gone: "w" },
      ours: { t3Gone: "x", changedThenGone: "z (Scient)" },
      incoming: { scientGone: "y" },
    });
    assert.deepStrictEqual(catalog, {
      t3Gone: "x",
      changedThenGone: "z (Scient)",
      scientGone: "y",
    });
    assert.deepStrictEqual(keptDeletions, { ours: 1, incoming: 2 });
  });

  it("keeps Scient's wording when it uses a Scient term the incoming wording lacks", () => {
    const { catalog, disputes } = mergeCatalogs({
      base: { snooze: "Snooze", other: "Edit" },
      ours: { snooze: "Uśpij", other: "Edytuj" },
      incoming: { snooze: "Odrocz", other: "Zmień" },
      terms: SNOOZE,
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
    const setup = NodeChildProcess.spawnSync(
      process.execPath,
      ["scripts/merge-i18n-catalogs.ts", "setup"],
      { cwd: root, encoding: "utf8" },
    );
    assert.strictEqual(setup.status, 0, setup.stderr);
    const merge = NodeChildProcess.spawnSync("git", ["merge", "--no-commit", "t3"], {
      cwd: root,
      encoding: "utf8",
      env: { ...process.env, SCIENT_I18N_MERGE_LOG: log },
    });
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
        "driver",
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
    assert.include(NodeFS.readFileSync(ours, "utf8"), "<<<<<<< ours");
  });
});
