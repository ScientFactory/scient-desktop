import { Message, MessageType, sessionBus, type MessageBus } from "dbus-next";
import * as Effect from "effect/Effect";

const PROBE_TIMEOUT = "1 second";

/**
 * Whether the desktop shows tray icons right now. Electron creates a Linux tray icon without an
 * error even when nothing displays it. A watcher can also run with no host, so the name being on
 * the bus is not enough.
 */
// SCIENT-FORK: inject the bus for the startup and close fallback tests.
export const probeLinuxTrayHost = (connect: () => MessageBus) =>
  Effect.acquireUseRelease(
    Effect.try({ try: connect, catch: () => null }),
    (bus) =>
      Effect.tryPromise({
        try: async () => {
          // An unreachable bus reports through this event, and leaves the call pending.
          const lost = new Promise<null>((resolve) => bus.on("error", () => resolve(null)));
          const reply = await Promise.race([
            bus.call(
              new Message({
                destination: "org.kde.StatusNotifierWatcher",
                path: "/StatusNotifierWatcher",
                interface: "org.freedesktop.DBus.Properties",
                member: "Get",
                signature: "ss",
                body: ["org.kde.StatusNotifierWatcher", "IsStatusNotifierHostRegistered"],
              }),
            ),
            lost,
          ]);
          return reply?.type === MessageType.METHOD_RETURN && reply.body[0]?.value === true;
        },
        catch: () => null,
      }),
    (bus) => Effect.sync(() => bus.disconnect()),
  ).pipe(
    Effect.timeout(PROBE_TIMEOUT),
    Effect.orElseSucceed(() => false),
  );

export const linuxTrayHostAvailable = probeLinuxTrayHost(() => sessionBus());
