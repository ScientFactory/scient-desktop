import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  type SpeechStreamEvent,
} from "@t3tools/contracts/speech";
import { expect, it, vi } from "vite-plus/test";
import { openSpeechStream } from "./stream.ts";

class TestSocket extends EventTarget {
  sent: (string | Uint8Array)[] = [];
  send(data: string | Uint8Array) {
    this.sent.push(data);
  }
  close() {
    this.dispatchEvent(new Event("close"));
  }
  receive(event: SpeechStreamEvent) {
    this.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
  }
}

function connect() {
  const socket = new TestSocket();
  const abort = new AbortController();
  const stream = openSpeechStream({
    url: "wss://environment.test/ws/voice",
    options: DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
    modelId: "org/model",
    signal: abort.signal,
    canSend: () => true,
    onText: () => {},
    onError: () => {},
    createSocket: () => socket as unknown as WebSocket,
  });
  socket.dispatchEvent(new Event("open"));
  const start: unknown = JSON.parse(socket.sent.shift() as string);
  return { socket, abort, stream, start };
}

it("names the model and tells a fast sender when the environment has taken its audio", async () => {
  const { socket, stream, start } = connect();
  expect(start).toMatchObject({ type: "start", modelId: "org/model" });
  socket.receive({ type: "ready" });
  // Two chunks go out unacknowledged; the third waits for the environment.
  for (const _ of [0, 1, 2]) stream.feed(new Float32Array(16_000));
  const drained = vi.fn();
  const waiting = stream.drained().then(drained);
  await Promise.resolve();
  expect(socket.sent).toHaveLength(2);
  expect(drained).not.toHaveBeenCalled();
  socket.receive({ type: "update", revision: 0, text: null });
  await waiting;
  expect(socket.sent).toHaveLength(3);
});

it("releases a waiting sender when the stream ends", async () => {
  const { abort, stream } = connect();
  stream.feed(new Float32Array(16_000));
  const waiting = stream.drained();
  abort.abort();
  await expect(waiting).resolves.toBeUndefined();
});
