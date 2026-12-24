import { useState } from "react";
import type {
  ScientSourcesOrganizeRequest,
  ScientSourcesOverviewResult,
} from "@t3tools/contracts/scientSources";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, Var, useGT, useMessages } from "gt-react";
import { ChevronDown, ChevronRight, Folder, Pin, Plus, Pencil } from "lucide-react";
import { projectEnvironment } from "../../state/projects";
import {
  isSameOrInsideProjectPath,
  isWindowsAbsolutePath,
  normalizeProjectPathForDispatch,
} from "@t3tools/shared/path";
import { newProjectId } from "../../lib/utils";
import { useAtomCommand } from "../../state/use-atom-command";
import { useProjects } from "~/state/entities";
import { Button } from "../../components/ui/button";
import { NativeSelect } from "../../components/ui/select";
import { Input } from "../../components/ui/input";
import { Checkbox } from "../../components/ui/checkbox";
import { Popover, PopoverTrigger, PopoverPopup } from "../../components/ui/popover";
import { toastManager } from "../../components/ui/toast";
import type { MessageResolver } from "~/i18n/messages";
import { organizeScientSources } from "./client";
import { sourcesErrorMessage } from "./errorMessage";
import { SourceRow, type SourceRowContext } from "./SourceRow";
import { SourceCard } from "./SourceCards";
import { ScrollArea } from "../../components/ui/scroll-area";
import { SOURCES_COLUMN } from "./PanelChrome";

type Node = NonNullable<ScientSourcesOverviewResult["libraries"]>[number];
type RecordRow = ScientSourcesOverviewResult["records"][number];
export type LibraryTarget = { root: string; owner: string; title: string; source?: string };
export function branches(nodes: readonly Node[], start: string) {
  const children = new Map<string, Node[]>();
  for (const n of nodes)
    if (n.id !== ".") {
      const list = children.get(n.parent) ?? [];
      list.push(n);
      children.set(n.parent, list);
    }
  const result: { node: Node; depth: number; path: string; ids: Set<string> }[] = [];
  function visit(node: Node, depth: number, path: string) {
    const ids = new Set(node.sourceIds);
    result.push({ node, depth, path, ids });
    for (const child of children.get(node.id) ?? [])
      for (const id of visit(child, depth + 1, depth ? path + " / " + child.name : child.name))
        ids.add(id);
    return ids;
  }
  const root = nodes.find((n) => n.id === start);
  if (root) visit(root, 0, root.name);
  return result;
}

/** Where opening a list leads: a project inside this one opens as itself, with its own lists. */
export function libraryTarget(
  nodes: readonly Node[],
  node: Node,
  target: LibraryTarget,
): LibraryTarget {
  if (node.projectId === undefined)
    return { owner: target.owner, title: target.title, root: node.root };
  // A grouped view names its nodes by path; the project keeps its own title.
  let project = nodes.find((n) => n.id === node.id) ?? node;
  for (;;) {
    const above = nodes.find((n) => n.id === project.parent);
    if (above?.projectId !== node.projectId) break;
    project = above;
  }
  return { owner: project.root, title: project.name, root: node.root };
}

/**
 * Where a file of `project` is from `workspace`, as a prefix ending in `/`: empty for the same
 * folder, null when the project is not inside it and its files cannot be opened there.
 */
export function pathPrefixIn(workspace: string, project: string): string | null {
  if (!isSameOrInsideProjectPath(workspace, project)) return null;
  const inside = normalizeProjectPathForDispatch(project)
    .slice(normalizeProjectPathForDispatch(workspace).length)
    .split(isWindowsAbsolutePath(project) ? /[\\/]/u : "/")
    .filter(Boolean);
  return inside.map((part) => part + "/").join("");
}

