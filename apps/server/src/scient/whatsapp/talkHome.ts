// oxlint-disable effecttsgo/node-builtin-import -- keep the linked number out of project names and paths.
import * as NodeCrypto from "node:crypto";
import { initializeScientProject } from "@scientfactory/project-init";
import { CommandId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { WhatsAppError, WhatsAppTalkStatus } from "@t3tools/contracts/scient/whatsapp";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../config.ts";
import { ProjectStoreV2 } from "../../orchestration-v2/ProjectStore.ts";
import { ProjectService } from "../../project/ProjectService.ts";

import { guidance, previousTemplates } from "./talkGuidance.ts";

const binding = Schema.fromJsonString(
  Schema.Struct({
    projectId: ProjectId,
    workspaceRoot: Schema.String,
    guidanceVersion: Schema.optionalKey(Schema.Number),
    threadId: Schema.optionalKey(ThreadId),
  }),
);
type Binding = typeof binding.Type;
const decode = Schema.decodeUnknownEffect(binding);
const encode = Schema.encodeEffect(binding);
const statusFile = Schema.fromJsonString(WhatsAppTalkStatus);
const decodeStatus = Schema.decodeUnknownEffect(statusFile);
const encodeStatus = Schema.encodeEffect(statusFile);
const unavailable = () =>
  new WhatsAppError({
    message:
      "Couldn’t open the WhatsApp project. Check its folder or choose another project in Customize.",
  });

// Binding lives outside the disposable link store. Never adopt a project by title or
// change an unbound workspace. The bridge serializes setup writes.
export const makeTalkHome = Effect.gen(function* () {
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const projects = yield* ProjectStoreV2;
  const service = yield* ProjectService;
  const directory = path.join(config.stateDir, "whatsapp-assistants");
  const file = (account: string) =>
    path.join(directory, NodeCrypto.createHash("sha256").update(account).digest("hex") + ".json");
  const save = Effect.fn("WhatsApp.home.save")(function* (account: string, value: Binding) {
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const target = file(account);
    const temp = target + ".next";
    yield* fs.writeFileString(temp, yield* encode(value), { mode: 0o600 });
    yield* fs.rename(temp, target);
  });
  const lookup = Effect.fn("WhatsApp.home.lookup")(function* (account: string) {
    const target = file(account);
    if (!(yield* fs.exists(target))) return;
    const value = yield* decode(yield* fs.readFileString(target)).pipe(
      Effect.orElseSucceed(() => undefined),
    );
    if (!value) return;
    const [project] = yield* projects.listShells({ projectIds: [value.projectId] });
    if (!project || project.archivedAt || project.workspaceRoot !== value.workspaceRoot) return;
    return value;
  }, Effect.mapError(unavailable));
  // Upgrade once, only for a verified server-created binding. Retain custom copies
  // and offer the new guidance alongside them. Setup never adopts folders by name.
  const upgrade = Effect.fn("WhatsApp.home.upgrade")(function* (account: string) {
    const current = yield* lookup(account);
    if (!current || current.guidanceVersion) return;
    const root = current.workspaceRoot;
    if (
      path.dirname(root) !== path.resolve(config.baseDir, "projects") ||
      !path.basename(root).startsWith("WhatsApp-") ||
      (yield* fs.lstat(root)).type !== "Directory"
    )
      return;
    for (const [name, content] of Object.entries(guidance)) {
      const target = path.join(root, name);
      const create = (file: string) =>
        fs.writeFileString(file, content, { flag: "wx", mode: 0o600 }).pipe(
          Effect.catchIf(
            (e) => e.reason._tag === "AlreadyExists",
            () => Effect.void,
          ),
        );
      if (name !== "AGENTS.md" && name !== "PROJECT.md") {
        yield* create(target);
        continue;
      }
      if (!(yield* fs.exists(target))) continue;
      const stat = yield* fs.lstat(target);
      if (stat.type !== "File" || stat.size > 65536) continue;
      const old = yield* fs.readFileString(target);
      if (old === content) continue;
      if (NodeCrypto.createHash("sha256").update(old).digest("hex") !== previousTemplates[name]) {
        yield* create(path.join(root, name.replace(".md", ".suggested.md")));
        continue;
      }
      const temp = yield* fs.makeTempFile({ directory: root, prefix: ".upgrade-" });
      yield* Effect.gen(function* () {
        yield* fs.writeFileString(temp, content);
        if ((yield* fs.readFileString(target)) === old) yield* fs.rename(temp, target);
      }).pipe(Effect.ensuring(fs.remove(temp, { force: true }).pipe(Effect.ignore)));
    }
    yield* save(account, { ...current, guidanceVersion: 2 });
  }, Effect.mapError(unavailable));
  const ensure = Effect.fn("WhatsApp.home.ensure")(function* (account: string) {
    const existing = yield* lookup(account);
    if (existing) return existing.projectId;
    const directory = path.join(config.baseDir, "projects");
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const root = yield* fs.makeTempDirectory({ directory, prefix: "WhatsApp-" });
    const projectId = ProjectId.make(NodeCrypto.randomUUID());
    // Reserve the binding before registration so an interrupted response can
    // be recovered by project ID. Only clean up a folder we have not registered.
    yield* Effect.gen(function* () {
      const instructionsByFile = {
        ...guidance,
        "CLAUDE.md": "@AGENTS.md\n",
        "GEMINI.md": "@AGENTS.md\n",
      };
      for (const [name, content] of Object.entries(instructionsByFile)) {
        yield* fs.writeFileString(path.join(root, name), content, { flag: "wx", mode: 0o600 });
      }
      const initialized = yield* Effect.tryPromise({
        try: () => initializeScientProject({ root, title: "WhatsApp" }),
        catch: unavailable,
      });
      if (initialized.state !== "initialized") return yield* unavailable();
      yield* save(account, { projectId, workspaceRoot: path.resolve(root), guidanceVersion: 2 });
    }).pipe(
      Effect.onError(() => fs.remove(root, { recursive: true, force: true }).pipe(Effect.ignore)),
    );
    const created = yield* service
      .create({
        projectId,
        commandId: CommandId.make(NodeCrypto.randomUUID()),
        title: "WhatsApp",
        workspaceRoot: root,
      })
      .pipe(
        // A failed response can follow a successful commit. Never remove an owned folder.
        Effect.onError(() =>
          service.getByWorkspaceRoot(root, { includeDeleted: true }).pipe(
            Effect.flatMap((owner) =>
              Option.isNone(owner)
                ? fs.remove(root, { recursive: true, force: true })
                : Effect.void,
            ),
            Effect.ignore,
          ),
        ),
      );

    return created.id;
  }, Effect.mapError(unavailable));
  const remember = Effect.fn("WhatsApp.home.remember")(function* (
    account: string,
    projectId: ProjectId,
    threadId: ThreadId,
  ) {
    const current = yield* lookup(account);
    if (!current || current.projectId !== projectId) return yield* unavailable();
    return yield* save(account, { ...current, threadId });
  }, Effect.mapError(unavailable));
  // Whoever scanned the link or answered from this number proved once that it is theirs.
  const marker = (account: string) => file(account).replace(/\.json$/u, ".verified");
  const verified = (account: string) =>
    fs.exists(marker(account)).pipe(Effect.orElseSucceed(() => false));
  const markVerified = Effect.fn("WhatsApp.home.markVerified")(function* (account: string) {
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    yield* fs.writeFileString(marker(account), "", { mode: 0o600 });
  }, Effect.mapError(unavailable));
  // The owner turned Talk off for this number: linking it again leaves it off, and turning it on
  // again brings back how it was.
  const offMarker = (account: string) => file(account).replace(/\.json$/u, ".off");
  const isOff = (account: string) =>
    fs.exists(offMarker(account)).pipe(Effect.orElseSucceed(() => false));
  const settingsBefore = (account: string) =>
    fs.readFileString(offMarker(account)).pipe(
      Effect.flatMap(decodeStatus),
      Effect.orElseSucceed((): WhatsAppTalkStatus | undefined => undefined),
    );
  const setOff = Effect.fn("WhatsApp.home.setOff")(function* (
    account: string,
    before: WhatsAppTalkStatus | undefined,
  ) {
    yield* fs.makeDirectory(directory, { recursive: true, mode: 0o700 });
    const target = offMarker(account);
    yield* fs.writeFileString(target + ".next", before ? yield* encodeStatus(before) : "", {
      mode: 0o600,
    });
    yield* fs.rename(target + ".next", target);
  }, Effect.mapError(unavailable));
  const clearOff = (account: string) =>
    fs.remove(offMarker(account), { force: true }).pipe(Effect.mapError(unavailable));
  return {
    lookup,
    ensure,
    remember,
    upgrade,
    verified,
    markVerified,
    isOff,
    settingsBefore,
    setOff,
    clearOff,
  };
});
export type TalkHome = Effect.Success<typeof makeTalkHome>;
