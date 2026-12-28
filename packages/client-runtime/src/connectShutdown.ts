import * as Effect from "effect/Effect";
import * as Clock from "effect/Clock";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ConnectBinding, ConnectOutcome } from "@t3tools/contracts/relay";
import type { ScientConnectHostStatus } from "@t3tools/contracts/scient/connectHost";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, type M } from "gt-i18n";
import { managedRelaySessionAtom } from "./relay/managedRelayState.ts";

type Progress = ConnectOutcome["progress"] | "sending" | "local" | "failed";
interface Notice {
  readonly environmentId: EnvironmentId;
  readonly computer: string;
  readonly progress: Progress;
  readonly copy?: ConnectOutcome["copy"];
  readonly dispose: () => void;
  readonly check: () => Promise<void>;
}
export const shutdownNotices = Atom.make<readonly Notice[]>([]).pipe(Atom.keepAlive);
export function describeShutdown(notice: Notice, m: M) {
  const { computer, progress, copy } = notice;
  const title =
    progress === "sending"
      ? m(msg`Turning off Scient Connect on ${{ computer }}…`)
      : progress === "saved"
        ? m(msg`${{ computer }} saved Off. It may still be reachable.`)
        : progress === "local"
          ? m(msg`${{ computer }} stopped Scient Connect. Account update pending.`)
          : progress === "failed"
            ? m(msg`${{ computer }} couldn’t save Off. It may reconnect after restarting.`)
            : progress === "changed"
              ? m(msg`Settings changed on ${{ computer }}.`)
              : progress === "stopped"
                ? m(msg`Scient Connect is off on ${{ computer }}.`)
                : m(
                    msg`We couldn’t confirm that ${{ computer }} turned off. Check Sharing & access on ${{ computer }}.`,
                  );
  const detail =
    progress === "local" || progress === "stopped" || progress === "saved"
      ? copy === "pending"
        ? m(msg("Cloud copy is still stopping."))
        : copy === "failed"
          ? m(msg`Check Cloud copy on ${{ computer }}.`)
          : copy === "stopped"
            ? ""
            : m(msg("Cloud copy status is unavailable."))
      : "";
  return {
    title,
    detail,
    canCheck:
      progress === "unknown" ||
      progress === "saved" ||
      progress === "local" ||
      (progress === "stopped" && copy !== "stopped"),
  };
}

export const sameBinding = (a: ConnectBinding | undefined, b: ConnectBinding | undefined) =>
  !!a && a.generation === b?.generation && a.environmentPublicKey === b.environmentPublicKey;

// A notice outlives the connected row. Its retry callback closes over a read, never the command.
export function trackShutdown(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  computer: string,
  read: () => Promise<ConnectOutcome | undefined>,
  live: () => ScientConnectHostStatus | undefined,
  before: ScientConnectHostStatus,
  throughTunnel: boolean,
  subscribe?: (notify: () => void) => () => void,
) {
  const until = Effect.runSync(Clock.currentTimeMillis) + 15000;
  registry
    .get(shutdownNotices)
    .find((n) => n.environmentId === environmentId)
    ?.dispose();
  const dispose = () => {
    stop();
    stopLive?.();
  };
  const session = registry.get(managedRelaySessionAtom);
  let progress: Progress = "sending";
  let copy: Notice["copy"];
  let reading = false;
  let provisionalChange = false;
  const current = () => registry.get(shutdownNotices).some((n) => n.check === check);
  const publish = () =>
    registry.update(shutdownNotices, (rows) => [
      ...rows.filter((n) => n.environmentId !== environmentId),
      { environmentId, computer, progress, copy, check, dispose },
    ]);
  const observe = (status: ScientConnectHostStatus | undefined) => {
    if (!current() || !status || status === before || progress === "changed") return;
    if (status.connect && !sameBinding(status.connect, before.connect)) {
      progress = "changed";
    } else if (!status.off) {
      if (progress === "saved" || progress === "local" || progress === "stopped")
        progress = "changed";
    } else if (
      sameBinding(status.connect, before.connect) ||
      (!status.connect && !before.connect)
    ) {
      if (status.shutdown === "failed") progress = "failed";
      if (status.shutdown === "saved" && (progress === "unknown" || progress === "sending"))
        progress = "saved";
      if (status.shutdown === "stopped" && !throughTunnel) {
        provisionalChange = false;
        if (progress !== "stopped") progress = status.reported ? "stopped" : "local";
      }
      if (status.copy) copy = status.copy;
    }
    publish();
  };
  async function check() {
    if (reading || !current() || progress === "changed") return;
    observe(live());
    const startedBeforeConfirmation = progress !== "local" && progress !== "stopped";
    reading = true;
    try {
      const result = await read();
      if (
        !current() ||
        !result ||
        registry
          .get(shutdownNotices)
          .some(
            (n) =>
              n.check === check &&
              (n.progress === "changed" ||
                (startedBeforeConfirmation &&
                  result.progress === "changed" &&
                  (n.progress === "local" || n.progress === "stopped"))),
          )
      )
        return;
      // The relay can already have committed a still-unanswered setup. Wait for its
      // retirement before deciding that a different link replaced the one we saw.
      if (
        result.progress === "changed" &&
        Effect.runSync(Clock.currentTimeMillis) < until &&
        progress !== "stopped"
      ) {
        provisionalChange = true;
        return;
      }
      provisionalChange = false;
      if (
        result.progress === "changed" ||
        result.progress === "stopped" ||
        (result.progress === "saved" && progress !== "stopped" && progress !== "local")
      ) {
        progress = result.progress;
        copy = result.copy;
        publish();
      }
      observe(live());
    } catch {
      /* A failed read provides no new evidence. */
    } finally {
      reading = false;
    }
  }
  publish();
  const stopLive = subscribe?.(() => observe(live()));
  const stop = registry.subscribe(managedRelaySessionAtom, (s) => {
    if (session !== s) {
      registry.update(shutdownNotices, (rows) => rows.filter((n) => n.check !== check));
      dispose();
    }
  });
  const watch = async () => {
    for (
      let delay = 250;
      current() && Effect.runSync(Clock.currentTimeMillis) < until;
      delay = Math.min(3000, delay * 2)
    ) {
      void check().catch(() => undefined);
      if (
        progress === "changed" ||
        progress === "failed" ||
        progress === "local" ||
        (progress === "stopped" && copy === "stopped")
      )
        break;
      await Effect.runPromise(
        Effect.sleep(Math.max(0, Math.min(delay, until - Effect.runSync(Clock.currentTimeMillis)))),
      );
    }
    if (
      current() &&
      provisionalChange &&
      (progress === "sending" || progress === "saved" || progress === "unknown")
    ) {
      progress = "changed";
      publish();
    }
    if (current() && progress === "sending") {
      progress = "unknown";
      publish();
    }
    return progress;
  };
  return {
    observe,
    watch,
    discard: () => {
      dispose();
      registry.update(shutdownNotices, (rows) => rows.filter((n) => n.check !== check));
    },
  };
}
