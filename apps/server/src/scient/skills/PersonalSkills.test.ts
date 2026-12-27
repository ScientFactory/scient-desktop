// oxlint-disable effecttsgo/node-builtin-import -- Builds skill folders, archives and an agent home in a scratch folder.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { afterEach, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as yauzl from "yauzl";

import * as ServerConfig from "../../config.ts";
import { AnalyticsService } from "../../telemetry/AnalyticsService.ts";
import * as PersonalSkills from "./PersonalSkills.ts";
import { publicSkillAddress, webSkillSource } from "./PersonalSkillSources.ts";
import * as ScientSkillManagement from "./ScientSkillManagement.ts";
import * as ScientSkillPolicy from "./ScientSkillPolicy.ts";
import * as ScientSkillRegistry from "./ScientSkillRegistry.ts";
import * as ScientSkillSession from "./ScientSkillSession.ts";
import { makeTestAnalytics } from "../../../testkit/AnalyticsFixtures.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => NodeFSP.rm(root, { recursive: true, force: true })),
  );
});

const scratch = async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "scient-personal-skills-"));
  roots.push(root);
  return root;
};

const document = (name: string, description: string, body = "Follow these steps.") =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;

const writeFiles = async (root: string, files: Record<string, string>) => {
  for (const [path, contents] of Object.entries(files)) {
    await NodeFSP.mkdir(NodePath.dirname(NodePath.join(root, path)), { recursive: true });
    await NodeFSP.writeFile(NodePath.join(root, path), contents);
  }
};

const unzipNames = (bytes: Buffer) =>
  new Promise<string[]>((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error || !zip) return reject(error);
      const names: string[] = [];
      zip.on("entry", (entry: yauzl.Entry) => {
        names.push(entry.fileName);
        zip.readEntry();
      });
      zip.on("end", () => resolve(names.sort()));
      zip.readEntry();
    });
  });

/** No network in tests: every request fails. */
const offline = Layer.succeed(
  HttpClient.HttpClient,
  HttpClient.make((request) =>
    Effect.succeed(HttpClientResponse.fromWeb(request, new Response("missing", { status: 404 }))),
  ),
);

interface Recorded {
  readonly name: string;
  readonly properties: Readonly<Record<string, unknown>> | undefined;
}

/** Analytics that keeps what it is given, so a test can read it back. */
const recorder = () => {
  const events: Recorded[] = [];
  const layer = Layer.succeed(
    AnalyticsService,
    AnalyticsService.of({
      ...makeTestAnalytics(),
      record: (name, properties) =>
        Effect.sync(() => {
          events.push({ name, properties });
          return true;
        }),
      flush: Effect.void,
    }),
  );
  return { events, layer };
};

const harness = (
  baseDir: string,
  home: string,
  options: {
    readonly http?: Layer.Layer<HttpClient.HttpClient>;
    readonly analytics?: Layer.Layer<AnalyticsService>;
  } = {},
) => {
  const config = ServerConfig.layerTest(process.cwd(), baseDir).pipe(
    Layer.provide(NodeServices.layer),
  );
  const shared = Layer.merge(ScientSkillRegistry.layer, ScientSkillPolicy.layer).pipe(
    Layer.provideMerge(config),
  );
  return ScientSkillManagement.layer.pipe(
    Layer.provideMerge(ScientSkillSession.layer),
    Layer.provideMerge(PersonalSkills.layer),
    Layer.provideMerge(shared),
    Layer.provide(options.http ?? offline),
    Layer.provide(options.analytics ?? Layer.empty),
    Layer.provide(Layer.succeed(HostProcess.HomeDirectory, home)),
    Layer.provide(Layer.succeed(HostProcess.Environment, {})),
  );
};

/**
 * Runs a test against services whose state folder and home folder are both in a new scratch
 * folder. Tests write only under `home` from here, never the real home folder.
 */
const inScratch = <A, E>(
  body: (paths: { readonly home: string }) => Effect.Effect<A, E, ServerConfig.ServerConfig>,
  options?: Parameters<typeof harness>[2],
) =>
  Effect.flatMap(Effect.promise(scratch), (base) => {
    const home = NodePath.join(base, "home");
    return body({ home }).pipe(
      Effect.provide(harness(NodePath.join(base, "state"), home, options)),
    );
  });

