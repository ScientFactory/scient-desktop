// oxlint-disable effecttsgo/node-builtin-import -- Tests damage and hide the files Scient saves.
/**
 * Sequences of changes to a plugin, by the person and with failures on the way, run on the real
 * registry, connector runtime, skill policy and vault beside a small model of the rules.
 */
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { ConnectorId } from "@t3tools/contracts/scient/extensions";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { CONNECTOR_STATE_FILE } from "../connectors/ConnectorStateStore.ts";
import { diskFull, withFileCalls } from "../FailingWrites.testkit.ts";
import {
  base,
  CODEX,
  deleteTemporaryFolders,
  delivered,
  diagnostics,
  install,
  keysSeen,
  makeServer,
  named,
  OTHER_PROJECT,
  PLUGINS_FILE,
  PROJECT,
  registry,
  removeByHand,
  runtime,
  setSkill,
  skillChoices,
  SKILLS_FILE,
  storedKeys,
  turn,
  uninstall,
  update,
  whileSaving,
  writePackage,
} from "./PluginInstallation.testkit.ts";

// What can happen.

const MAKERS = {
  one: { author: "One" },
  oneAt: { author: "One", repository: "https://git.example/one/lab" },
  at: { repository: "https://git.example/one/lab" },
  two: { author: "Two" },
  nobody: {},
} as const;
const SERVERS = ["a", "b"] as const;
type ServerName = (typeof SERVERS)[number];
interface Package {
  readonly maker: keyof typeof MAKERS;
  readonly version: number;
  /** Where each server is: a number for an address, or a program Scient runs. */
  readonly servers: Readonly<Partial<Record<ServerName, 1 | 2 | "program">>>;
}
const CHANGES = [
  "on",
  "off",
  "for-codex",
  "for-all-agents",
  "in-project",
  "in-all-projects",
  "chosen",
  "plain-header",
  "key",
  "removed",
  "undo",
] as const;
type Change =
  | { readonly server: ServerName; readonly to: (typeof CHANGES)[number] }
  | { readonly skill: boolean };
type Fault =
  | { readonly write: "plugins" | "connectors" | "skills"; readonly nth: 1 | 2 }
  | { readonly key: "write" | "delete" }
  | "folder"
  | { readonly meanwhile: Change };
type Lifecycle =
  /** `confirm`: replaces the other plugin of the name if Scient asks. */
  | {
      readonly do: "install";
      readonly package: Package;
      readonly folder: 0 | 1;
      readonly confirm: boolean;
    }
  /** The version they have. */
  | { readonly do: "install-again" }
  | { readonly do: "remove" }
  | { readonly do: "turn"; readonly on: boolean };
type Action = (Lifecycle | { readonly do: "change"; readonly change: Change }) & {
  readonly fault?: Fault | undefined;
};
export type Step =
  | Action
  | { readonly do: "restart" }
  /** Its installed copy is changed by something else, seen at the next start. */
  | { readonly do: "damage" }
  /** One start of Scient can't read a file. */
  | {
      readonly do: "hide";
      readonly file: "plugins" | "connectors" | "skills";
      readonly steps: ReadonlyArray<Action>;
    };

const FILES = {
  plugins: PLUGINS_FILE,
  connectors: CONNECTOR_STATE_FILE,
  skills: SKILLS_FILE,
} as const;

