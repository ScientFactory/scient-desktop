/**
 * Turns the media of a WhatsApp message into what a native chat message carries: a voice note
 * becomes its local transcript plus the stored recording, a photo an image attachment and any
 * other media a file attachment. Bytes come from the sender's phone, so the declared type is
 * checked against the bytes and nothing from the payload reaches logs.
 */
import {
  ChatAttachmentId,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
  type ChatAttachment,
  type MessageId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import {
  attachmentFileExtension,
  attachmentRelativePath,
  chatAttachmentStableKey,
  createDeterministicAttachmentId,
} from "../../attachmentStore.ts";
import * as ServerConfig from "../../config.ts";
import { matchesImageSignature } from "../../guest/guestAttachments.ts";
import { reserveAttachment } from "../../orchestration-v2/AttachmentFileUse.ts";
import * as DocumentText from "../../provider/DocumentText.ts";
import * as SpeechService from "../../speech/SpeechService.ts";
import { decodePcm } from "../../transcription/media.ts";
import { MediaTools } from "../media/MediaTools.ts";
import * as TranscriptionJobs from "../../transcription/TranscriptionJobs.ts";
import { sampleRate } from "../../transcription/windows.ts";

/** Longest stretch of a voice note that is transcribed; the recording itself is kept whole. */
const TALK_VOICE_MAX_SECONDS = 10 * 60;
const VOICE_DECODE_TIMEOUT = Duration.seconds(60);
const VOICE_TRANSCRIBE_TIMEOUT = Duration.minutes(5);
/** Each decode holds up to ~38 MiB of PCM; two at once bound that memory. */
const VOICE_DECODE_CONCURRENCY = 2;
const OCTET_STREAM = "application/octet-stream";
const HEADER_BYTES = 12;

export class TalkAttachmentError extends Schema.TaggedError<TalkAttachmentError>()(
  "TalkAttachmentError",
  {
    reason: Schema.Literals(["empty", "too-large", "invalid-thread", "store-failed"]),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "empty":
        return "The WhatsApp attachment is empty.";
      case "too-large":
        return "The WhatsApp attachment is larger than a chat attachment may be.";
      case "invalid-thread":
        return "The thread cannot hold attachments.";
      case "store-failed":
        return "The WhatsApp attachment could not be stored.";
    }
  }
}

class VoiceDecodeError extends Schema.TaggedError<VoiceDecodeError>()("VoiceDecodeError", {}) {}

export interface TalkAttachmentInput {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly mimeType: string;
  /** wacli's media type for the message, such as `image`, `audio`, `video` or `document`. */
  readonly media: string;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  /** The file's position among the message's files; keeps identical files apart. */
  readonly index?: number;
}

export interface TalkAttachmentResult {
  /** The voice note's transcript or a short note why there is none; empty for other media. */
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
}

export type TalkAttachments = (
  input: TalkAttachmentInput,
) => Effect.Effect<TalkAttachmentResult, TalkAttachmentError>;

const VOICE_NOTE_NO_SPEECH = "[Voice note: no speech detected]";
export const VOICE_NOTE_UNTRANSCRIBED = "[Voice note: could not be transcribed]";
const voiceNoteTruncated = (transcript: string) =>
  `${transcript}\n\n[Voice note: only the first ${TALK_VOICE_MAX_SECONDS / 60} minutes were transcribed]`;
const VIDEO_NO_SPEECH = "[Video: no speech detected in its audio]";
const VIDEO_UNTRANSCRIBED = "[Video: its audio could not be transcribed]";
const videoTranscript = (transcript: string, truncated: boolean) =>
  `[Video: transcript of its audio${truncated ? `, first ${TALK_VOICE_MAX_SECONDS / 60} minutes only` : ""}]\n${transcript}`;

const EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/heic": "heic",
  "application/pdf": "pdf",
  "audio/ogg": "ogg",
  "audio/opus": "opus",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/aac": "aac",
  "audio/amr": "amr",
  "audio/wav": "wav",
  "video/mp4": "mp4",
  "video/3gpp": "3gp",
  "video/quicktime": "mov",
  "text/plain": "txt",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

const MIME_TOKEN = /^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/;

const normalizeMime = (mimeType: string) => {
  const essence = mimeType.split(";", 1)[0]!.trim().toLowerCase();
  return essence.length <= 100 && MIME_TOKEN.test(essence) ? essence : OCTET_STREAM;
};

/**
 * Control characters and separators would break the name on disk, and direction overrides would
 * let `invoice\u202Efdp.exe` show as a PDF. Same rule as a room guest's file names.
 */