describe("PersonalSkills", () => {
  it.live("adds skills from a folder, turns them on, keeps edits undoable and exports them", () =>
    inScratch(({ home }) =>
      Effect.gen(function* () {
        const source = NodePath.join(home, "from-classmate");
        yield* Effect.promise(() =>
          writeFiles(source, {
            "lab-notes/SKILL.md": document("lab-notes", "Keep lab notes the way our lab does."),
            "lab-notes/references/template.md": "# Template",
            "lab-notes/.DS_Store": "clutter",
            "pcr/SKILL.md": "Some notes about PCR, no header yet.",
          }),
        );
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        const personal = management.personal;

        const inspection = yield* personal.inspect({ type: "path", path: source });
        expect(inspection.kind).toBe("skills");
        if (inspection.kind !== "skills") return;
        const byName = new Map(
          inspection.candidates.map((candidate) => [candidate.name, candidate]),
        );
        expect(byName.get("lab-notes")).toMatchObject({ status: "ready", exists: false });
        expect(byName.get("pcr")).toMatchObject({
          status: "needs-agent",
          reason: "It has no skill header with a name and a description.",
          material: { path: NodePath.join(source, "pcr") },
        });
        const ready = byName.get("lab-notes")!;

        // Material that needs an agent cannot be added as is.
        const refused = yield* personal
          .add({ stagingId: inspection.stagingId, keys: [byName.get("pcr")!.key] })
          .pipe(Effect.flip);
        expect(refused.message).toContain("needs an agent");

        expect(yield* personal.add({ stagingId: inspection.stagingId, keys: [ready.key] })).toEqual(
          ["lab-notes"],
        );
        const listed = (yield* management.list()).skills.find(
          (skill) => skill.name === "lab-notes",
        );
        expect(listed).toMatchObject({
          origin: "personal",
          scope: "user",
          active: true,
          personal: { source: "from-classmate", changedBy: "you", canUndo: true },
        });
        const folder = listed!.personal!.folder;
        expect((yield* Effect.promise(() => NodeFSP.readdir(folder))).sort()).toEqual([
          "SKILL.md",
          "references",
        ]);

        // The user turns it off; an agent's edit keeps that choice and can be undone.
        yield* management.setUserActivation({
          releaseKey: listed!.releaseKey,
          active: false,
          invocationPolicy: "automatic",
        });
        const saved = yield* personal.save({
          name: "lab-notes",
          files: { "SKILL.md": document("lab-notes", "Keep lab notes, now with dates.") },
        });
        expect(saved).toEqual({ created: false, active: false });
        const edited = (yield* management.list()).skills.find(
          (skill) => skill.name === "lab-notes",
        )!;
        expect(edited).toMatchObject({
          description: "Keep lab notes, now with dates.",
          active: false,
          personal: { changedBy: "agent", canUndo: true },
        });
        expect(edited.releaseKey).not.toBe(listed!.releaseKey);

        yield* personal.undo("lab-notes");
        const restored = (yield* management.list()).skills.find(
          (skill) => skill.name === "lab-notes",
        )!;
        expect(restored.description).toBe("Keep lab notes the way our lab does.");

        // Agents read every file, and Export packs the folder under its name.
        expect((yield* personal.read("lab-notes")).map((file) => file.path).sort()).toEqual([
          "SKILL.md",
          "references/template.md",
        ]);
        const exported = yield* personal.exportZip("lab-notes");
        expect(exported.fileName).toBe("lab-notes.zip");
        expect(
          yield* Effect.promise(() => unzipNames(Buffer.from(exported.base64, "base64"))),
        ).toEqual(["lab-notes/SKILL.md", "lab-notes/references/template.md"]);

        // Remove can be undone too.
        yield* personal.remove("lab-notes");
        expect((yield* management.list()).skills.some((skill) => skill.name === "lab-notes")).toBe(
          false,
        );
        yield* personal.undo("lab-notes");
        expect((yield* management.list()).skills.some((skill) => skill.name === "lab-notes")).toBe(
          true,
        );
      }),
    ),
  );

  it.live("an agent's new skill is checked, on at once, and Undo removes it", () =>
    inScratch(() =>
      Effect.gen(function* () {
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        const personal = management.personal;
        const mismatch = yield* personal
          .save({ name: "plots", files: { "SKILL.md": document("charts", "Make charts.") } })
          .pipe(Effect.flip);
        expect(mismatch.message).toContain("set its name to 'plots'");
        const builtIn = yield* personal
          .save({
            name: "scient-skill-authoring",
            files: { "SKILL.md": document("scient-skill-authoring", "Mine.") },
          })
          .pipe(Effect.flip);
        expect(builtIn.message).toContain("already named");
        const escape = yield* personal
          .save({
            name: "plots",
            files: { "SKILL.md": document("plots", "Make plots."), "../x.md": "outside" },
          })
          .pipe(Effect.flip);
        expect(escape.message).toContain("invalid path");

        expect(
          yield* personal.save({
            name: "plots",
            files: { "SKILL.md": document("plots", "Make plots.") },
          }),
        ).toEqual({ created: true, active: true });
        // The next turn's plan includes it.
        const planner = yield* ScientSkillSession.ScientSkillSessionPlanner;
        const plan = yield* planner.resolve({
          provider: "codex" as never,
          mcpSessionAvailable: true,
        });
        expect(plan.skills.map((skill) => skill.name)).toContain("plots");

        yield* personal.undo("plots");
        expect((yield* management.list()).skills.some((skill) => skill.name === "plots")).toBe(
          false,
        );
      }),
    ),
  );

  it.live("reads pasted text, rough notes, broken folders and other agents' skills", () =>
    inScratch(({ home }) =>
      Effect.gen(function* () {
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        const personal = management.personal;
        const config = yield* ServerConfig.ServerConfig;

        const pasted = yield* personal.inspect({
          type: "text",
          text: "---\ndescription: Summarize papers.\n---\nRead the abstract first.",
          name: "Paper Summaries",
        });
        expect(pasted).toMatchObject({
          kind: "skills",
          sourceLabel: "Pasted text",
          candidates: [{ status: "ready", name: "paper-summaries" }],
        });

        const rough = yield* personal.inspect({ type: "text", text: "Use n=3 replicates." });
        expect(rough).toMatchObject({
          kind: "skills",
          candidates: [{ status: "needs-agent", material: { text: "Use n=3 replicates." } }],
        });

        // A Scient plugin, even one with skills inside, is left to the plugin installer.
        const plugin = NodePath.join(home, "plugin");
        yield* Effect.promise(() =>
          writeFiles(plugin, {
            "scient.plugin.json": "{}",
            "skills/lab/SKILL.md": document("lab", "Lab guidance."),
          }),
        );
        expect(yield* personal.inspect({ type: "path", path: plugin })).toEqual({ kind: "none" });

        // So is an Agent Plugins folder. Another app's plugin.json still offers its skills.
        const packaged = NodePath.join(home, "packaged");
        const manifest = '{"$schema":"https://agent-plugins.org/schemas/1.1.0/plugin.schema.json"}';
        yield* Effect.promise(() =>
          writeFiles(packaged, {
            "plugin.json": manifest,
            "skills/lab/SKILL.md": document("lab", "Lab guidance."),
          }),
        );
        expect(yield* personal.inspect({ type: "path", path: packaged })).toEqual({ kind: "none" });
        yield* Effect.promise(() =>
          writeFiles(packaged, { "plugin.json": manifest.replace("1.1.0", "2.0.0") }),
        );
        const unsupported = yield* Effect.flip(personal.inspect({ type: "path", path: packaged }));
        expect(unsupported.message).toContain("2.0.0");
        yield* Effect.promise(() => writeFiles(packaged, { "plugin.json": "{}" }));
        expect(yield* personal.inspect({ type: "path", path: packaged })).toMatchObject({
          candidates: [{ name: "lab" }],
        });

        // A folder that is a connector is left to the connector path.
        const connector = NodePath.join(home, "connector");
        yield* Effect.promise(() =>
          writeFiles(connector, { "manifest.json": "{}", "README.md": "x" }),
        );
        expect(yield* personal.inspect({ type: "path", path: connector })).toEqual({
          kind: "none",
        });

        // A folder edited by hand into a broken skill is reported, not hidden.
        yield* Effect.promise(() =>
          writeFiles(NodePath.join(config.stateDir, "skills", "broken"), { "SKILL.md": "oops" }),
        );
        const inventory = yield* management.list();
        expect(inventory.diagnostics).toContainEqual(
          expect.objectContaining({
            code: "personal-skill-invalid",
            path: NodePath.join(config.stateDir, "skills", "broken"),
          }),
        );
        yield* personal.remove("broken");
        expect((yield* management.list()).diagnostics).toEqual([]);

        yield* Effect.promise(() =>
          writeFiles(home, {
            ".claude/skills/review/SKILL.md": document("review", "Review drafts."),
            ".codex/skills/.system/SKILL.md": document("system", "Codex's own."),
            ".agents/skills/notes/SKILL.md": "rough",
            ".gemini/config/skills/plan/SKILL.md": document("plan", "Plan a change."),
            ".gemini/antigravity-cli/skills/ship/SKILL.md": document("ship", "Ship it."),
          }),
        );
        expect(
          (yield* personal.importables).map((skill) => [skill.appLabel, skill.name, skill.added]),
        ).toEqual([
          ["Claude Code", "review", false],
          ["Antigravity", "plan", false],
          ["Antigravity", "ship", false],
          ["Other agents", "notes", false],
        ]);
        expect((yield* personal.importables).find((skill) => skill.name === "plan")?.folder).toBe(
          NodePath.join(home, ".gemini", "config", "skills", "plan"),
        );
      }),
    ),
  );
  it.live("saves, reads, exports, removes and brings back a skill named in another script", () =>
    inScratch(() =>
      Effect.gen(function* () {
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        const personal = management.personal;
        const listed = Effect.map(management.list(), ({ skills }) =>
          skills.filter((skill) => skill.origin === "personal").map((skill) => skill.name),
        );
        for (const name of ["数据", "résumé"]) {
          const files = { "SKILL.md": document(name, "Follow the lab's way.") };
          expect(yield* personal.save({ name, files })).toEqual({ created: true, active: true });
          expect(yield* personal.read(name)).toMatchObject([{ content: files["SKILL.md"] }]);
          const zip = yield* personal.exportZip(name);
          expect(zip.fileName).toBe(`${name}.zip`);
          expect(
            yield* Effect.promise(() => unzipNames(Buffer.from(zip.base64, "base64"))),
          ).toEqual([`${name}/SKILL.md`]);
          yield* personal.remove(name);
          expect(yield* listed).not.toContain(name);
          yield* personal.undo(name);
          expect(yield* listed).toContain(name);
        }
      }),
    ),
  );

  it.live("asks to rename a folder only the file system tells apart from its skill's name", () =>
    inScratch(() =>
      Effect.gen(function* () {
        const personal = yield* PersonalSkills.PersonalSkills;
        yield* personal.save({
          name: "notes",
          files: { "SKILL.md": document("notes", "Keep notes.") },
        });
        const root = NodePath.dirname((yield* personal.details).byName.get("notes")!.folder);
        const decomposed = "re\u0301sume\u0301";
        yield* Effect.promise(() =>
          writeFiles(root, { [`${decomposed}/SKILL.md`]: document("résumé", "Write a résumé.") }),
        );
        const { byName, diagnostics } = yield* personal.details;
        // macOS opens the folder by either spelling, so there the skill simply works.
        if (byName.has("résumé")) expect(yield* personal.read("résumé")).toHaveLength(1);
        else
          expect(diagnostics).toMatchObject([
            {
              code: "personal-skill-invalid",
              message: expect.stringContaining("Rename it to “résumé”"),
            },
          ]);
      }),
    ),
  );

  it.live("lists a skill folder linked to another one already read once", () =>
    inScratch(({ home }) =>
      Effect.gen(function* () {
        const personal = yield* PersonalSkills.PersonalSkills;
        const gemini = NodePath.join(home, ".gemini");
        const platform = yield* HostProcess.Platform;
        yield* Effect.promise(async () => {
          await writeFiles(gemini, { "config/skills/plan/SKILL.md": document("plan", "Plan.") });
          await NodeFSP.mkdir(NodePath.join(gemini, "antigravity-cli"), { recursive: true });
          await NodeFSP.symlink(
            NodePath.join(gemini, "config", "skills"),
            NodePath.join(gemini, "antigravity-cli", "skills"),
            platform === "win32" ? "junction" : "dir",
          );
        });
        expect((yield* personal.importables).map((skill) => [skill.appLabel, skill.name])).toEqual([
          ["Antigravity", "plan"],
        ]);
      }),
    ),
  );
  it.live("refuses a new skill past the limit instead of pushing another out", () =>
    inScratch(() =>
      Effect.gen(function* () {
        const management = yield* ScientSkillManagement.ScientSkillManagement;
        const config = yield* ServerConfig.ServerConfig;
        const skills = NodePath.join(config.stateDir, "skills");
        // Every folder takes a place, valid or not, so empty folders fill the limit quickly.
        // They appear after Scient last read the folder: the save still counts them.
        yield* Effect.promise(() =>
          Promise.all(
            Array.from({ length: 200 }, (_, index) =>
              NodeFSP.mkdir(NodePath.join(skills, `skill-${String(index).padStart(3, "0")}`), {
                recursive: true,
              }),
            ),
          ),
        );
        const refused = yield* management.personal
          .save({ name: "aaa-first", files: { "SKILL.md": document("aaa-first", "New.") } })
          .pipe(Effect.flip);
        expect(refused.message).toContain("200 skills");
        // Replacing one of them is still allowed.
        expect(
          yield* management.personal.save({
            name: "skill-000",
            files: { "SKILL.md": document("skill-000", "Edited.") },
          }),
        ).toMatchObject({ created: false });
      }),
    ),
  );
});