/** Projects under the nearest one whose folder holds them, each group in the order given. */
export function projectTree<P extends { readonly workspaceRoot: string }>(projects: readonly P[]) {
  const holds = (outer: P, inner: P) =>
    isSameOrInsideProjectPath(outer.workspaceRoot, inner.workspaceRoot) &&
    !isSameOrInsideProjectPath(inner.workspaceRoot, outer.workspaceRoot);
  const inside = new Map<P | null, P[]>();
  for (const project of projects) {
    let nearest: P | null = null;
    // Of two entries for one folder, the first holds what is inside it.
    for (const other of projects)
      if (holds(other, project) && (!nearest || holds(nearest, other))) nearest = other;
    inside.set(nearest, [...(inside.get(nearest) ?? []), project]);
  }
  const result: { project: P; depth: number }[] = [];
  const visit = (parent: P | null, depth: number) => {
    for (const project of inside.get(parent) ?? []) {
      result.push({ project, depth });
      visit(project, depth + 1);
    }
  };
  visit(null, 0);
  return result;
}

export async function filePapers(
  environmentId: EnvironmentId,
  roots: readonly string[],
  ids: readonly string[],
  refresh: () => Promise<unknown>,
  messages: { added: string; undo: string; failed: string; unchanged: string },
  m: MessageResolver,
) {
  const undo: {
    root: string;
    changes: Extract<ScientSourcesOrganizeRequest["change"], { action: "change-pins" }>["changes"];
  }[] = [];
  let partial = false;
  try {
    for (const root of roots) {
      const result = await organizeScientSources(environmentId, {
        root,
        change: {
          action: "change-pins",
          withUndo: true,
          changes: ids.map((sourceId) => ({ action: "pin" as const, sourceId })),
        },
      });
      const changes =
        result.pinChanges?.flatMap(({ outcome, pin }) =>
          outcome === "pinned" && pin?.pinnedAt
            ? [
                {
                  action: "unpin" as const,
                  citationKey: pin.citationKey,
                  expectedSourceId: pin.sourceId,
                  expectedPinnedAt: pin.pinnedAt,
                },
              ]
            : [],
        ) ?? [];
      if (changes.length) undo.push({ root, changes });
      if (
        !result.pinChanges ||
        result.pinChanges.some((x) => x.outcome !== "pinned" && x.outcome !== "existing")
      )
        throw new Error(messages.failed);
    }
  } catch (error) {
    if (!undo.length) throw error;
    partial = true;
  } finally {
    if (undo.length)
      toastManager.add({
        type: partial ? "error" : "success",
        title: partial ? messages.failed : messages.added,
        actionProps: {
          children: messages.undo,
          onClick: async () => {
            try {
              let stale = false;
              for (const { root, changes } of undo) {
                const result = await organizeScientSources(environmentId, {
                  root,
                  change: { action: "change-pins", changes },
                });
                if (result.pinChanges?.some((change) => change.outcome === "stale")) stale = true;
              }
              if (stale) throw new Error(messages.unchanged);
            } catch (error) {
              toastManager.add({
                type: "error",
                title: messages.failed,
                description: sourcesErrorMessage(error, m),
              });
            } finally {
              await refresh();
            }
          },
        },
      });
    await refresh();
  }
}
export function LibraryGroups(props: {
  dragging: boolean;
  menu: (record: RecordRow, anchor: { x: number; y: number }, node: Node) => void;
  drop: (root: string) => void;
  nodes: readonly Node[];
  records: readonly RecordRow[];
  cards: boolean;
  row: SourceRowContext;
  open: (node: Node, id: string) => void;
  footer: React.ReactNode;
}) {
  const [closed, setClosed] = useState(new Set<string>());
  const rank = new Map(props.records.map((r, i) => [r.sourceId, i]));
  return (
    <ScrollArea className="min-h-0 flex-1">
      <div className={SOURCES_COLUMN}>
        {props.nodes.map((node) => {
          const rows = node.sourceIds
            .flatMap((id) => {
              const i = rank.get(id);
              return i === undefined ? [] : [i];
            })
            .sort((a, b) => a - b);
          if (!rows.length && !props.dragging) return null;
          const row = {
            ...props.row,
            membership: undefined,
            onShowMenu: (record: RecordRow, anchor: { x: number; y: number }) =>
              props.menu(record, anchor, node),
            onOpenDetails: (id: string) => props.open(node, id),
          };
          const collapsed = closed.has(node.id);
          return (
            <section
              key={node.id}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes("application/x-scient-source")) {
                  e.preventDefault();
                  e.currentTarget.dataset.over = "yes";
                }
              }}
              onDragLeave={(e) => delete e.currentTarget.dataset.over}
              className="data-[over=yes]:bg-accent"
              onDrop={(e) => {
                delete e.currentTarget.dataset.over;
                if (e.dataTransfer.types.includes("application/x-scient-source")) {
                  e.preventDefault();
                  e.stopPropagation();
                  props.drop(node.root);
                }
              }}
            >
              <div className="mx-2 mt-2 flex items-center gap-1">
                <Button
                  variant="ghost"
                  size="xs"
                  aria-expanded={!collapsed}
                  onClick={() => {
                    const next = new Set(closed);
                    if (collapsed) next.delete(node.id);
                    else next.add(node.id);
                    setClosed(next);
                  }}
                >
                  {collapsed ? <ChevronRight /> : <ChevronDown />}
                  {node.name} <span className="text-muted-foreground">{rows.length}</span>
                </Button>
                <span className="h-px flex-1 bg-border" />
              </div>
              {!collapsed && (
                <div
                  className={
                    props.cards
                      ? "grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-3 p-3"
                      : "divide-y divide-border px-3"
                  }
                >
                  {rows.map((i) => {
                    const record = props.records[i]!;
                    return props.cards ? (
                      <SourceCard key={record.sourceId} row={row} record={record} />
                    ) : (
                      <SourceRow key={record.sourceId} row={row} record={record} />
                    );
                  })}
                </div>
              )}
            </section>
          );
        })}
        {props.footer}
      </div>
    </ScrollArea>
  );
}

