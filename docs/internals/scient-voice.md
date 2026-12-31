# Scient dictation

The Scient composer, citation, comment, review, issue and browser annotation controls capture audio
and deliver text to the draft or field that started the request. The desktop bridge requests operating-system
microphone permission before Chromium capture. The local route sends audio to
the speech service on the desktop environment. The speech service shares its
native worker and installed model catalog with recordings.

The Voice & Transcription settings page manages engine choices, models, microphone
input, and cleanup. Words supply recognition hints and spelling preferences.
Cloud dictation uses a configured account-bound engine. Automatic ChatGPT
dictation uses the active provider instance when it supports dictation and is
signed in. It then prefers a signed-in Codex instance, followed by Scient
Agent. An explicit connection selection takes precedence.

After a successful catalog dictation, Voice & Transcription settings can offer to
remove previous local model files from the desktop profile. Removal requires
an explicit action on that card.

See [Transcription](./transcription.md) for the worker and recording job lifecycle.

## Capture and delivery

Each recording owns its microphone stream and audio graph. Cancelling
discards the clip. Stopping flushes the AudioWorklet's final partial frame
before closing the graph. A cancelled permission prompt or setup operation
cannot start a recording when it finishes later.

There is one recording per window, in `voiceRecording.ts`, outside React. Its owner is a draft or
one field. A draft's recording survives navigation, and the away indicator stands in for a composer
that is off screen. A field's recording ends with the field. The T3 raw-audio recorder and Scient
dictation disable each other's microphone.

Insert and Send commit the recorder's final flush, the language and correction
settings, and the environment-scoped draft target. The window-level processing
job keeps running after navigation and can deliver only to the draft that
started it. While processing a fresh recording, the user can queue or undo Send for that job.
Retries only insert. Send submits through that draft's still-mounted composer. If the
composer is gone, the transcript is saved to the draft for review. Citation
comments, question answers and other fields end their dictation when the control unmounts. A form
submitted during a recording waits for the text; cancel and failure drop that wait.

The browser's annotation box lives in the preview guest, which relays trusted gestures and
appends the transcript to the current field value so late keystrokes survive. Main sends its events to the window that shows the page. Recording stays in that
window's renderer (`useAnnotationDictation.ts`).

T3's `useTextFieldSpeech` and `PreviewAnnotationSpeech` choose Scient's implementation once, by
`isElectron`. The two implementations answer to the same names, so T3's forms stay unchanged.

## Long recordings

The worklet's audio is cut into pieces of at most 175 seconds, under the 180 that `voice.dictate`
accepts. After two minutes the first pause of half a second ends a piece. Without one, the cut falls
after the quietest moment of the last 15 seconds. Pieces never overlap, so no words repeat. Finished
pieces wait as Blobs, which Chromium can move out of memory. Only a supported local model previews speech during capture.
Remote transcription starts after an explicit commit. Microphone loss or a rejected final flush
keeps available audio for Retry and cancels any pending submission.

The texts are joined in order. A failure keeps the audio of the pieces that failed and the text of
the others. Recover text takes the contiguous prefix and Retry requests only missing audio. An empty transcript for a piece in which the recorder
heard speech counts as a failure rather than as silence.

Models that do not stream, including the Hebrew ivrit.ai ones, use context across the whole
recording. They get it as one request, up to ten minutes and only as much as the model's benchmark
says this computer finishes in 90 seconds, and separate pieces beyond that.

## Live text

Live text comes only from a local streaming model on hardware whose benchmark keeps up with speech,
and only when the server's stream accepts a model ID. It is a ProseMirror decoration, never part of
the document, so it cannot be sent, copied or saved. A failure ends the preview and leaves the
recording alone. ChatGPT, cloud engines and Apple Speech transcribe after Stop.

Before requesting provider correction, the job rechecks the current cleanup preference even if the
original editor has closed. Provider correction receives transcript text and an optional language
preference. The original transcript remains available while correction runs
and is delivered if correction fails.
