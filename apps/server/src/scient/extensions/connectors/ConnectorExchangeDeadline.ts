/**
 * Clocks for one admitted hosted exchange (owner Decision 3), started when it takes its permit so
 * auth, refresh and replay spend the same budget. A tool call has 30 minutes in all and is cut
 * after 5 minutes without upstream body bytes; a GET stream has a 30-minute lease; any other
 * request keeps the 5-minute deadline every exchange had before.
 */
import * as Schema from "effect/Schema";

const MINUTE = 60_000;
export const CONNECTOR_STREAM_LEASE_MS = 30 * MINUTE;

export type ExchangeKind = "call" | "stream" | "request";

const CLOCKS: Record<ExchangeKind, { readonly totalMs: number; readonly idleMs?: number }> = {
  call: { totalMs: 30 * MINUTE, idleMs: 5 * MINUTE },
  stream: { totalMs: CONNECTOR_STREAM_LEASE_MS },
  request: { totalMs: 5 * MINUTE },
};

const MAY_HAVE_RUN = "so Scient stopped waiting. The call may still have run on the service.";
const MESSAGES: Record<ExchangeKind | "idle", string> = {
  idle: `The connector sent nothing for 5 minutes, ${MAY_HAVE_RUN}`,
  call: `The connector did not finish within 30 minutes, ${MAY_HAVE_RUN}`,
  stream: "The connector's event stream reached its 30-minute limit. Reconnect to continue.",
  request: "The connector did not answer in time.",
};

/** Starts a timer and returns its cancel. Tests pass a controlled one. */
export interface ExchangeTimers {
  readonly start: (ms: number, fire: () => void) => () => void;
}

export const systemExchangeTimers: ExchangeTimers = {
  start: (ms, fire) => {
    // oxlint-disable-next-line effecttsgo/global-timers -- It aborts a native fetch outside any fiber.
    const timer = setTimeout(fire, ms);
    return () => clearTimeout(timer);
  },
};

export class ConnectorExchangeTimeout extends Schema.TaggedError<ConnectorExchangeTimeout>()(
  "ConnectorExchangeTimeout",
  { message: Schema.String },
) {}

export const isConnectorExchangeTimeout = Schema.is(ConnectorExchangeTimeout);

export interface ExchangeDeadline {
  /** Set once a clock ran out; the exchange was aborted with it. */
  readonly expired: () => ConnectorExchangeTimeout | undefined;
  /**
   * The upstream body: each chunk resets the idle clock, and a cut ends it cleanly (rather than
   * with an error) so the redactor still completes the answer it can.
   */
  readonly watch: (
    body: ReadableStream<Uint8Array>,
    access?: AbortSignal,
  ) => ReadableStream<Uint8Array>;
  readonly dispose: () => void;
}

export const startExchangeDeadline = (options: {
  readonly kind: ExchangeKind;
  readonly timers: ExchangeTimers;
  readonly abort: (reason: ConnectorExchangeTimeout) => void;
}): ExchangeDeadline => {
  const { totalMs, idleMs } = CLOCKS[options.kind];
  let expired: ConnectorExchangeTimeout | undefined;
  let disposed = false;
  let cancelIdle: (() => void) | undefined;
  let cancelTotal = () => {};
  const dispose = () => {
    disposed = true;
    cancelIdle?.();
    cancelTotal();
  };
  const expire = (clock: ExchangeKind | "idle") => {
    if (disposed) return;
    expired = new ConnectorExchangeTimeout({ message: MESSAGES[clock] });
    dispose();
    options.abort(expired);
  };
  cancelTotal = options.timers.start(totalMs, () => expire(options.kind));
  const armIdle = () => {
    if (idleMs === undefined || disposed) return;
    cancelIdle?.();
    cancelIdle = options.timers.start(idleMs, () => expire("idle"));
  };
  armIdle();

  return {
    expired: () => expired,
    watch: (body, access) => {
      const reader = body.getReader();
      return new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const next = await reader.read();
            if (next.done || access?.aborted) return controller.close();
            armIdle();
            controller.enqueue(next.value);
          } catch (error) {
            if (expired !== undefined || access?.aborted) controller.close();
            else controller.error(error);
          }
        },
        cancel: (reason) => reader.cancel(reason),
      });
    },
    dispose,
  };
};