export interface NavigatorProps {
  environmentId: EnvironmentId;
  target: LibraryTarget;
  nodes: readonly Node[];
  direct: boolean;
  group: boolean;
  pinned: boolean;
  write: boolean;
  select: (t: LibraryTarget) => void;
  toggleDirect: () => void;
  toggleGroup: () => void;
  togglePin: () => void;
  refresh: () => Promise<unknown>;
  selection: readonly string[];
  dragging: boolean;
  stop: () => void;
}
export function LibraryNavigator({
  config: c,
  inline = false,
  create = false,
}: {
  config: NavigatorProps;
  inline?: boolean;
  create?: boolean;
}) {
  const gt = useGT();
  const m = useMessages();
  const createProject = useAtomCommand(projectEnvironment.create, { reportFailure: false });
  const [confirm, setConfirm] = useState<"promote" | "move" | null>(null);
  const inTree = new Set(c.nodes.flatMap((n) => n.projectId ?? []));
  const projects = useProjects().filter(
    (p) =>
      !p.isScratch &&
      p.environmentId === c.environmentId &&
      p.workspaceRoot !== c.target.owner &&
      !inTree.has(p.id),
  );
  const [open, setOpen] = useState(create);
  const [query, setQuery] = useState("");
  const [edit, setEdit] = useState<Node | null | "new">(create ? "new" : null);
  const [busy, setBusy] = useState(false);
  const [destinations, setDestinations] = useState(new Set<string>());
  const active = c.nodes.find((n) => n.root === c.target.root);
  const [name, setName] = useState("");
  const [folder, setFolder] = useState("");
  const [bib, setBib] = useState(false);
  const [parent, setParent] = useState(active?.id ?? ".");
  const [collapsed, setCollapsed] = useState(new Set<string>());
  const tree = branches(c.nodes, ".");
  const close = () => {
    setConfirm(null);
    setEdit(null);
    setOpen(false);
    setQuery("");
    setDestinations(new Set());
    c.stop();
  };
  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
      await c.refresh();
      close();
    } catch (error) {
      toastManager.add({
        type: "error",
        title: gt`Could not update libraries`,
        description: sourcesErrorMessage(error, m),
      });
    }
    setBusy(false);
  };
  const save = (remove = false) =>
    run(async () => {
      await organizeScientSources(c.environmentId, {
        root: c.target.owner,
        change: {
          action: "edit-library",
          name,
          parent,
          ...(edit && edit !== "new" ? { id: edit.id } : {}),
          folder: folder.trim() || null,
          bibliography: !!folder.trim() && bib,
          remove,
        },
      });
      if (remove && edit && edit !== "new" && edit.id === active?.id)
        c.select({ ...c.target, root: c.target.owner });
    });
  const file = (roots: readonly string[]) =>
    run(() =>
      filePapers(
        c.environmentId,
        roots,
        c.selection,
        c.refresh,
        {
          added: gt`Added to libraries`,
          undo: gt`Undo`,
          failed: gt`Check library memberships`,
          unchanged: gt`Changed papers were kept.`,
        },
        m,
      ),
    );
  const destination = c.nodes.find((n) => destinations.has(n.root));
  const move = () =>
    run(async () => {
      if (!destination) return;
      await organizeScientSources(c.environmentId, {
        root: c.target.root,
        change: { action: "move-papers", destination: destination.id, sourceIds: c.selection },
      });
    });
  const promote = () =>
    run(async () => {
      if (!edit || edit === "new") return;
      const result = await organizeScientSources(c.environmentId, {
        root: c.target.owner,
        change: { action: "promote-library", id: edit.id },
      });
      if (!result.promotedFolder) throw new Error(gt`Could not initialize this project.`);
      c.select({ ...c.target, root: c.target.owner });
      const project = await createProject({
        environmentId: c.environmentId,
        input: {
          projectId: newProjectId(),
          title: edit.name,
          workspaceRoot: result.promotedFolder,
          createWorkspaceRootIfMissing: false,
          defaultModelSelection: null,
        },
      });
      if (project._tag === "Failure")
        throw new Error(gt`The folder is now a project. Open it with Add project.`);
    });
  const show = (node: Node) => {
    c.select(libraryTarget(c.nodes, node, c.target));
    close();
  };
  const toggle = (id: string) => {
    const next = new Set(collapsed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setCollapsed(next);
  };
  const matches = (s: string) => s.toLowerCase().includes(query.trim().toLowerCase());
  const byId = new Map(c.nodes.map((node) => [node.id, node]));
  const visible = (node: Node) => {
    if (query) return true;
    let cur = node;
    while (cur.id !== ".") {
      if (collapsed.has(cur.parent)) return false;
      const next = byId.get(cur.parent);
      if (!next) break;
      cur = next;
    }
    return true;
  };
  const descendants =
    edit && edit !== "new"
      ? new Set(branches(c.nodes, edit.id).map((t) => t.node.id))
      : new Set<string>();
  const body = confirm ? (
    <div className="flex flex-col gap-3 text-xs">
      {confirm === "promote" ? (
        <T>
          Set up the linked folder as a separate project? Its reading list, notes and reviews will
          belong to the new project.
        </T>
      ) : (
        <T>
          Move the selected papers and their notes from <Var name="from">{active?.name}</Var> to{" "}
          <Var name="to">{destination?.name}</Var>? This removes them from the original
          bibliography. Papers with unresolved citations cannot move.
        </T>
      )}
      <div className="flex gap-1">
        <Button size="xs" variant="ghost" onClick={() => setConfirm(null)}>
          <T>Cancel</T>
        </Button>
        <Button
          size="xs"
          disabled={busy}
          onClick={() => void (confirm === "promote" ? promote() : move())}
        >
          {confirm === "promote" ? gt`Create project` : gt`Move papers`}
        </Button>
      </div>
    </div>
  ) : edit ? (
    <form
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Input
        size="sm"
        required
        placeholder={gt`Library name`}
        aria-label={gt`Library name`}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <label className="text-xs">
        <T>Parent library</T>
        <NativeSelect size="sm" value={parent} onChange={(e) => setParent(e.target.value)}>
          {tree
            .filter((t) => !descendants.has(t.node.id) && t.node.projectId === undefined)
            .map((t) => (
              <option key={t.node.id} value={t.node.id}>
                {t.path}
              </option>
            ))}
        </NativeSelect>
      </label>
      <Input
        size="sm"
        placeholder={gt`Project folder (optional)`}
        aria-label={gt`Project folder`}
        value={folder}
        onChange={(e) => setFolder(e.target.value)}
      />
      <label className="flex items-center gap-2 text-xs">
        <Checkbox
          disabled={!folder.trim()}
          checked={!!folder.trim() && bib}
          onCheckedChange={(v) => setBib(!!v)}
        />
        <T>Manage bibliography in this folder</T>
      </label>
      {edit !== "new" && edit.folder && !c.nodes.some((n) => n.parent === edit.id) && (
        <Button type="button" variant="ghost" size="xs" onClick={() => setConfirm("promote")}>
          <T>Convert to project…</T>
        </Button>
      )}
      <div className="flex flex-wrap items-center justify-end gap-1">
        {edit !== "new" && edit.sourceIds.length === 0 && descendants.size === 1 && (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busy}
            onClick={() => void save(true)}
          >
            <T>Delete empty library</T>
          </Button>
        )}
        <Button type="button" variant="ghost" size="xs" onClick={close}>
          <T>Cancel</T>
        </Button>
        <Button size="xs" disabled={busy || !name.trim()} type="submit">
          <T>Save</T>
        </Button>
      </div>
    </form>
  ) : (
    <div className="flex min-w-0 flex-col gap-1">
      <Input
        size="sm"
        type="search"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={gt`Search libraries`}
        aria-label={gt`Search libraries`}
      />
      <div className="max-h-64 overflow-y-auto">
        {tree.map(({ node, depth, path, ids }) => {
          if (!visible(node)) return null;
          const children = c.nodes.some((n) => n.id !== "." && n.parent === node.id);

          if (!matches(path)) return null;
          return (
            <div
              key={node.id}
              style={{ paddingInlineStart: Math.min(depth, 6) * 12 }}
              className="flex items-center rounded-md data-[over=yes]:bg-accent focus-within:bg-accent hover:bg-accent"
              onDragOver={(e) => {
                if (c.dragging) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = "copy";
                  e.currentTarget.dataset.over = "yes";
                }
              }}
              onDragLeave={(e) => delete e.currentTarget.dataset.over}
              onDragEnter={() => {
                if (c.dragging && collapsed.has(node.id)) toggle(node.id);
              }}
              onDrop={(e) => {
                if (!c.dragging) return;
                e.preventDefault();
                e.stopPropagation();
                void file([node.root]);
              }}
            >
              {children ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={node.name}
                  aria-expanded={!collapsed.has(node.id)}
                  onClick={() => toggle(node.id)}
                >
                  {collapsed.has(node.id) ? <ChevronRight /> : <ChevronDown />}
                </Button>
              ) : (
                <Folder className="mx-1 size-3.5 text-muted-foreground" />
              )}
              {c.selection.length > 0 && c.write && (
                <Checkbox
                  aria-label={gt`Add to ${{ name: node.name }}`}
                  checked={destinations.has(node.root)}
                  onCheckedChange={(v) => {
                    const next = new Set(destinations);
                    if (v) next.add(node.root);
                    else next.delete(node.root);
                    setDestinations(next);
                  }}
                />
              )}
              <div className="min-w-0 flex-1">
                <Button
                  variant={active?.id === node.id ? "secondary" : "ghost"}
                  size="xs"
                  className="max-w-full"
                  onClick={() => show(node)}
                >
                  <span className="truncate">{query ? path : node.name}</span>
                  <span className="text-muted-foreground">{ids.size}</span>
                </Button>
              </div>
              {node.id !== "." && node.projectId === undefined && c.write && (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Edit ${{ name: node.name }}`}
                  onClick={() => {
                    setEdit(node);
                    setName(node.name);
                    setParent(node.parent);
                    setFolder(node.folder ?? "");
                    setBib(!!node.bibliography);
                  }}
                >
                  <Pencil />
                </Button>
              )}
            </div>
          );
        })}
        {projectTree(projects)
          .filter(({ project }) => matches(project.title))
          .map(({ project: p, depth }) => (
            <div
              key={p.id}
              style={{ paddingInlineStart: query ? 4 : 4 + Math.min(depth, 6) * 12 }}
              className="flex items-center gap-2 pe-1"
              onDragOver={(e) => {
                if (c.dragging && c.write) e.preventDefault();
              }}
              onDrop={(e) => {
                if (!c.dragging || !c.write) return;
                e.preventDefault();
                e.stopPropagation();
                void file([p.workspaceRoot]);
              }}
            >
              {c.selection.length > 0 && c.write && (
                <Checkbox
                  aria-label={gt`Add to ${{ name: p.title }}`}
                  checked={destinations.has(p.workspaceRoot)}
                  onCheckedChange={(v) => {
                    const next = new Set(destinations);
                    if (v) next.add(p.workspaceRoot);
                    else next.delete(p.workspaceRoot);
                    setDestinations(next);
                  }}
                />
              )}
              <Button
                size="xs"
                variant="ghost"
                onClick={() => {
                  c.select({ root: p.workspaceRoot, owner: p.workspaceRoot, title: p.title });
                  close();
                }}
              >
                <Folder />
                {p.title}
              </Button>
            </div>
          ))}
      </div>
      {destinations.size > 0 && (
        <Button size="xs" disabled={busy} onClick={() => void file([...destinations])}>
          <T>Add to selected libraries</T>
        </Button>
      )}
      {destinations.size === 1 &&
        destination &&
        destination.root !== c.target.root &&
        destination.projectId === undefined &&
        c.selection.length > 0 &&
        c.selection.every((id) => active?.sourceIds.includes(id)) && (
          <Button size="xs" variant="ghost" onClick={() => setConfirm("move")}>
            <T>Move instead…</T>
          </Button>
        )}
      {c.nodes.some((n) => n.id !== "." && n.parent === active?.id) && (
        <>
          <label className="flex items-center gap-2 px-2 py-1 text-xs">
            <Checkbox checked={!c.direct} onCheckedChange={c.toggleDirect} />
            <T>Include sublibraries</T>
          </label>
          <label className="flex items-center gap-2 px-2 py-1 text-xs">
            <Checkbox checked={c.group} onCheckedChange={c.toggleGroup} />
            <T>Group by library</T>
          </label>
        </>
      )}
      <div className="flex justify-between">
        {c.write && (
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              setEdit("new");
              setName("");
              setFolder("");
              setBib(false);
              setParent(active?.id ?? ".");
            }}
          >
            <Plus />
            <T>New sublibrary</T>
          </Button>
        )}
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Pin library navigator`}
          aria-pressed={c.pinned}
          onClick={() => {
            c.togglePin();
            close();
          }}
        >
          <Pin />
        </Button>
      </div>
    </div>
  );
  if (inline) return body;
  return (
    <Popover
      open={open}
      onOpenChange={(v) => {
        if (v) setOpen(true);
        else close();
      }}
    >
      <PopoverTrigger render={<Button size="xs" variant="ghost" />}>
        <span className="truncate">{active?.name ?? c.target.title}</span>
        <ChevronDown />
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72">
        {body}
      </PopoverPopup>
    </Popover>
  );
}
