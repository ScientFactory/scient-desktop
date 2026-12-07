/**
 * Clocks for one admitted hosted exchange (owner Decision 3): a call has a total budget and an
 * idle cut that only upstream body bytes reset; a GET stream has a lease. Both start when the
 * exchange takes its permit, so auth, refresh and replay spend the same budget.
 */
import * as Schema from "effect/Schema";

const CONNECTOR_CALL_TOTAL_MS = 30 * 60_000;
const CONNECTOR_CALL_IDLE_MS = 5 * 60_000;
export const CONNECTOR_STREAM_LEASE_MS = 30 * 60_000;

/** Starts a timer and returns its cancel. Tests pass a controlled one. */
export interface ExchangeTimers {
  readonly start: (ms: number, fire: () => void) => () => void;
}

export const systemExchangeTimers: ExchangeTimers = {
  start: (ms, fire) => {
    // @effect-diagnostics-next-line globalTimers:off - It aborts a native fetch outside any fiber.
    const timer = setTimeout(fire, ms);
    return () => clearTimeout(timer);
  },
};

const ExchangeTimeoutKind = Schema.Literals(["idle", "total", "lease"]);
export type ExchangeTimeoutKind = typeof ExchangeTimeoutKind.Type;

const TIMEOUT_MESSAGES: Record<ExchangeTimeoutKind, string> = {
  idle: "The connector sent nothing for 5 minutes, so Scient stopped waiting. The call may still have run on the service.",
  total:
    "The connector did not finish within 30 minutes, so Scient stopped waiting. The call may still have run on the service.",
  lease: "The connector's event stream reached its 30-minute limit. Reconnect to continue.",
};

export class ConnectorExchangeTimeout extends Schema.TaggedError<ConnectorExchangeTimeout>()(
  "ConnectorExchangeTimeout",
  { kind: ExchangeTimeoutKind, message: Schema.String },
) {}

export const isConnectorExchangeTimeout = Schema.is(ConnectorExchangeTimeout);

export interface ExchangeDeadline {
  /** Set once a clock ran out; the exchange was aborted with it. */
  readonly expired: () => ConnectorExchangeTimeout | undefined;
  /**
   * The upstream body: each chunk resets the idle clock, and a cut ends it cleanly (rather than
   * with an error) so the redactor still completes the answer it can.
   */
  readonly watch: (body: ReadableStream<Uint8Array>) => ReadableStream<Uint8Array>;
  readonly dispose: () => void;
}

export const startExchangeDeadline = (options: {
  readonly kind: "call" | "stream";
  readonly timers: ExchangeTimers;
  readonly abort: (reason: ConnectorExchangeTimeout) => void;
}): ExchangeDeadline => {
  let expired: ConnectorExchangeTimeout | undefined;
  let disposed = false;
  let cancelIdle: (() => void) | undefined;
  let cancelTotal: (() => void) | undefined;
  const expire = (kind: ExchangeTimeoutKind) => {
    if (disposed || expired !== undefined) return;
    expired = new ConnectorExchangeTimeout({ kind, message: TIMEOUT_MESSAGES[kind] });
    cancelIdle?.();
    cancelTotal?.();
    options.abort(expired);
  };
  cancelTotal =
    options.kind === "call"
      ? options.timers.start(CONNECTOR_CALL_TOTAL_MS, () => expire("total"))
      : options.timers.start(CONNECTOR_STREAM_LEASE_MS, () => expire("lease"));
  const armIdle = () => {
    if (options.kind !== "call" || disposed || expired !== undefined) return;
    cancelIdle?.();
    cancelIdle = options.timers.start(CONNECTOR_CALL_IDLE_MS, () => expire("idle"));
  };
  armIdle();

  return {
    expired: () => expired,
    watch: (body) => {
      const reader = body.getReader();
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await reader.read();
            if (next.done) {
              controller.close();
              return;
            }
            armIdle();
            controller.enqueue(next.value);
          } catch (error) {
            if (expired !== undefined) controller.close();
            else controller.error(error);
          }
        },
        cancel: (reason) => reader.cancel(reason),
      });
    },
    dispose: () => {
      disposed = true;
      cancelIdle?.();
      cancelTotal?.();
    },
  };
};