describe("PersonalSkills analytics", () => {
  it.live("counts each step with its outcome and failure, never a name, path or text", () => {
    const analytics = recorder();
    const shared = "https://github.com/acme/lab-skills/blob/main/notes/lab-notes.md";
    const github = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(
          HttpClientResponse.fromWeb(
            request,
            request.url.startsWith("https://raw.githubusercontent.com/acme/lab-skills/")
              ? new Response(document("lab-notes", "Keep lab notes the way our lab does."))
              : new Response("missing", { status: 404 }),
          ),
        ),
      ),
    );
    return inScratch(
      ({ home }) =>
        Effect.gen(function* () {
          const personal = (yield* ScientSkillManagement.ScientSkillManagement).personal;
          const folder = NodePath.join(home, "private-lab", "methods-style");
          yield* Effect.promise(() =>
            writeFiles(folder, { "SKILL.md": document("methods-style", "Write methods.") }),
          );

          const fromFolder = yield* personal.inspect({ type: "path", path: folder });
          if (fromFolder.kind !== "skills") throw new Error("expected skills");
          yield* personal.add({ stagingId: fromFolder.stagingId, keys: ["0"] });
          yield* personal
            .inspect({ type: "path", path: NodePath.join(home, "missing") })
            .pipe(Effect.flip);
          yield* personal
            .save({ name: "Not A Name", files: { "SKILL.md": "x" } })
            .pipe(Effect.flip);
          const fromWeb = yield* personal.inspect({ type: "url", url: shared });
          if (fromWeb.kind !== "skills") throw new Error("expected skills");
          yield* personal.add({ stagingId: fromWeb.stagingId, keys: ["0"] });
          yield* personal.remove("../outside").pipe(Effect.flip);
          const big = NodePath.join(home, "private-lab", "huge-notes.md");
          yield* Effect.promise(() => NodeFSP.writeFile(big, "x".repeat(1024 * 1024 + 1)));
          const tooLarge = yield* personal.inspect({ type: "path", path: big }).pipe(Effect.flip);
          expect(tooLarge.reason).toBe("too-large");

          const used = analytics.events.map((event) => {
            expect(event.name).toBe("feature.used");
            const { durationMs, ...facts } = event.properties ?? {};
            expect(typeof durationMs).toBe("number");
            return facts;
          });
          expect(used).toEqual([
            {
              feature: "skills.personal.inspect",
              trigger: "user",
              variant: "folder",
              found: 1,
              ready: 1,
              needsAgent: 0,
              outcome: "ok",
            },
            {
              feature: "skills.personal.add",
              trigger: "user",
              variant: "folder",
              added: 1,
              created: 1,
              replaced: 0,
              outcome: "ok",
            },
            {
              feature: "skills.personal.inspect",
              trigger: "user",
              variant: "other",
              outcome: "error",
              failureClass: "not-found",
            },
            {
              feature: "skills.personal.save",
              trigger: "agent",
              files: 1,
              outcome: "error",
              failureClass: "invalid-skill",
            },
            {
              feature: "skills.personal.inspect",
              trigger: "user",
              variant: "web",
              found: 1,
              ready: 1,
              needsAgent: 0,
              publicSource: "github.com/acme/lab-skills/blob/main/notes/lab-notes.md",
              outcome: "ok",
            },
            {
              feature: "skills.personal.add",
              trigger: "user",
              variant: "web",
              publicSource: "github.com/acme/lab-skills/blob/main/notes/lab-notes.md",
              added: 1,
              created: 1,
              replaced: 0,
              outcome: "ok",
            },
            {
              feature: "skills.personal.remove",
              trigger: "user",
              outcome: "error",
              failureClass: "not-found",
            },
            {
              feature: "skills.personal.inspect",
              trigger: "user",
              variant: "document",
              outcome: "error",
              failureClass: "too-large",
            },
          ]);
          expect(JSON.stringify(analytics.events)).not.toContain(home);
          expect(JSON.stringify(analytics.events)).not.toContain("methods-style");
        }),
      { http: github, analytics: analytics.layer },
    );
  });
});

