import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { WhatsAppTalkStatus } from "@t3tools/contracts/scient/whatsapp";
import { useGT } from "gt-react";
import { type ReactNode, useEffect, useRef, useState } from "react";

import { CollapsibleSectionHeader } from "../../components/ui/collapsible-section-header";
import { orderWhatsAppConversations } from "./WhatsAppSendButton";
import { useWhatsAppTalkStatus } from "./whatsAppTalkState";

type Thread = EnvironmentThreadShell;

export interface WhatsAppSidebarLayout {
  readonly home: Thread | null;
  readonly groups: readonly Thread[];
  readonly direct: readonly Thread[];
  /** The project's other threads, such as ones started with `/new`. */
  readonly other: readonly Thread[];
  /** Threads the last status did not name, so a new conversation may have started since. */
  readonly unnamed: readonly string[];
}

const byRecent = (a: Thread, b: Thread) => b.updatedAt.localeCompare(a.updatedAt);

/** The WhatsApp project's threads by the chat each one answers. */
function whatsAppSidebarLayout(
  threads: readonly Thread[],
  conversations: NonNullable<WhatsAppTalkStatus["conversations"]>,
): WhatsAppSidebarLayout {
  const kindById = new Map<string, "home" | "group" | "direct">();
  for (const conversation of orderWhatsAppConversations(conversations)) {
    // A thread several chats share is listed once, under the first of them.
    if (conversation.threadId && !kindById.has(conversation.threadId))
      kindById.set(conversation.threadId, conversation.kind);
  }
  let home: Thread | null = null;
  const groups: Thread[] = [];
  const direct: Thread[] = [];
  const other: Thread[] = [];
  for (const thread of [...threads].sort(byRecent)) {
    const kind = kindById.get(thread.id);
    if (kind === "home" && home === null) home = thread;
    else if (kind === "group") groups.push(thread);
    else if (kind === "direct") direct.push(thread);
    else other.push(thread);
  }
  return {
    home,
    groups,
    direct,
    other,
    unnamed: other.filter((thread) => !kindById.has(thread.id)).map((thread) => thread.id),
  };
}

/**
 * The layout for a sidebar scoped to exactly the linked account's WhatsApp project, or null so
 * the normal sidebar stays. A thread the status did not name asks the server once whether it
 * is a new conversation.
 */
export function useWhatsAppSidebar(input: {
  readonly projectRef: {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  } | null;
  readonly threads: readonly Thread[];
}) {
  const { talk, refresh } = useWhatsAppTalkStatus(input.projectRef?.environmentId ?? null);
  const ref = input.projectRef;
  const active =
    ref !== null &&
    talk?.enabled === true &&
    talk.homeProjectId === ref.projectId &&
    (talk.conversations?.length ?? 0) > 0;
  const layout =
    active && ref
      ? whatsAppSidebarLayout(
          input.threads.filter(
            (thread) =>
              thread.environmentId === ref.environmentId &&
              thread.projectId === ref.projectId &&
              thread.archivedAt === null,
          ),
          talk.conversations ?? [],
        )
      : null;
  const asked = useRef(new Set<string>());
  const unnamedKey = layout?.unnamed.join("\n") ?? "";
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a thread the server has not named yet may be a new WhatsApp chat; ask once per thread
  useEffect(() => {
    const fresh = unnamedKey ? unnamedKey.split("\n").filter((id) => !asked.current.has(id)) : [];
    if (!fresh.length) return;
    for (const id of fresh) asked.current.add(id);
    refresh();
  }, [unnamedKey, refresh]);
  const sections = useWhatsAppSections(layout);
  return layout ? { ...layout, ...sections } : null;
}

export function useWhatsAppSections(layout: WhatsAppSidebarLayout | null) {
  const [open, setOpen] = useState({ groups: true, direct: true, other: true });
  const toggle = (section: keyof typeof open) =>
    setOpen((current) => ({ ...current, [section]: !current[section] }));
  const visible: Thread[] = layout
    ? [
        ...(layout.home ? [layout.home] : []),
        ...(open.groups ? layout.groups : []),
        ...(open.direct ? layout.direct : []),
        ...(open.other ? layout.other : []),
      ]
    : [];
  return { open, toggle, visible };
}

/** Home pinned at the top, then groups, then direct chats under a header that folds. */
export function WhatsAppSidebarView({
  layout,
  renderRow,
}: {
  readonly layout: WhatsAppSidebarLayout & ReturnType<typeof useWhatsAppSections>;
  readonly renderRow: (thread: Thread) => ReactNode;
}) {
  const gt = useGT();
  const { open, toggle } = layout;
  const header = (label: string, count: number, open: boolean, toggle: () => void) => (
    <li className="mx-0.5 mt-2 list-none">
      <CollapsibleSectionHeader
        expanded={open}
        onClick={toggle}
        accessory={<span className="font-normal tabular-nums">{count}</span>}
      >
        {label}
      </CollapsibleSectionHeader>
    </li>
  );
  return (
    <ul
      role="presentation"
      data-testid="whatsapp-sidebar"
      className="relative flex flex-1 flex-col gap-px"
    >
      {layout.home ? renderRow(layout.home) : null}
      {layout.groups.length ? (
        <>
          {header(
            gt({ context: "WhatsApp sidebar section" })`Groups`,
            layout.groups.length,
            open.groups,
            () => toggle("groups"),
          )}
          {open.groups ? layout.groups.map((thread) => renderRow(thread)) : null}
        </>
      ) : null}
      {layout.direct.length ? (
        <>
          {header(
            gt({ context: "WhatsApp sidebar section" })`Direct`,
            layout.direct.length,
            open.direct,
            () => toggle("direct"),
          )}
          {open.direct ? layout.direct.map((thread) => renderRow(thread)) : null}
        </>
      ) : null}
      {layout.other.length ? (
        <>
          {header(
            gt({ context: "WhatsApp sidebar section" })`Other threads`,
            layout.other.length,
            open.other,
            () => toggle("other"),
          )}
          {open.other ? layout.other.map((thread) => renderRow(thread)) : null}
        </>
      ) : null}
    </ul>
  );
}