export const generate = (seed: number, length: number): ReadonlyArray<Step> => {
  let state = seed;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
  const pick = <A>(from: ReadonlyArray<A>) => from[Math.floor(random() * from.length)]!;
  const aPackage = (): Package => ({
    maker: pick(["one", "one", "oneAt", "at", "two", "nobody", "nobody"]),
    version: pick([1, 2]),
    servers: Object.fromEntries(
      SERVERS.flatMap((name) =>
        random() < 0.8 ? [[name, pick([1, 1, 2, "program"] as const)]] : [],
      ),
    ),
  });
  const aChange = (): Change =>
    random() < 0.15
      ? { skill: random() < 0.3 }
      : { server: pick(SERVERS), to: random() < 0.2 ? "key" : pick(CHANGES) };
  const aFault = (lifecycle: boolean): Fault | undefined => {
    if (random() < 0.55) return undefined;
    if (lifecycle && random() < 0.35) return { meanwhile: aChange() };
    return pick<Fault>([
      { write: "plugins", nth: 1 },
      { write: "plugins", nth: 2 },
      { write: "connectors", nth: 1 },
      { write: "connectors", nth: 2 },
      { write: "skills", nth: 1 },
      { key: "write" },
      { key: "delete" },
      "folder",
    ]);
  };
  const anAction = (): Action => {
    const kind = random();
    if (kind < 0.42) return { do: "change", change: aChange(), fault: aFault(false) };
    const fault = aFault(true);
    if (kind < 0.7)
      return {
        do: "install",
        package: aPackage(),
        folder: pick([0, 0, 1]),
        confirm: random() < 0.6,
        fault,
      };
    if (kind < 0.78) return { do: "install-again", fault };
    if (kind < 0.9) return { do: "remove", fault };
    return { do: "turn", on: random() < 0.5, fault };
  };
  const aStep = (): Step => {
    const kind = random();
    if (kind < 0.1) return { do: "restart" };
    if (kind < 0.15) return { do: "damage" };
    if (kind < 0.23)
      return {
        do: "hide",
        file: pick(["plugins", "connectors", "connectors", "skills"]),
        steps: Array.from({ length: pick([1, 2]) }, anAction),
      };
    return anAction();
  };
  return [
    {
      do: "install",
      package: { ...aPackage(), servers: { a: 1, b: 1 } },
      folder: 0,
      confirm: false,
    },
    ...Array.from({ length: length - 1 }, aStep),
  ];
};

// The rules.

interface Choices {
  on: boolean;
  codexOnly: boolean;
  projectOnly: boolean;
  plainHeader: boolean;
  /** The address its key was given for. */
  key: string | undefined;
  removed: boolean;
}
interface Installation {
  readonly id: number;
  /** What any of its versions said. */
  maker: { author?: string; repository?: string };
  package: Package;
  folder: 0 | 1;
  on: boolean;
  damaged: boolean;
  skillOff: boolean;
  readonly choices: Map<ServerName, Choices>;
}
/** The project uses this connector, and no other one that is or was at these addresses. */
interface ProjectChoice {
  readonly owner: string;
  readonly at: Set<string>;
}
class Model {
  installed: Installation | undefined;
  removed: Installation[] = [];
  chosen: ProjectChoice[] = [];
  private installations = 0;

  static contentOf = (offered: Package) =>
    JSON.stringify([offered.maker, offered.version, offered.servers]);
  static nameOf = (installation: Installation, server: ServerName) =>
    `${installation.id}/${server}`;
  static addressOf = (
    installation: Installation,
    server: ServerName,
    from = installation.package,
  ) => {
    const place = from.servers[server];
    return place === undefined
      ? undefined
      : place === "program"
        ? `program:${Model.nameOf(installation, server)}`
        : `${base}/${server}/${place}`;
  };

  private isSame(known: Installation, offered: Package, folder: 0 | 1) {
    if (Model.contentOf(known.package) === Model.contentOf(offered)) return true;
    const maker: Installation["maker"] = MAKERS[offered.maker];
    if (maker.repository !== undefined && known.maker.repository !== undefined)
      return maker.repository === known.maker.repository;
    if (maker.author !== undefined && known.maker.author !== undefined)
      return maker.author === known.maker.author;
    const named = (one: Installation["maker"]) => (one.author ?? one.repository) !== undefined;
    return !named(maker) && !named(known.maker) && folder === known.folder;
  }

  asks(offered: Package, folder: 0 | 1) {
    return this.installed !== undefined && !this.isSame(this.installed, offered, folder);
  }

  /** Its servers are live: one that moved leaves its key behind. */
  private arrive(installation: Installation) {
    for (const server of SERVERS) {
      const to = Model.addressOf(installation, server);
      if (to === undefined) {
        // Undo of what the person removed still has the key.
        const choices = installation.choices.get(server);
        if (choices?.removed === false) choices.key = undefined;
        continue;
      }
      const choices = installation.choices.get(server) ?? {
        on: true,
        codexOnly: false,
        projectOnly: false,
        plainHeader: false,
        key: undefined,
        removed: false,
      };
      installation.choices.set(server, choices);
      if (choices.removed) continue;
      if (choices.key !== to) choices.key = undefined;
      this.move(this.lastAddress.get(Model.nameOf(installation, server)), to);
      this.lastAddress.set(Model.nameOf(installation, server), to);
    }
  }
  private readonly lastAddress = new Map<string, string>();
  private move(from: string | undefined, to: string) {
    if (from === undefined || from === to) return;
    for (const choice of this.chosen) if (choice.at.has(from)) choice.at.add(to);
  }

