import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, CheckIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";
import { flushSync } from "react-dom";
import { Link } from "@tanstack/react-router";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";

import { ServerUpdateErrorText, type ServerUpdateTarget } from "~/components/ServerUpdateAction";
import type {
  UpdateEverythingMachine,
  UpdateEverythingRow,
} from "~/components/sidebar/updateEverything.logic";
import { useUpdateEverythingRun } from "~/components/sidebar/updateEverythingRun";
import {
  Popover,
  PopoverCreateHandle,
  PopoverPopup,
  PopoverTrigger,
} from "~/components/ui/popover";
import { SidebarMenuItem } from "~/components/ui/sidebar";
import { stackedThreadToast, toastManager } from "~/components/ui/toast";
import { cn } from "~/lib/utils";
import {
  isUpdateRunActive,
  otherUpdateProgressLabel,
  otherUpdateVersionLabel,
  stopsThreadsLabel,
  type OtherServerUpdate,
  type OtherUpdateRow,
  type OtherUpdatesCircleState,
} from "./otherUpdates.logic";
import { UpdateTextButton } from "./UpdateTextButton";
import { confirmServerStops, useOtherUpdates } from "./useOtherUpdates";
import { OTHER_UPDATES_TONE } from "./otherUpdatesTone";

/** How long the finished check stays before the circle steps aside. */
const OTHER_UPDATES_DONE_VISIBLE_MS = 2_500;

type CircleState = OtherUpdatesCircleState | "skipped";

const CIRCLE_LABELS: Record<CircleState, string> = {
  idle: msg("Other updates available"),
  updating: msg("Other updates in progress"),
  failed: msg("Other update failed"),
  skipped: msg("Server update skipped"),
  done: msg("Other updates done"),
};

const CIRCLE_TONES: Record<CircleState, string> = {
  idle: OTHER_UPDATES_TONE,
  updating: OTHER_UPDATES_TONE,
  skipped: OTHER_UPDATES_TONE,
  failed:
    "bg-red-100 text-red-700 hover:bg-red-200 dark:bg-red-400/22 dark:text-red-300 dark:hover:bg-red-400/30",
  done: "bg-green-100 text-green-700 dark:bg-green-400/20 dark:text-green-300",
};

/** In the icon rail, the waiting circle is a faint fill inside a dashed ring. */
const RAIL_IDLE_TONE =
  "border border-dashed border-blue-500/60 bg-blue-500/2 text-blue-600 hover:bg-blue-500/8 dark:border-blue-300/55 dark:bg-blue-400/3 dark:text-blue-300 dark:hover:bg-blue-400/10";

function ExclamationGlyph() {
  return (
    <svg aria-hidden="true" className="size-3" fill="none" viewBox="0 0 24 24">
      <path d="M12 6v8M12 18h.01" stroke="currentColor" strokeLinecap="round" strokeWidth={3} />
    </svg>
  );
}

/** `large` fits the rail's 24px circle; otherwise the 20px one. */
function ProgressRing({ large }: { readonly large: boolean }) {
  return (
    <svg
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute -inset-0.5 animate-spin motion-reduce:animate-none",
        large ? "size-7" : "size-6",
      )}
      fill="none"
      viewBox="0 0 24 24"
    >
      <circle cx="12" cy="12" r="11" stroke="currentColor" strokeOpacity={0.25} strokeWidth={1.5} />
      <path
        d="M12 1a11 11 0 0 1 9.53 5.5"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth={1.5}
      />
    </svg>
  );
}

const MUTED = "shrink-0 text-muted-foreground tabular-nums";

/** The question an action asks before it stops running threads, announced when it appears. */
function AskText({
  id,
  asking,
  stops,
  className,
}: {
  readonly id: string;
  readonly asking: boolean;
  readonly stops: number;
  readonly className: string;
}) {
  const messages = useMessages();
  return (
    <span
      aria-live="polite"
      className={asking ? className : "sr-only"}
      data-other-update-ask={asking || undefined}
      id={id}
    >
      {asking ? stopsThreadsLabel(stops, messages) : null}
    </span>
  );
}

