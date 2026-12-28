import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { MessageId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { SpeechTranscriptionOptions } from "@t3tools/contracts/speech";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { resolveAttachmentPath, resolveAttachmentPathById } from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import { attachmentHasReservations } from "../../orchestration-v2/AttachmentFileUse.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as SpeechService from "../../speech/SpeechService.ts";
import * as TranscriptionJobs from "../../transcription/TranscriptionJobs.ts";
import { MediaTools, type MediaToolPaths } from "../media/MediaTools.ts";
import {
  makeTalkAttachments,
  makeWhatsAppTranscriber,
  TalkAttachmentError,
  type TalkAttachmentInput,
  VOICE_NOTE_UNTRANSCRIBED,
} from "./talkAttachments.ts";

const PNG = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const encoder = new TextEncoder();

/** One second of a 440 Hz tone as 16 kHz mono PCM16 WAV. */
const wav = () => {
  const samples = 16_000;
  const view = new DataView(new ArrayBuffer(44 + samples * 2));
  const ascii = (offset: number, text: string) =>
    [...text].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
  ascii(0, "RIFF");
  view.setUint32(4, 36 + samples * 2, true);
  ascii(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  ascii(36, "data");
  view.setUint32(40, samples * 2, true);
  for (let index = 0; index < samples; index++)
    view.setInt16(
      44 + index * 2,
      Math.round(Math.sin((index * 2 * Math.PI * 440) / 16_000) * 8000),
      true,
    );
  return new Uint8Array(view.buffer);
};

const base = {
  filename: "",
  projectId: ProjectId.make("project-talk"),
  threadId: ThreadId.make("thread-talk"),
  messageId: MessageId.make("message-talk"),
} satisfies Partial<TalkAttachmentInput>;

const calls: Array<{ bytes: number; options: SpeechTranscriptionOptions }> = [];
const ensured: Array<string> = [];

/** The host's FFmpeg, as CI and developer machines have it. */
const hostTools: MediaToolPaths = {
  ffmpeg: process.env.SERVE_EMU_FFMPEG?.trim() || "ffmpeg",
  ffprobe: "ffprobe",
  source: "system",
};

const layer = (transcribe: SpeechService.SpeechService["Service"]["transcribe"]) =>
  Layer.mergeAll(
    ServerConfig.layerTest(process.cwd(), { prefix: "scient-wa-talk-" }),
    Layer.mock(SpeechService.SpeechService)({
      transcribe,
      openRecordingVad: () => Promise.reject(new Error("unused")),
      openSpeakerFinder: () => Promise.reject(new Error("unused")),
      withRecordingWindow: () => Promise.reject(new Error("unused")),
    }),
    Layer.mock(TranscriptionJobs.TranscriptionJobs)({
      readDictationWords: () => Effect.succeed({ words: [], hints: ["Scient"] }),
    }),
    Layer.mock(DocumentText.DocumentText)({
      ensure: (path) => Effect.sync(() => void ensured.push(path)).pipe(Effect.as(undefined)),
    }),
    Layer.succeed(
      MediaTools,
      MediaTools.of({
        installable: false,
        current: Effect.succeedSome(hostTools),
        ensure: Effect.succeed(hostTools),
      }),
    ),
  ).pipe(Layer.provideMerge(NodeServices.layer), Layer.orDie);

const recordingSpeech = layer((pcm, options) =>
  Effect.sync(() => {
    calls.push({ bytes: pcm.byteLength, options });
    return " hello from whatsapp ";
  }),
);

const storedBytes = (attachment: Parameters<typeof resolveAttachmentPath>[0]["attachment"]) =>
  Effect.gen(function* () {
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const path = resolveAttachmentPath({ attachmentsDir, attachment });
    assert.isNotNull(path);
    return yield* (yield* FileSystem.FileSystem).readFile(path!);
  });

it.effect("shares two decoder slots across Talk and agent opens", () =>
  Effect.gen(function* () {
    let started = 0;
    const decoder = makeWhatsAppTranscriber.pipe(
      Effect.provideService(
        MediaTools,
        MediaTools.of({
          installable: false,
          current: Effect.succeedSome(hostTools),
          ensure: Effect.sync(() => {
            started++;
          }).pipe(Effect.andThen(Effect.never)),
        }),
      ),
    );
    const talk = yield* decoder;
    const agent = yield* decoder;
    for (const transcribe of [talk, agent, agent]) {
      yield* Effect.forkChild(transcribe([], "held.ogg", false), { startImmediately: true });
    }
    assert.strictEqual(started, 2);
  }).pipe(Effect.provide(recordingSpeech)),
);

it.effect("stores a photo as an image reserved for its message, idempotently", () =>
  Effect.gen(function* () {
    const ingest = yield* makeTalkAttachments;
    const input = { ...base, bytes: PNG, mimeType: "image/jpeg", media: "image" };
    const first = yield* ingest(input);
    const again = yield* ingest(input);
    assert.strictEqual(first.text, "");
    assert.deepStrictEqual(again, first);
    const [image] = first.attachments;
    // The bytes are a PNG, whatever the phone declared.
    assert.deepInclude(image, { type: "image", name: "photo.png", mimeType: "image/png" });
    assert.deepStrictEqual(yield* storedBytes(image!), PNG);
    assert.isTrue(yield* attachmentHasReservations(image!.id));
  }).pipe(Effect.provide(recordingSpeech)),
);

it.effect("keeps a disguised image and unsafe names out of the image path", () =>
  Effect.gen(function* () {
    const ingest = yield* makeTalkAttachments;
    const html = encoder.encode("<html><script>alert(1)</script></html>");
    const disguised = yield* ingest({
      ...base,
      bytes: html,
      mimeType: "image/png",
      media: "image",
    });
    assert.deepInclude(disguised.attachments[0], {
      type: "file",
      mimeType: "application/octet-stream",
    });
    const fakePdf = yield* ingest({
      ...base,
      bytes: html,
      filename: "invoice\u202Efdp.exe",
      mimeType: "application/pdf",
      media: "document",
    });
    const [file] = fakePdf.attachments;
    assert.deepInclude(file, {
      type: "file",
      name: "invoice_fdp.exe",
      mimeType: "application/octet-stream",
    });
    assert.isTrue(file!.id.endsWith("-exe"));
  }).pipe(Effect.provide(recordingSpeech)),
);

it.effect("stores a PDF as a file the server finds by id", () =>
  Effect.gen(function* () {
    const ingest = yield* makeTalkAttachments;
    const bytes = encoder.encode("%PDF-1.7\n%synthetic\n");
    const result = yield* ingest({
      ...base,
      bytes,
      filename: "notes/../report",
      mimeType: "application/pdf; charset=binary",
      media: "document",
    });
    const [file] = result.attachments;
    assert.deepInclude(file, {
      type: "file",
      name: "notes_.._report.pdf",
      mimeType: "application/pdf",
      sizeBytes: bytes.byteLength,
    });
    const { attachmentsDir } = yield* ServerConfig.ServerConfig;
    const path = resolveAttachmentPathById({ attachmentsDir, attachmentId: file!.id });
    assert.isNotNull(path);
    assert.include(ensured, path!);
    assert.deepStrictEqual(yield* storedBytes(file!), bytes);
  }).pipe(Effect.provide(recordingSpeech)),
);

it.effect("refuses empty and oversized media before storing anything", () =>
  Effect.gen(function* () {
    const ingest = yield* makeTalkAttachments;
    const empty = yield* ingest({
      ...base,
      bytes: new Uint8Array(),
      mimeType: "image/png",
      media: "image",
    }).pipe(Effect.flip);
    assert.instanceOf(empty, TalkAttachmentError);
    assert.strictEqual(empty.reason, "empty");
    const large = yield* ingest({
      ...base,
      bytes: new Uint8Array(PROVIDER_SEND_TURN_MAX_FILE_BYTES + 1),
      mimeType: "application/pdf",
      media: "document",
    }).pipe(Effect.flip);
    assert.strictEqual(large.reason, "too-large");
  }).pipe(Effect.provide(recordingSpeech)),
);

it.effect("transcribes a voice note locally with the project's hints and keeps the recording", () =>
  Effect.gen(function* () {
    calls.length = 0;
    const ingest = yield* makeTalkAttachments;
    const bytes = wav();
    const result = yield* ingest({ ...base, bytes, mimeType: "audio/wav", media: "audio" });
    assert.strictEqual(result.text, "hello from whatsapp");
    assert.deepInclude(result.attachments[0], {
      type: "file",
      name: "voice-note.wav",
      mimeType: "audio/wav",
    });
    assert.deepStrictEqual(yield* storedBytes(result.attachments[0]!), bytes);
    // One second of 16 kHz Float32 PCM.
    assert.strictEqual(calls.length, 1);
    assert.strictEqual(calls[0]!.bytes, 16_000 * Float32Array.BYTES_PER_ELEMENT);
    assert.deepStrictEqual(calls[0]!.options.speechHints, ["Scient"]);
  }).pipe(Effect.provide(recordingSpeech)),
);

it.effect("still delivers a voice note when local transcription is unavailable", () =>
  Effect.gen(function* () {
    const ingest = yield* makeTalkAttachments;
    const result = yield* ingest({ ...base, bytes: wav(), mimeType: "audio/ogg", media: "audio" });
    assert.strictEqual(result.text, VOICE_NOTE_UNTRANSCRIBED);
    assert.strictEqual(result.attachments.length, 1);
  }).pipe(
    Effect.provide(
      layer(() => Effect.fail(new SpeechService.SpeechModelNotFoundError({ modelId: "local" }))),
    ),
  ),
);

it.effect("keeps a video as a file with a transcript of its audio, and a GIF without one", () =>
  Effect.gen(function* () {
    calls.length = 0;
    const ingest = yield* makeTalkAttachments;
    // FFmpeg reads the container from the bytes, so a WAV stands in for a clip's soundtrack.
    const clip = yield* ingest({ ...base, bytes: wav(), mimeType: "video/mp4", media: "video" });
    assert.strictEqual(clip.text, "[Video: transcript of its audio]\nhello from whatsapp");
    assert.deepInclude(clip.attachments[0], {
      type: "file",
      name: "video.mp4",
      mimeType: "video/mp4",
    });
    const gif = yield* ingest({
      ...base,
      messageId: MessageId.make("message-gif"),
      bytes: wav(),
      mimeType: "video/mp4",
      media: "gif",
    });
    assert.strictEqual(gif.text, "");
    assert.strictEqual(gif.attachments[0]?.type, "file");
    assert.strictEqual(calls.length, 1);
  }).pipe(Effect.provide(recordingSpeech)),
);