  install(offered: Package, folder: 0 | 1) {
    const known = this.asks(offered, folder) ? undefined : this.installed;
    const former =
      known ?? this.removed.findLast((installation) => this.isSame(installation, offered, folder));
    const askedAgain =
      known !== undefined &&
      !known.damaged &&
      Model.contentOf(known.package) === Model.contentOf(offered);
    const installation: Installation = former ?? {
      id: (this.installations += 1),
      maker: {},
      package: offered,
      folder,
      on: true,
      damaged: false,
      skillOff: false,
      choices: new Map(),
    };
    if (known === undefined) installation.on = true;
    if (askedAgain)
      for (const server of SERVERS) {
        const choices = installation.choices.get(server);
        if (choices !== undefined && offered.servers[server] !== undefined) choices.removed = false;
      }
    installation.maker = { ...MAKERS[offered.maker], ...installation.maker };
    installation.package = offered;
    installation.folder = folder;
    installation.damaged = false;
    this.removed = this.removed.filter((other) => other !== installation);
    this.installed = installation;
    this.arrive(installation);
  }

  remove() {
    if (this.installed === undefined) return;
    for (const choices of this.installed.choices.values()) choices.key = undefined;
    this.removed.push(this.installed);
    this.installed = undefined;
  }

  /** `at` is where the connector was when the person changed it. */
  change(installation: Installation, change: Change, at: string) {
    if ("skill" in change) {
      installation.skillOff = !change.skill;
      return;
    }
    const { server, to } = change;
    const choices = installation.choices.get(server);
    if (choices === undefined) return;
    if (to === "on" || to === "off") choices.on = to === "on";
    else if (to === "for-codex" || to === "for-all-agents") choices.codexOnly = to === "for-codex";
    else if (to === "in-project" || to === "in-all-projects")
      choices.projectOnly = to === "in-project";
    else if (to === "plain-header" || to === "key") {
      choices.plainHeader = true;
      choices.key = to === "key" ? at : undefined;
    } else if (to === "removed" || to === "undo") {
      choices.removed = to === "removed";
      if (to === "undo") this.arrive(installation);
    } else {
      const owner = Model.nameOf(installation, server);
      this.chosen = this.chosen.filter((other) => other.owner !== owner && !other.at.has(at));
      // One still on its way to another address takes this with it.
      const last = this.lastAddress.get(owner) ?? at;
      this.chosen.push({ owner, at: new Set([at, last]) });
    }
  }

  /** The servers a chat gets. */
  expected(agentIsCodex: boolean, inProject: boolean) {
    const { installed } = this;
    if (installed === undefined || !installed.on || installed.damaged) return [];
    return SERVERS.filter((server) => {
      const choices = installed.choices.get(server);
      const at = Model.addressOf(installed, server);
      return (
        at !== undefined &&
        choices !== undefined &&
        !choices.removed &&
        choices.on &&
        (agentIsCodex || !choices.codexOnly) &&
        (inProject || !choices.projectOnly) &&
        !(
          inProject &&
          this.chosen.some(
            (choice) => choice.owner !== Model.nameOf(installed, server) && choice.at.has(at),
          )
        )
      );
    });
  }
}

// One sequence.

interface SavedConnector {
  readonly connectorId: string;
  readonly displayName: string;
  readonly url: string;
  readonly enabled: boolean;
  readonly source: { readonly type: string };
  readonly agents?: ReadonlyArray<string>;
  readonly availability: unknown;
  readonly local?: unknown;
  readonly headers?: { readonly ref: string; readonly names: ReadonlyArray<{ name: string }> };
}
type SavedServers = ReadonlyArray<{ readonly connectorId: string }>;
/** What the files hold, as far as the rules are about it. */
interface Saved {
  readonly connectors: {
    readonly connectors?: ReadonlyArray<SavedConnector>;
    readonly removed?: ReadonlyArray<{ readonly record: SavedConnector }>;
    readonly kept?: ReadonlyArray<{ readonly record: SavedConnector }>;
    readonly credentialsToDelete?: ReadonlyArray<string>;
  };
  readonly plugins: {
    readonly plugins?: ReadonlyArray<{
      readonly pluginId: string;
      readonly owner: string;
      readonly enabled: boolean;
      readonly directory: string;
      readonly connectors: SavedServers;
      readonly unconnected?: SavedServers;
    }>;
    readonly uninstalled?: ReadonlyArray<{
      readonly owner: string;
      readonly servers: SavedServers;
    }>;
  };
}

