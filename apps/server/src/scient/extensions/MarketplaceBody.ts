import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

/** Reads at most `limit` bytes of a body; a longer body fails rather than truncating. */
export const readBoundedBody = <E>(stream: Stream.Stream<Uint8Array, E>, limit: number) =>
  stream.pipe(
    Stream.runFoldEffect(
      () => ({ chunks: [] as Uint8Array[], bytes: 0 }),
      (state, chunk) => {
        if (state.bytes + chunk.length > limit) return Effect.fail("too-large" as const);
        state.chunks.push(chunk);
        state.bytes += chunk.length;
        return Effect.succeed(state);
      },
    ),
    Effect.map((state) => Buffer.concat(state.chunks)),
  );