/**
 * An action that stops running threads asks once before it runs. The question describes the
 * button, so it reaches screen readers before the second press. Given `askId`, the caller shows
 * the question elsewhere; otherwise it sits beside the button.
 */
function AskingAction({
  label,
  stops,
  asking,
  onAsk,
  onRun,
  askId,
  emphasis = false,
}: {
  readonly label: string;
  readonly stops: number;
  readonly asking: boolean;
  readonly onAsk: () => void;
  readonly onRun: () => void;
  readonly askId?: string;
  readonly emphasis?: boolean;
}) {
  const ownAskId = useId();
  const describedBy = askId ?? ownAskId;
  return (
    <span className="flex min-w-0 items-center gap-2.5">
      {askId === undefined ? (
        <AskText asking={asking} className={MUTED} id={ownAskId} stops={stops} />
      ) : null}
      <UpdateTextButton
        aria-describedby={asking ? describedBy : undefined}
        emphasis={emphasis}
        onClick={stops > 0 && !asking ? onAsk : onRun}
      >
        {label}
      </UpdateTextButton>
    </span>
  );
}

function RowEnd({
  row,
  busy,
  stops,
  asking,
  askId,
  onAsk,
  onUpdate,
  onRetry,
}: {
  readonly row: OtherUpdateRow;
  /** Where the row shows its question, on its own line below the row. */
  readonly askId: string;
  /** A server whose machine is still updating a provider; it updates once that is done. */
  readonly busy: boolean;
  readonly stops: number;
  readonly asking: boolean;
  readonly onAsk: () => void;
  readonly onUpdate: () => void;
  readonly onRetry: () => void;
}) {
  const gt = useGT();
  const muted = MUTED;
  switch (row.state.status) {
    case "idle":
      return busy ? (
        <span className={muted}>
          <T context="update status">waiting</T>
        </span>
      ) : (
        <AskingAction
          askId={askId}
          asking={asking}
          label={gt({ context: "verb, installs this update" })`Update`}
          stops={stops}
          onAsk={onAsk}
          onRun={onUpdate}
        />
      );
    case "updating":
      return <span className={muted}>{otherUpdateProgressLabel(row.state.progress)}</span>;
    case "waiting":
      return (
        <span className={muted}>
          <T>waiting for idle</T>
        </span>
      );
    case "failed":
      return row.state.retry && busy ? (
        <span className={muted}>
          <T context="update status">waiting</T>
        </span>
      ) : row.state.retry ? (
        <AskingAction
          askId={askId}
          asking={asking}
          label={gt`Retry`}
          stops={stops}
          onAsk={onAsk}
          onRun={onRetry}
        />
      ) : (
        <span className="shrink-0 text-destructive">
          <T context="update status">failed</T>
        </span>
      );
    case "done":
      return (
        <span className={muted}>
          <T context="update status">done</T>
        </span>
      );
  }
}