const safeName = (name: string) => {
  const cleaned = name
    .replace(/[\p{Cc}\\/\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, "_")
    .trim();
  return cleaned.slice(0, splitsSurrogatePair(cleaned, 255) ? 254 : 255).trim();
};

/** A name that is safe, never empty, and ends in the type's extension when it had none. */
const attachmentName = (filename: string, fallback: string, mimeType: string) => {
  const extension = EXTENSION_BY_MIME[mimeType];
  const name = safeName(filename) || fallback;
  if (extension === undefined || attachmentFileExtension(name) !== ".bin") return name;
  if (/\.bin$/i.test(name)) return name;
  const suffix = `.${extension}`;
  const base = name.slice(0, 255 - suffix.length);
  return `${base.slice(0, splitsSurrogatePair(base, base.length) ? -1 : undefined)}${suffix}`;
};

export interface TalkMediaDraft {
  readonly kind: "voice" | "video" | "image" | "file";
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
}

/**
 * What a WhatsApp media message becomes. An image is one only when its bytes carry a supported
 * image signature; a declared type the bytes contradict becomes a generic binary file.
 */
export function classifyTalkMedia(input: {
  readonly bytes: Uint8Array;
  readonly filename: string;
  readonly mimeType: string;
  readonly media: string;
}): TalkMediaDraft {
  const media = input.media.trim().toLowerCase();
  const declared = normalizeMime(input.mimeType);
  const header = input.bytes.subarray(0, HEADER_BYTES);
  if (media === "audio" || media === "ptt" || media === "voice" || declared.startsWith("audio/")) {
    const mimeType = declared.startsWith("audio/") ? declared : OCTET_STREAM;
    return {
      kind: "voice",
      type: "file",
      name: attachmentName(input.filename, "voice-note", mimeType),
      mimeType,
    };
  }
  if (media === "image" || media === "sticker" || declared.startsWith("image/")) {
    const sniffed = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find((type) =>
      matchesImageSignature(type, header),
    );
    if (sniffed !== undefined && input.bytes.byteLength <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES) {
      return {
        kind: "image",
        type: "image",
        name: attachmentName(input.filename, "photo", sniffed),
        mimeType: sniffed,
      };
    }
    // A supported type whose bytes say otherwise is not trusted to name the content.
    const mimeType =
      sniffed ??
      ((PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES as ReadonlyArray<string>).includes(declared)
        ? OCTET_STREAM
        : declared);
    return {
      kind: "file",
      type: "file",
      name: attachmentName(input.filename, "photo", mimeType),
      mimeType,
    };
  }
  if (media === "video" || media === "gif" || declared.startsWith("video/")) {
    const mimeType = declared.startsWith("video/") ? declared : OCTET_STREAM;
    return {
      // A GIF is a silent clip: there is nothing to transcribe.
      kind: media === "gif" ? "file" : "video",
      type: "file",
      name: attachmentName(input.filename, "video", mimeType),
      mimeType,
    };
  }
  const isPdf = header.byteLength >= 5 && String.fromCharCode(...header.subarray(0, 5)) === "%PDF-";
  const mimeType = declared === "application/pdf" && !isPdf ? OCTET_STREAM : declared;
  return {
    kind: "file",
    type: "file",
    name: attachmentName(input.filename, media === "video" ? "video" : "file", mimeType),
    mimeType,
  };
}

export const makeWhatsAppTranscriber = Effect.gen(function* () {
  const speech = yield* SpeechService.SpeechService;
  const mediaTools = yield* MediaTools;
  const decodeLock = yield* Semaphore.make(VOICE_DECODE_CONCURRENCY);

  const decodeVoice = (source: string) =>
    decodeLock.withPermits(1)(
      Effect.gen(function* () {
        const { ffmpeg } = yield* mediaTools.ensure.pipe(
          Effect.mapError(() => new VoiceDecodeError()),
        );
        return yield* decodePcmSamples(ffmpeg, source);
      }),
    );
  const decodePcmSamples = (ffmpeg: string, source: string) =>
    Effect.tryPromise({
      try: async (signal) => {
        const frames: Array<Float32Array> = [];
        let samples = 0;
        for await (const frame of decodePcm(
          ffmpeg,
          source,
          signal,
          0,
          TALK_VOICE_MAX_SECONDS,
          true,
        )) {
          frames.push(frame);
          samples += frame.length;
        }
        const pcm = new Float32Array(samples);
        let offset = 0;
        for (const frame of frames) {
          pcm.set(frame, offset);
          offset += frame.length;
        }
        return pcm;
      },
      catch: () => new VoiceDecodeError(),
    }).pipe(Effect.timeout(VOICE_DECODE_TIMEOUT));

  /** A transcript, or a note why there is none: the recording still reaches the chat. */
  return Effect.fn("TalkAttachments.transcribe")(function* (
    hints: ReadonlyArray<string>,
    source: string,
    video: boolean,
  ) {
    const outcome = yield* Effect.gen(function* () {
      const pcm = yield* decodeVoice(source);
      if (pcm.length === 0) return { transcript: "", truncated: false };
      const transcript = yield* speech
        .transcribe(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          ...(hints.length > 0 ? { speechHints: hints } : {}),
        })
        .pipe(Effect.timeout(VOICE_TRANSCRIBE_TIMEOUT));
      return {
        transcript: transcript.trim(),
        truncated: pcm.length >= TALK_VOICE_MAX_SECONDS * sampleRate,
      };
    }).pipe(Effect.result);
    if (outcome._tag === "Failure") {
      // The failure's tag only: messages can quote paths or engine output.
      yield* Effect.logWarning("WhatsApp voice note transcription failed.", {
        reason: outcome.failure._tag,
        video,
      });
      return video ? VIDEO_UNTRANSCRIBED : VOICE_NOTE_UNTRANSCRIBED;
    }
    const { transcript, truncated } = outcome.success;
    if (video) return transcript === "" ? VIDEO_NO_SPEECH : videoTranscript(transcript, truncated);
    if (transcript === "") return VOICE_NOTE_NO_SPEECH;
    return truncated ? voiceNoteTruncated(transcript) : transcript;
  });
});

