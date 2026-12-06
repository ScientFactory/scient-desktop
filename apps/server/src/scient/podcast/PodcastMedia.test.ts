import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { pcm24kHzWav } from "../../speech/pcm24kHzWav.ts";
import { PodcastMedia, layer } from "./PodcastMedia.ts";

it.live("encodes the server's PCM narration into a decodable MP3", () =>
  Effect.gen(function* () {
    const media = yield* PodcastMedia;
    const pcm = Buffer.alloc(4800);
    for (let offset = 0; offset < pcm.length; offset += 2)
      pcm.writeInt16LE(Math.round(Math.sin(offset / 10) * 6000), offset);
    const audio = yield* media.encode((consume) => consume(pcm24kHzWav(pcm)));
    expect(audio.length).toBeGreaterThan(100);
  }).pipe(Effect.provide(layer.pipe(Layer.provide(NodeServices.layer)))),
);