/** A card row; its question gets a line of its own, so the action keeps the shared right edge. */
function OtherUpdateRowItem({
  row,
  busy,
  stops,
  asking,
  onAsk,
  onUpdate,
  onRetry,
}: Omit<Parameters<typeof RowEnd>[0], "askId">) {
  const gt = useGT();
  const askId = useId();
  const instanceId =
    row.item.kind === "provider"
      ? row.item.instanceId
      : row.item.kind === "managed"
        ? row.item.target.instanceId
        : null;
  const secondary = [row.item.machine, otherUpdateVersionLabel(row.item)]
    .filter((part) => part !== null)
    .join(" · ");
  return (
    <li className="flex min-w-0 flex-col" data-other-update-row>
      <div className="flex min-h-5 items-center justify-between gap-3">
        <span className="min-w-0 truncate">{row.item.name}</span>
        <span className="flex shrink-0 items-center gap-2.5">
          {instanceId !== null ? (
            <Link
              aria-label={
                row.item.machine
                  ? gt`Open ${{ name: row.item.name }} settings on ${{ machine: row.item.machine }}`
                  : gt`Open ${{ name: row.item.name }} settings`
              }
              className="text-foreground/80 underline decoration-muted-foreground/60 underline-offset-3 hover:decoration-current"
              search={{ environmentId: row.item.environmentId, instanceId }}
              to="/settings/providers"
            >
              <T>Settings</T>
            </Link>
          ) : null}
          <RowEnd
            askId={askId}
            asking={asking}
            busy={busy}
            row={row}
            stops={stops}
            onAsk={onAsk}
            onRetry={onRetry}
            onUpdate={onUpdate}
          />
        </span>
      </div>
      {secondary ? (
        <span className="truncate text-muted-foreground tabular-nums">{secondary}</span>
      ) : null}
      {row.state.status === "failed" ? (
        <span className="break-words text-destructive">{row.state.reason}</span>
      ) : null}
      <AskText asking={asking} className="text-muted-foreground" id={askId} stops={stops} />
    </li>
  );
}

/**
 * The footer circle for updates other than this app's own: other machines' servers and apps,
 * one-click provider CLIs and Scient-managed runtimes. It stays until they are updated; its card lists
 * each one and updates them in place, since none of them restarts this app. By `placement`: beside
 * this app's update pill, its own footer item when that pill is absent, or the icon rail.
 */
