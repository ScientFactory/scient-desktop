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
where to dictate when the primary environment has a ChatGPT sign-in
(`DictationOffer.tsx`), and otherwise follows T3: it uses this computer when it
transcribes, or opens setup.

A press whose saved destination cannot run asks the same way instead of
recording and failing: ChatGPT without a sign-in, or an Accounts engine no
longer listed with its key and upload consent. The press decides at once, so a
held shortcut never waits. Each environment's engines are listed in the
background, when an editor shows an engine choice and again on every press; until
they were listed once, the press records as before. A ChatGPT sign-in still being
checked records too. The press freezes what the recording is for, in the click
and before anything is awaited (permission, Words): an engine, or the set of
ChatGPT connections it may use. That set is the one pinned, or the one ready
then, or every connection automatic could pick at that moment; when providers
are not listed yet, the first listing seen fixes it. Every piece and every Retry
uses only that set, so a pin changed or a connection added later never receives
the audio. Each try asks again which connection in the set can take it, the same
question the Retry button's check asks, so a try never goes to a connection that
has since gone while another in the set is ready. While recording, its pieces wait for one of them to be signed in. An
engine never waits on a ChatGPT check. Once the recording stops, a sign-in still
unknown fails with "ChatGPT is still checking its sign-in", and a set with no
usable connection fails as **Transcription failed** with **Retry** and **Sign
in**. A refusal from the engine for a signed-out or too-old connection is read
the same way, so Sign in shows either way. The audio is always kept: Retry sends
it once the sign-in is ready and fails the same way before, and Sign in opens
Providers without dropping it. Consent is checked again after every wait, just
before a piece is sent, so withdrawing it while a piece waits sends nothing.