const HIDDEN = "{ unreadable";
const CLAUDE = ProviderInstanceId.make("claudeAgent");
const BROKEN = "A rule is broken: ";
const demand = (holds: boolean, message: string, seen?: unknown) => {
  if (!holds)
    throw new Error(
      BROKEN + (seen === undefined ? message : `${message}: ${JSON.stringify(seen)}`),
    );
};
export const totals = { steps: 0, starts: 0, faults: new Map<string, number>() };

const placeOf = (url: string) => (url.startsWith("scient-local:") ? "program" : url);
const placeIn = (installation: Installation, server: ServerName) =>
  installation.package.servers[server] === "program"
    ? "program"
    : Model.addressOf(installation, server);

const play = (steps: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    const { run, faults, baseDir } = yield* makeServer;
    const stateDir = NodePath.join(baseDir, "userdata");
    const folders = [yield* writePackage({}), yield* writePackage({})] as const;
    const model = new Model();
    /** What each connector id and each installation's own id was seen to be. */
    const identities = new Map<string, string>();
    const known = (id: string, is: string) => {
      demand(
        (identities.get(id) ?? is) === is,
        `${id} was ${identities.get(id)}, and now is ${is}`,
      );
      identities.set(id, is);
    };
    keysSeen.length = 0;

    const read = <File extends keyof Saved>(file: File) =>
      Effect.promise(() =>
        NodeFSP.readFile(NodePath.join(stateDir, FILES[file]), "utf8").then(
          (text): Saved[File] => (text === HIDDEN ? {} : JSON.parse(text)),
          (): Saved[File] => ({}),
        ),
      );
    const write = (offered: Package, folder: 0 | 1) =>
      writePackage({
        ...MAKERS[offered.maker],
        version: `${offered.version}.0.0`,
        servers: Object.fromEntries(
          Object.entries(offered.servers).map(([name, place]) => [
            name,
            place === "program" ? [`./${name}.mjs`] : `/${name}/${place}`,
          ]),
        ),
        into: folders[folder],
      });

    /** Something failed since the last clean start, so not all of it may be in place yet. */
    let unsettled = false;
    const deliveries = Effect.gen(function* () {
      const found: Array<{ agent: typeof CODEX; project: typeof PROJECT; names: string[] }> = [];
      for (const agent of [CODEX, CLAUDE])
        for (const project of [PROJECT, OTHER_PROJECT])
          found.push({ agent, project, names: yield* delivered(agent, project) });
      return found;
    });

    /** What is not as the model says, once nothing stands in the way. */
    const differences = (chats: Effect.Success<typeof deliveries>) =>
      Effect.gen(function* () {
        const { installed } = model;
        const found: string[] = [];
        const compare = (what: string, actual: unknown, wanted: unknown) => {
          const [is, should] = [JSON.stringify(actual), JSON.stringify(wanted)];
          if (is !== should) found.push(`${what} is ${is} and not ${should}`);
        };
        const state = yield* read("connectors");
        const stored = (state.connectors ?? []).filter((item) => item.source.type === "plugin");
        const servers = SERVERS.filter(
          (server) =>
            installed !== undefined &&
            installed.package.servers[server] !== undefined &&
            installed.choices.get(server)?.removed === false,
        );
        compare(
          "the list of connectors",
          stored.map((item) => item.displayName).toSorted(),
          // One that could not be made yet waits for the repair of its package.
          servers.filter(
            (server) =>
              !installed!.damaged || stored.some(({ displayName }) => displayName === server),
          ),
        );
        for (const item of stored) {
          const server = item.displayName as ServerName;
          const choices = installed?.choices.get(server);
          if (installed === undefined || choices === undefined) continue;
          compare(
            server,
            [item.enabled, item.agents ?? null, item.availability],
            [
              choices.on,
              choices.codexOnly ? [CODEX] : null,
              choices.projectOnly
                ? { type: "projects", projectIds: [PROJECT] }
                : { type: "all-projects" },
            ],
          );
          // It can't follow a package that is not as it was installed, and is not used either.
          if (installed.damaged) continue;
          compare(`${server}'s place`, placeOf(item.url), placeIn(installed, server));
          compare(
            `${server}'s headers`,
            (item.headers?.names ?? []).map(({ name }) => name).toSorted(),
            [
              ...(choices.key === Model.addressOf(installed, server) ? ["x-key"] : []),
              ...(choices.plainHeader ? ["x-mode"] : []),
            ],
          );
        }
        for (const { agent, project, names } of chats)
          compare(
            `what ${agent} gets in ${project}`,
            names,
            model.expected(agent === CODEX, project === PROJECT),
          );
        const refs = [
          ...stored,
          ...[...(state.removed ?? []), ...(state.kept ?? [])].map(({ record }) => record),
        ].flatMap(({ headers }) => headers?.ref ?? []);
        // One that could not be deleted is listed until the next start, and nobody has to act on it.
        const listed: ReadonlyArray<string> = unsettled ? (state.credentialsToDelete ?? []) : [];
        compare(
          "the vault",
          (yield* storedKeys)
            .map((name) => name.replace(/\.bin$/u, ""))
            .filter((ref) => !listed.includes(ref))
            .toSorted(),
          refs.toSorted(),
        );
        compare(
          "the skill",
          (yield* skillChoices).some(({ active }) => !active),
          installed?.skillOff ?? false,
        );
        const plugin = (yield* read("plugins")).plugins?.find((item) => item.pluginId === "lab");
        compare("the plugin", plugin?.enabled, installed?.on);
        if (installed !== undefined && !installed.damaged) {
          const offered = yield* write(installed.package, installed.folder);
          for (const file of ["plugin.json", "mcp.json"]) {
            const textIn = (folder: string) =>
              Effect.promise(() =>
                NodeFSP.readFile(NodePath.join(folder, file), "utf8").catch(() => ""),
              );
            const installedAt = NodePath.join(
              stateDir,
              "scient-plugins",
              String(plugin?.directory),
            );
            compare(`the copy's ${file}`, yield* textIn(installedAt), yield* textIn(offered));
          }
        }
        return found;
      });

    /** What holds at every moment, whatever failed. */
    const invariants = (hidden: string | undefined) =>
      Effect.gen(function* () {
        const state = yield* read("plugins");
        const connectors = yield* read("connectors");
        const names = new Map<string, string>(
          [
            ...(connectors.connectors ?? []),
            ...[...(connectors.removed ?? []), ...(connectors.kept ?? [])].map(
              ({ record }) => record,
            ),
          ].map((record) => [record.connectorId, record.displayName]),
        );
        if (hidden !== "plugins") {
          const owned = [
            ...(state.plugins ?? []).map((plugin) => ({
              owner: plugin.owner,
              servers: [...plugin.connectors, ...(plugin.unconnected ?? [])],
            })),
            ...(state.uninstalled ?? []),
          ];
          const ids = owned.flatMap(({ servers }) => servers.map(({ connectorId }) => connectorId));
          demand(new Set(ids).size === ids.length, "one connector belongs to two servers", owned);
          for (const { owner, servers } of owned)
            for (const { connectorId } of servers)
              if (names.has(connectorId))
                known(connectorId, `${owner}'s ${names.get(connectorId)}`);
          const [plugin] = state.plugins ?? [];
          demand(
            (plugin === undefined) === (model.installed === undefined),
            "what is installed is not what the last change said",
          );
          if (plugin !== undefined) known(plugin.owner, `installation ${model.installed!.id}`);
          if (hidden === undefined) {
            const active = (state.plugins ?? []).flatMap((item) =>
              item.connectors.map(({ connectorId }) => connectorId),
            );
            const { eligible } = yield* runtime((service) =>
              service.resolveDelivery({ projectId: PROJECT, providerInstanceId: CODEX }),
            );
            for (const { connectorId } of eligible) {
              demand(
                active.includes(connectorId),
                "a chat gets a connector no plugin has",
                connectorId,
              );
              const { displayName, url } = connectors.connectors!.find(
                (record) => record.connectorId === connectorId,
              )!;
              demand(
                placeOf(url) === placeIn(model.installed!, displayName as ServerName),
                `a chat gets ${displayName} where its plugin does not have it`,
                url,
              );
            }
          }
        }
        const chats = yield* deliveries;
        for (const { agent, project, names } of chats) {
          const allowed: ReadonlyArray<string> =
            hidden === "plugins" || hidden === "connectors"
              ? []
              : model.expected(agent === CODEX, project === PROJECT);
          demand(
            names.every((name) => allowed.includes(name)),
            `${agent} gets more in ${project} than ${allowed.join(" and ") || "nothing"}`,
            names,
          );
        }
        for (const { path, key } of keysSeen)
          demand(key.endsWith(`:${base}${path}`), "a key went where it was not given for", {
            path,
            key,
          });
        if (hidden !== "skills" && (yield* skillChoices).some(({ active }) => !active))
          demand(model.installed?.skillOff === true, "a skill is off that nobody turned off");
        return chats;
      });

    const check = (hidden?: string) =>
      Effect.gen(function* () {
        const chats = yield* invariants(hidden);
        if (hidden !== undefined) return;
        const found = yield* differences(chats);
        if (found.length === 0) return;
        const told = yield* diagnostics;
        demand(unsettled && told.length > 0, "after this", { found, told, unsettled });
      });

    const connectorOf = (server: ServerName) =>
      Effect.map(
        runtime((service) => service.listStored()),
        ({ fromPlugins = [] }) =>
          fromPlugins.filter((item) => item.displayName === server && item.state !== "kept"),
      );
    /** Waits until a server is where its plugin has it, and in use: that comes after an Undo. */
    const followed = Effect.fn(function* (server: ServerName) {
      const installed = model.installed!;
      const { on } = installed.choices.get(server)!;
      for (let tries = 0; tries < 100; tries += 1) {
        const item = yield* named(server);
        const inUse = item?.enabled === (on && installed.on);
        if (item === undefined || (inUse && placeOf(item.url) === placeIn(installed, server)))
          return;
        yield* Effect.sleep("20 millis");
      }
    });
    /** Where the connector of the last change was. */
    let changedAt = "";
    /** Does what the person asks for; answers nothing when there is nothing to do it to. */
    const makeChange = (change: Change, hidden: string | undefined) =>
      Effect.gen(function* () {
        const { installed } = model;
        if (installed === undefined) return undefined;
        // Without its plugin's record, no skill of it is there to choose.
        if ("skill" in change)
          return hidden === "plugins" ? undefined : yield* Effect.exit(setSkill(change.skill));
        const { server, to } = change;
        const wanted = to === "undo" ? "removed" : "live";
        const place = installed.package.servers[server];
        // Of two, one is on its way out.
        const found = (yield* connectorOf(server)).find(
          (item) =>
            item.state === wanted &&
            identities.get(item.connectorId) !== undefined &&
            identities.get(item.connectorId)!.startsWith(`${ownerOf()}'s`),
        );
        if (found === undefined || place === undefined) return undefined;
        const { connectorId } = found;
        const at = found.url;
        changedAt = placeOf(at) === "program" ? `program:${Model.nameOf(installed, server)}` : at;
        const hosted = !at.startsWith("scient-local:");
        const input = {
          on: { enabled: true },
          off: { enabled: false },
          "for-codex": { agents: [CODEX] },
          "for-all-agents": { agents: null },
          "in-project": { availability: { type: "projects", projectIds: [PROJECT] } },
          "in-all-projects": { availability: { type: "all-projects" } },
          chosen: { projectChoice: { projectId: PROJECT, chosen: true } },
          "plain-header": { headers: [{ name: "x-mode", value: "read", secret: false }] },
          key: {
            headers: [
              { name: "x-mode", value: "read", secret: false },
              { name: "x-key", value: `key:${at}`, secret: true },
            ],
          },
        } as const;
        if (to === "removed") return yield* Effect.exit(removeByHand(connectorId as ConnectorId));
        if (to === "undo")
          return yield* Effect.exit(
            Effect.andThen(
              runtime((service) => service.undo({ connectorId })),
              installed.damaged || hidden !== undefined ? Effect.void : followed(server),
            ),
          );
        if (!hosted && (to === "plain-header" || to === "key")) return undefined;
        return yield* Effect.exit(update({ connectorId, ...input[to] } as never));
      });
    const ownerOf = () =>
      [...identities].find(([, is]) => is === `installation ${model.installed?.id}`)?.[0];

    const act = (action: Lifecycle) =>
      Effect.gen(function* () {
        const { installed } = model;
        if (action.do === "remove") return yield* Effect.exit(uninstall);
        if (action.do === "turn") return yield* Effect.exit(turn(action.on));
        const [offered, folder] =
          action.do === "install"
            ? [action.package, action.folder]
            : [installed!.package, installed!.folder];
        const path = yield* write(offered, folder);
        const first = yield* Effect.exit(install(path));
        const asked = Exit.isFailure(first) ? Cause.squash(first.cause) : undefined;
        const revision =
          asked instanceof Error && "sameNamePlugin" in asked
            ? (asked.sameNamePlugin as { revision: string } | undefined)?.revision
            : undefined;
        demand(
          (revision !== undefined) === model.asks(offered, folder) ||
            (Exit.isFailure(first) && revision === undefined),
          revision === undefined
            ? "it took over another plugin's place unasked"
            : "it asked about the same plugin",
        );
        if (revision === undefined) return first;
        if (action.do === "install" && !action.confirm) return undefined;
        return yield* Effect.exit(
          registry((service) => service.install({ path, replace: revision })),
        );
      });

    const withFault = <A, E, R>(fault: Fault, use: Effect.Effect<A, E, R>) =>
      Effect.gen(function* () {
        let fired = 0;
        const label =
          fault === "folder"
            ? fault
            : "write" in fault
              ? fault.write
              : "key" in fault
                ? `key ${fault.key}`
                : "meanwhile";
        const done = (exit: Exit.Exit<A, E>) => {
          if (fired > 0) {
            unsettled = true;
            totals.faults.set(label, (totals.faults.get(label) ?? 0) + 1);
          }
          return exit;
        };
        if (fault === "folder")
          return yield* withFileCalls(
            "rm",
            (path) => {
              if (!/scient-plugin(?:s|-data)[\\/]/u.test(path)) return undefined;
              fired += 1;
              return diskFull();
            },
            Effect.exit(use),
          ).pipe(Effect.map(done));
        if ("write" in fault) {
          let nth = 0;
          return yield* withFileCalls(
            "rename",
            (path) => {
              if (NodePath.basename(path) !== FILES[fault.write] || (nth += 1) !== fault.nth)
                return undefined;
              fired += 1;
              return diskFull();
            },
            Effect.exit(use),
          ).pipe(Effect.map(done));
        }
        if ("key" in fault) {
          faults.secrets = (call) => call === fault.key && (fired += 1) > 0;
          const exit = yield* Effect.exit(use);
          faults.secrets = undefined;
          return done(exit);
        }
        return yield* Effect.exit(use);
      });

    /** The rules follow what Scient said it did; a failed change may still have been saved. */
    const settleChange = (
      installation: Installation | undefined,
      change: Change,
      exit: Exit.Exit<unknown, unknown> | undefined,
      hidden: string | undefined,
    ) =>
      Effect.gen(function* () {
        if (installation === undefined || exit === undefined) return;
        // This one is saved in a new file, and what can be read again is the old one.
        if (hidden === "skills" && "skill" in change) return;
        if (Exit.isSuccess(exit)) {
          model.change(installation, change, changedAt);
          return;
        }
        unsettled = true;
        const before = structuredClone([installation.choices, installation.skillOff, model.chosen]);
        // The files tell. Who gets a connector does only for a project's choice, since one may be
        // withheld for another reason too.
        const chats =
          hidden === undefined && "to" in change && change.to === "chosen" ? yield* deliveries : [];
        const without = yield* differences(chats);
        model.change(installation, change, changedAt);
        const withIt = yield* differences(chats);
        if (withIt.length < without.length) return;
        const [choices, skillOff, chosen] = before as [
          Installation["choices"],
          boolean,
          ProjectChoice[],
        ];
        installation.choices.clear();
        for (const [server, value] of choices) installation.choices.set(server, value);
        installation.skillOff = skillOff;
        model.chosen = chosen;
      });

    const perform = (action: Action, hidden: string | undefined) =>
      Effect.gen(function* () {
        totals.steps += 1;
        const { fault } = action;
        if (action.do === "change") {
          const { installed } = model;
          const change = makeChange(action.change, hidden);
          const outer = yield* fault === undefined ? Effect.exit(change) : withFault(fault, change);
          yield* settleChange(
            installed,
            action.change,
            Exit.isSuccess(outer) ? outer.value : outer,
            hidden,
          );
          return;
        }
        const { installed } = model;
        if (action.do !== "install" && installed === undefined) return;
        const change = act(action);
        let exit: Exit.Exit<unknown, unknown> | undefined;
        let late: Parameters<typeof settleChange> | undefined;
        if (fault !== undefined && typeof fault === "object" && "meanwhile" in fault) {
          const { paused, first, second } = yield* whileSaving(
            change,
            makeChange(fault.meanwhile, hidden),
          );
          if (paused) totals.faults.set("meanwhile", (totals.faults.get("meanwhile") ?? 0) + 1);
          exit = Exit.isSuccess(first) ? first.value : first;
          const made = Exit.isSuccess(second) ? second.value : second;
          // A removal made after the person asked for the server again is the later one.
          if ("to" in fault.meanwhile && fault.meanwhile.to === "removed")
            late = [installed, fault.meanwhile, made, hidden];
          else yield* settleChange(installed, fault.meanwhile, made, hidden);
        } else {
          const outer = yield* fault === undefined ? Effect.exit(change) : withFault(fault, change);
          exit = Exit.isSuccess(outer) ? outer.value : outer;
        }
        if (exit !== undefined && Exit.isFailure(exit)) {
          const defect = Cause.squash(exit.cause);
          if (defect instanceof Error && defect.message.startsWith(BROKEN)) throw defect;
          demand(unsettled || hidden !== undefined, "it failed for no reason", String(defect));
        } else if (exit !== undefined) {
          if (action.do === "install") model.install(action.package, action.folder);
          else if (action.do === "install-again")
            model.install(installed!.package, installed!.folder);
          else if (action.do === "remove") model.remove();
          else installed!.on = action.on;
        }
        if (late !== undefined) yield* settleChange(...late);
      });

    const start = (actions: ReadonlyArray<Action>, hidden?: string) =>
      run(
        Effect.gen(function* () {
          totals.starts += 1;
          yield* check(hidden);
          for (const action of actions) {
            yield* perform(action, hidden);
            yield* check(hidden);
          }
        }),
      );

    let actions: Action[] = [];
    const flush = Effect.suspend(() => {
      const now = actions;
      actions = [];
      return start(now);
    });
    for (const step of steps) {
      if (step.do !== "restart" && step.do !== "damage" && step.do !== "hide") {
        actions.push(step);
        continue;
      }
      yield* flush;
      unsettled = false;
      if (step.do === "damage" && model.installed !== undefined) {
        const [plugin] = (yield* read("plugins")).plugins ?? [];
        yield* Effect.promise(() =>
          NodeFSP.appendFile(
            NodePath.join(stateDir, "scient-plugins", plugin!.directory, "plugin.json"),
            " ",
          ),
        );
        model.installed.damaged = true;
      }
      if (step.do === "hide") {
        const path = NodePath.join(stateDir, FILES[step.file]);
        const text = yield* Effect.promise(() =>
          NodeFSP.readFile(path, "utf8").catch(() => undefined),
        );
        if (text === undefined) continue;
        yield* Effect.promise(() => NodeFSP.writeFile(path, HIDDEN));
        yield* start(step.steps, step.file);
        const copies = yield* Effect.promise(async () => {
          const names = (await NodeFSP.readdir(stateDir)).filter((name) =>
            name.startsWith(`${FILES[step.file]}.unreadable-`),
          );
          return Promise.all(
            [path, ...names.map((name) => NodePath.join(stateDir, name))].map((file) =>
              NodeFSP.readFile(file, "utf8"),
            ),
          );
        });
        demand(copies.includes(HIDDEN), "an unreadable file was replaced and not kept");
        yield* Effect.promise(() => NodeFSP.writeFile(path, text));
        unsettled = false;
      }
    }
    yield* flush;
    unsettled = false;
    // One clean start settles all; the next has nothing left to do.
    yield* start([]);
    yield* start([]);
  });

/** What goes wrong, if anything does. */
export const verdict = (steps: ReadonlyArray<Step>) =>
  play(steps).pipe(
    Effect.timeoutOrElse({
      duration: "60 seconds",
      orElse: () => Effect.die(new Error("It hangs.")),
    }),
    Effect.exit,
    Effect.map((exit) =>
      Exit.isSuccess(exit) ? undefined : Cause.pretty(exit.cause).slice(0, 3000),
    ),
    Effect.ensuring(Effect.promise(deleteTemporaryFolders)),
  );

/** Leaves out steps and failures while it still goes wrong. */
export const shortest = (steps: ReadonlyArray<Step>) =>
  Effect.gen(function* () {
    let current = steps;
    for (let changed = true; changed;) {
      changed = false;
      for (let at = current.length - 1; at >= 0; at -= 1) {
        const step = current[at]!;
        for (const instead of [
          [],
          ...("fault" in step && step.fault !== undefined ? [[{ ...step, fault: undefined }]] : []),
        ]) {
          const shorter = current.toSpliced(at, 1, ...(instead as Step[]));
          if ((yield* verdict(shorter)) === undefined) continue;
          current = shorter;
          changed = true;
          break;
        }
      }
    }
    return current;
  });