export function SidebarOtherUpdates({
  servers,
  current,
  report,
  updateAll,
  placement = "pill",
}: {
  readonly servers: ReadonlyArray<OtherServerUpdate>;
  readonly report: {
    readonly hasRefusedServer: boolean;
    readonly rows: readonly UpdateEverythingRow[];
    readonly uncheckedProvidersNote: string | null;
  };
  /** Every server as it is now, so a pass's failure restored after a relaunch offers Retry. */
  readonly current: ReadonlyArray<UpdateEverythingMachine>;
  /**
   * A pass without this app, so it needs no confirmation. `admitServer` is asked again for
   * each server when its restart is due.
   */
  readonly updateAll: (admitServer: (target: ServerUpdateTarget) => boolean) => Promise<void>;
  readonly placement?: "pill" | "footer" | "rail";
}) {
  const gt = useGT();
  const messages = useMessages();
  const updates = useOtherUpdates(servers, current);
  const runActive = isUpdateRunActive(useUpdateEverythingRun());
  const [handle] = useState(() => PopoverCreateHandle());
  const triggerId = useId();
  const [open, setOpen] = useState(false);
  /** The row key, or "all", whose action is asking before it stops running threads. */
  const [asking, setAsking] = useState<string | null>(null);
  const { rows, forget, stoppedThreads, busy } = updates;
  // A server that refused this release has no Update button. Keep its reason reachable.
  const circle = updates.circle ?? (report.hasRefusedServer ? "skipped" : null);
  const doneKeys = rows.flatMap(({ item, state }) => (state.status === "done" ? [item.key] : []));
  const finishedKey = circle === "done" && !open ? doneKeys.join("\n") : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds the timer that forgets finished update entries after their visible dwell, cleared on unmount
  useEffect(() => {
    if (finishedKey === null) return;
    const timer = window.setTimeout(
      () => forget(finishedKey.split("\n")),
      OTHER_UPDATES_DONE_VISIBLE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [finishedKey, forget]);

  if (circle === null) {
    // The card unmounts with the circle, without reporting that it closed.
    if (open) setOpen(false);
    return null;
  }
  // What Update all would update now: rows offering an action, without machines still busy.
  const passRows = rows.filter(
    ({ item, state }) =>
      !busy(item) && (state.status === "idle" || (state.status === "failed" && state.retry)),
  );
  const canUpdateAll = !runActive && passRows.length > 0;
  const passServers = passRows.flatMap(({ item }) => (item.kind === "server" ? [item] : []));
  const updateAllStops = passServers.reduce((count, item) => count + stoppedThreads(item), 0);
  const runUpdateAll = async () => {
    // Each server restarts only if it would stop no more threads than the user saw now.
    const { admitServer } = confirmServerStops(passServers.map((item) => item.target));
    setAsking(null);
    const result = await settlePromise(() => updateAll(admitServer));
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: messages(msg("Could not update")),
          description:
            error instanceof Error ? error.message : messages(msg("An unexpected error occurred.")),
        }),
      );
    }
  };

  const control = (
    <Popover
      handle={handle}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setAsking(null);
          forget(doneKeys);
        }
      }}
    >
      <PopoverTrigger
        closeDelay={150}
        handle={handle}
        id={triggerId}
        openOnHover
        render={
          <button
            aria-label={messages(CIRCLE_LABELS[circle])}
            className={cn(
              "relative grid shrink-0 cursor-pointer place-items-center rounded-full outline-hidden ring-ring transition-colors focus-visible:ring-2 focus-visible:ring-inset",
              placement === "rail" ? "size-6" : "size-5",
              placement === "pill" && "me-1.5",
              placement === "rail" && circle === "idle" ? RAIL_IDLE_TONE : CIRCLE_TONES[circle],
            )}
            data-other-updates={circle}
            // Narrow footers fold their secondary actions to make room, as for the app pill.
            data-update-active
            type="button"
            onFocus={(event) => {
              // Hover-open popovers do not open on focus; keyboard users get the same card.
              if (event.currentTarget.matches(":focus-visible")) {
                flushSync(() => handle.open(triggerId));
              }
            }}
          />
        }
      >
        {circle === "updating" ? <ProgressRing large={placement === "rail"} /> : null}
        {circle === "failed" || circle === "skipped" ? (
          <ExclamationGlyph />
        ) : circle === "done" ? (
          <CheckIcon aria-hidden="true" className="size-3" strokeWidth={2.75} />
        ) : placement === "rail" ? (
          <ArrowDownIcon aria-hidden="true" className="size-3.5" strokeWidth={3} />
        ) : (
          <ArrowUpIcon aria-hidden="true" className="size-3" strokeWidth={2.6} />
        )}
      </PopoverTrigger>
      <PopoverPopup
        align="end"
        initialFocus={false}
        padding="compact"
        side={placement === "rail" ? "right" : "top"}
        width="sm"
      >
        <div className="flex flex-col gap-2.5 text-xs">
          <ul className="flex flex-col gap-2 empty:hidden">
            {rows.map((row) => (
              <OtherUpdateRowItem
                asking={asking === row.item.key}
                busy={busy(row.item)}
                key={row.item.key}
                row={row}
                stops={stoppedThreads(row.item)}
                onAsk={() => setAsking(row.item.key)}
                onRetry={() => {
                  setAsking(null);
                  updates.retry(row);
                }}
                onUpdate={() => {
                  setAsking(null);
                  updates.update(row.item);
                }}
              />
            ))}
          </ul>
          {report.rows.map((row) =>
            row.skipped === null ? null : (
              <p key={row.environmentId} className="wrap-anywhere text-muted-foreground">
                <bdi>{row.label}</bdi>: <ServerUpdateErrorText message={row.skipped} />
              </p>
            ),
          )}
          {report.uncheckedProvidersNote === null ? null : (
            <p className="wrap-anywhere text-muted-foreground">{report.uncheckedProvidersNote}</p>
          )}
          {canUpdateAll ? (
            <div className="flex justify-end">
              <AskingAction
                asking={asking === "all"}
                emphasis
                label={gt`Update all`}
                stops={updateAllStops}
                onAsk={() => setAsking("all")}
                onRun={() => void runUpdateAll()}
              />
            </div>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );

  return placement === "footer" ? (
    <SidebarMenuItem data-sidebar-update="" className="ms-auto shrink-0">
      {control}
    </SidebarMenuItem>
  ) : (
    control
  );
}