Every editor that dictates keeps such a recording: the chat composer, the
comment fields (citations, issues, pull request comments, reviews and review
replies, diff and file comments) and preview annotations, in the web app and on
desktop. Sign in opens Settings, which can close the editor: it hides the thread
and with it a quote comment, closes open popups such as the pull request
composer, and replaces a standalone Issues or Pull Requests page. So a recording
kept for a sign-in ends only when the person ends it: **Retry**, the editor's ×,
Escape, the indicator's ×, or a new recording. A new recording replaces it, as T3
replaces any failed recording: the pieces it already transcribed go to its draft
as recovery text, and the audio not yet transcribed is dropped. An editor that
closes, unmounts or turns inactive leaves it in place, and so does a Retry that
is still running: an editor that comes back disabled or not at all before it
finishes leaves it to finish, and the text lands in the field or goes to the
clipboard. Nothing else holds it, so a pop-out window's × works while Settings
is open in the main window. Choosing another destination, in Settings instead of
signing in, keeps it too. Its audio was granted to ChatGPT, which is no longer
chosen, so it shows as **Voice input failed** with × only, and a press of the mic
records anew. Where pieces were already transcribed, the indicator adds **Copy**,
which puts that text on the clipboard and ends the recording. Off screen, the indicator at the top
(in Settings, the one Settings shows) offers **Retry** and **Sign in**. A field
kept mounted out of sight, as in the closed pull request composer, is not on
screen, so the indicator shows its recording too. An editor that comes back (the
pull request composer reopened, the Issues or Pull Requests page returned to)
owns the recording again, and Retry lands in its field. A Retry for a draft that
cannot take the text, because no editor shows it or its editor is disabled, puts
that Retry's transcript alone on the clipboard and shows **Copied**, never "This
draft is no longer available". If the clipboard refuses, the indicator keeps the
text on that Retry's own pill, behind **Copy**, until it is copied or dismissed.
A new recording does not discard it, and a later Retry's copy never joins it.
Copies are kept apart from any recording, so choosing another destination leaves
them in place. However many there are, their pills stack in at most half the
window's height and scroll. No signal reaches dictation when a thread is
deleted, so its refused text stays until its pill's ×. The composer's draft is stored, so
its recording also outlives the composer, and **Retry** on the indicator at the
top of the window lands it in that draft. Outside a sign-in, closing any other
editor releases its recording, as in T3. The preview guest has one button: while
the sign-in is needed it opens Providers (its label stays "Open voice
settings"), and once signed in it retries. Its voice events go to the window
that shows it, not to the window opened last. The offer lists ChatGPT (its sign-in, in Providers, while
it has none, or the **ChatGPT connection** setting when the one pinned there is
gone), this computer, and the other engines in Transcription settings. It updates
while open as the sign-in becomes known, and closes when its editor shows
another draft or goes away. A choice replaces the grant and records as a press of
its own, so releasing a held shortcut does not stop it. Where no offer can show,
the press fails with **Voice input unavailable** and a Settings button, as does
any other unavailable failure.

`DictationSettingsMigration` moves the choice saved by Scient's earlier voice
controls into the grant once per device, after settings load. A grant chosen
since then wins. A ChatGPT choice it carries over without a sign-in is left to
the press to ask again.

## Long recordings

Nothing limits how long a dictation runs. `voice.dictate` takes one clip per
request, so `scientDictationPlatform.ts` captures the recording as T3 does and
cuts it while it arrives (`dictationPieces.ts`): at the first pause once a piece
is 10 seconds long, or else in the middle of its quietest frame in the 5 seconds
before 30 seconds. No audio is sent twice, so every transcribed word is kept.
Three pieces are transcribed at a time, while recording continues, and joined in
order. Silent stretches send nothing.

A failed piece is sent twice more, after 1 and 3 seconds, unless the engine
refused it for good (sign-in, key, quota, consent). An empty transcript for a
piece with half a second of speech counts as a failure. Speech there is measured
against the recording's noise floor, three times the level of its quietest
frames, so steady microphone noise is not speech. The floor hears the recording
in its own 20 ms frames from its start, each sample once, whatever the cuts and
however often a cut analyses audio again. Short stretches
joined into one ending add up. Once a piece fails, nothing new is sent. Waiting
and failed pieces are kept as Blobs, and a recording discarded while it streams
releases them.

## Failures and recovery

A failed dictation keeps its pieces under its recording URI, so T3's **Retry**
sends only the pieces still missing, without the microphone. What it heard so
far becomes a recovery for the draft it was for (`dictationRecovery.ts`). A
recovery belongs to that draft, not to the session.

Its fate is decided once:

- A Retry whose transcript reaches the draft supersedes it. That transcript is
  complete, so clean-up runs as usual.
- Anything else that discards the recording keeps the heard text: **Dismiss**
  (the × or Esc), closing a Retry before or during it, dictating into another
  draft, a disabled composer, or the session going away. The text gets the
  Words' spellings, never the provider's clean-up, and is never sent.

Deciding releases the recording's audio. A draft with a stored copy (a chat
draft or a question's answer) takes the text there at once, even while its
editor is disabled, so it is saved, follows the draft into the thread it becomes,
and goes when the draft is deleted. When a question's answer is sent while a
failed dictation still holds text for it, that text goes to the thread's own
draft instead, since resolution prunes the answer; the mark lives on that
recovery and goes with it. An
editor with no stored draft keeps the text in memory until an editor showing
that draft, on the same environment, can take it. In the composer, an open menu,
dialog, stash drawer or thread find takes Esc before the failed dictation does,
but only one that handles that key: not a layer around the composer, one in an
inert part of the window, or another composer's stash drawer.

Local models follow T3. A model with long-form support, such as ivrit.ai
Whisper for Hebrew, gets the whole recording in one pass when it ends. On a
synthesized three-minute Hebrew recording, one pass made 2.1% word errors
against 2.4% for 30-second pieces.

## Words, clean-up and analytics

`dictationSession.ts` reads Words and recognition hints from the environment's
Words list when a recording starts. With **Clean up dictation** on, the
transcript goes to the chat's provider, and a failure keeps the transcript as
heard. Each dictation reports the same analytics events as before; analytics
can never fail a dictation. A Retry is a job of its own marked `recovery: retry`.
Heard text kept from a failed dictation is a `recovery: partial` job that ends
cancelled, so it never counts as a whole transcription. It is reported in the
environment and language of the recording that failed.

The desktop app asks the system for the microphone before capture
(`microphoneAccess.ts`, T3's `requestPermission`). A refusal shows T3's
microphone settings action.

See [Transcription](./transcription.md) for the speech service and `voice.dictate`.