export const makeTalkAttachments = Effect.gen(function* () {
  const context = yield* Effect.context<
    FileSystem.FileSystem | Path.Path | ServerConfig.ServerConfig
  >();
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { attachmentsDir } = yield* ServerConfig.ServerConfig;
  const transcribe = yield* makeWhatsAppTranscriber;
  const transcriptionJobs = yield* TranscriptionJobs.TranscriptionJobs;
  const documents = yield* DocumentText.DocumentText;

  const storeFailed = (cause: unknown) =>
    new TalkAttachmentError({ reason: "store-failed", cause });

  /** Exclusive, atomic publication, as for the composer's images: a retry finds its own bytes. */
  const store = Effect.fn("TalkAttachments.store")(function* (
    input: TalkAttachmentInput,
    draft: TalkMediaDraft,
  ) {
    const rawId = createDeterministicAttachmentId(
      input.threadId,
      chatAttachmentStableKey(input.messageId, input.index ?? 0, input.bytes),
    );
    if (rawId === null) return yield* new TalkAttachmentError({ reason: "invalid-thread" });
    const attachment: ChatAttachment = {
      type: draft.type,
      // A file's id names its extension, which is how the server finds it by id alone.
      id: ChatAttachmentId.make(
        draft.type === "file" ? `${rawId}-${attachmentFileExtension(draft.name).slice(1)}` : rawId,
      ),
      name: draft.name,
      mimeType: draft.mimeType,
      sizeBytes: input.bytes.byteLength,
    };
    const destination = path.join(attachmentsDir, attachmentRelativePath(attachment)!);
    const reservation = yield* reserveAttachment(attachment, { publication: true }).pipe(
      Effect.mapError(storeFailed),
    );
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* fileSystem.makeDirectory(attachmentsDir, { recursive: true });
        const temporary = yield* fileSystem.makeTempFileScoped({
          directory: attachmentsDir,
          prefix: ".attachment-upload-",
        });
        yield* fileSystem.writeFile(temporary, input.bytes);
        const handle = yield* fileSystem.open(temporary, { flag: "r+" });
        yield* handle.sync;
        yield* fileSystem.link(temporary, destination).pipe(
          Effect.catchIf(
            (error) => error.reason._tag === "AlreadyExists",
            () =>
              fileSystem
                .readFile(destination)
                .pipe(
                  Effect.flatMap((existing) =>
                    existing.byteLength === input.bytes.byteLength &&
                    existing.every((byte, index) => byte === input.bytes[index])
                      ? Effect.void
                      : Effect.fail(new TalkAttachmentError({ reason: "store-failed" })),
                  ),
                ),
          ),
        );
      }),
    ).pipe(
      Effect.mapError(storeFailed),
      Effect.onError(() => reservation.release),
    );
    yield* reservation
      .ready({ kind: "message-publication", threadId: input.threadId, messageId: input.messageId })
      .pipe(Effect.mapError(storeFailed));
    return { attachment, path: destination };
  });

  const ingest = Effect.fn("TalkAttachments.ingest")(function* (input: TalkAttachmentInput) {
    if (input.bytes.byteLength === 0) return yield* new TalkAttachmentError({ reason: "empty" });
    if (input.bytes.byteLength > PROVIDER_SEND_TURN_MAX_FILE_BYTES)
      return yield* new TalkAttachmentError({ reason: "too-large" });
    const draft = classifyTalkMedia(input);
    const stored = yield* store(input, draft);
    if (draft.kind === "voice" || draft.kind === "video") {
      const hints = yield* transcriptionJobs
        .readDictationWords({ projectId: input.projectId, language: "auto" })
        .pipe(
          Effect.map(({ hints }) => hints),
          Effect.orElseSucceed((): ReadonlyArray<string> => []),
        );
      return {
        text: yield* transcribe(hints, stored.path, draft.kind === "video"),
        attachments: [stored.attachment],
      };
    }
    // Agents read an office document through its extracted text, as for the composer's uploads.
    if (draft.type === "file") yield* documents.ensure(stored.path);
    return { text: "", attachments: [stored.attachment] };
  });

  const talkAttachments: TalkAttachments = (input) =>
    ingest(input).pipe(Effect.provideContext(context));
  return talkAttachments;
});
