# Scient dictation

Dictation runs on T3's voice pipeline: `useEnvironmentSpeechInput`, one
`VoiceInputSession` per destination, and the client-runtime `VoiceInputController`.
The composer, citation comments and every other dictated field use T3's controls,
including the pill that keeps a recording going when its thread is off screen.
Scient adds what T3 does not have, in marked regions of T3's files and in
`apps/web/src/scient/voice/`.

## Destinations

T3's audio grant (`t3code:voice-audio-grant:v1`) holds the one dictation choice for
the device. Scient adds two destinations to it (`dictationDestination.ts`):

- `chatgpt` with an environment: the ChatGPT sign-in of Scient Agent or Codex on
  that environment. A connection pinned in settings wins. Otherwise the chat's
  own provider comes first, then Codex, then Scient Agent.
- `engine` with an environment and engine ID: a cloud speech engine whose key is
  in Accounts.

Both run through `voice.dictate`. T3's environment, Apple Speech and cloud
destinations are unchanged. **Automatic** means no grant. Its first press asks
between ChatGPT and this computer when the primary environment has a ChatGPT
sign-in (`DictationOffer.tsx`), and otherwise follows T3: it uses this computer
when it transcribes, or opens setup.

`DictationSettingsMigration` moves the choice saved by Scient's earlier voice
controls into the grant once per device, after settings load. A grant chosen
since then wins.

## Long recordings

Nothing limits how long a dictation runs. `voice.dictate` takes one clip per
request, so `scientDictationPlatform.ts` captures the recording as T3 does, then
cuts it where Recordings cuts live captions: at the first pause after 10
seconds, or at 30 seconds (`dictationPieces.ts`). A cut without a pause repeats
the last second in the next piece, and words heard twice are dropped where the
pieces meet. Three pieces are transcribed at a time and joined in order. Silent
stretches send nothing.

Local models follow T3. A model with long-form support, such as ivrit.ai
Whisper for Hebrew, gets the whole recording in one pass when it ends. On a
synthesized three-minute Hebrew recording, one pass made 2.1% word errors
against 2.4% for 30-second pieces.

## Words, clean-up and analytics

`dictationSession.ts` reads Words and recognition hints from the environment's
Words list when a recording starts. With **Clean up dictation** on, the
transcript goes to the chat's provider, and a failure keeps the transcript as
heard. Each dictation reports the same analytics events as before; analytics
can never fail a dictation.

The desktop app asks the system for the microphone before capture
(`microphoneAccess.ts`, T3's `requestPermission`). A refusal shows T3's
microphone settings action.

See [Transcription](./transcription.md) for the speech service and `voice.dictate`.