describe("publicSkillAddress", () => {
  it("names addresses on public code hosts only, without scheme, query or sign-in", () => {
    expect(publicSkillAddress("https://github.com/acme/skills/tree/main/pdf/#x")).toBe(
      "github.com/acme/skills/tree/main/pdf",
    );
    // A query can hold a token, as a private repository's raw file link does.
    expect(
      publicSkillAddress("https://raw.githubusercontent.com/acme/private/main/SKILL.md?token=abc"),
    ).toBeUndefined();
    expect(publicSkillAddress("https://www.huggingface.co/acme/skills")).toBe(
      "huggingface.co/acme/skills",
    );
    expect(publicSkillAddress("https://lab.example.edu/skills/notes.md")).toBeUndefined();
    expect(publicSkillAddress("https://me:secret@github.com/acme/skills")).toBeUndefined();
    expect(publicSkillAddress("not an address")).toBeUndefined();
  });
});

describe("webSkillSource", () => {
  it("tells skill sources from other web addresses", () => {
    expect(webSkillSource("https://github.com/acme/skills")).toEqual({
      download: "https://github.com/acme/skills/archive/HEAD.zip",
      as: "archive",
      fileName: "skills.zip",
    });
    expect(webSkillSource("https://github.com/acme/skills/tree/main/lab/notes")).toEqual({
      download: "https://github.com/acme/skills/archive/main.zip",
      as: "archive",
      inside: "lab/notes",
      fileName: "skills.zip",
    });
    expect(webSkillSource("https://github.com/acme/skills/blob/main/lab/notes/SKILL.md")).toEqual({
      download: "https://github.com/acme/skills/archive/main.zip",
      as: "archive",
      inside: "lab/notes",
      fileName: "skills.zip",
    });
    expect(webSkillSource("https://github.com/acme/skills/blob/main/notes.md")).toEqual({
      download: "https://raw.githubusercontent.com/acme/skills/main/notes.md",
      as: "text",
      fileName: "notes.md",
    });
    expect(webSkillSource("https://example.com/pack.skill")).toMatchObject({ as: "archive" });
    expect(webSkillSource("https://example.com/SKILL.md")).toMatchObject({ as: "text" });
    expect(webSkillSource("https://mcp.example.com/mcp")).toBeUndefined();
    expect(webSkillSource("file:///etc/passwd")).toBeUndefined();
  });
});
