# Voice dictation

Scient desktop transcribes a voice recording with a local model, ChatGPT, Apple Speech, or a configured cloud speech engine. You can optionally ask the selected AI provider to correct the
resulting transcript text before Scient inserts or sends it.

1. Select the microphone in the chat composer, or press `⌘⇧Space` on macOS or
   `Ctrl+Shift+Space` elsewhere.
2. On first use, choose a model. Scient suggests a local model for your
   language and offers ChatGPT if you are signed in. A local model is downloaded
   once. You can cancel and resume the download later.
3. Allow microphone access if asked.
4. While recording, choose cancel, insert the transcript, or transcribe and
   send. `Esc` cancels. `Enter`, the shortcut or a second press of the
   microphone inserts. Only **Transcribe and send** sends. You can choose it
   while Scient is transcribing and undo that choice before the text is ready.
   Retry always inserts the text for review.

There is no fixed length. In a long recording Scient looks for a pause every
two to three minutes, transcribes the parts in order after you stop, and joins
them. You can keep typing and use the other composer controls meanwhile. The
transcript goes after what you typed.

With a local model that can stream, on a computer fast enough for it, the words
appear muted in the composer as you speak. They are provisional. They are not
part of your draft and are replaced by the final transcript when you stop.

To change the shortcut, open **Settings → Keybindings** and edit
**Composer: Start or Finish Dictation**. It does not run in the terminal.

## Go to another thread while you dictate

The recording goes on when you open another thread or Settings. A small bar at
the top shows the thread you are dictating to. Select its name to go back, or
its stop button to insert the transcript there. The microphone is off
elsewhere until you finish. `Esc` does not discard a recording you started in
another thread. When the text is ready, Scient says which thread it was added
to. If you chose **Transcribe and send** and then left the thread, the text
waits in its draft for you to send.

## Dictate comments

The microphone is also in quote comments, diff and file comments, pull request
comments and reviews, issues, and the browser's annotation box. It appears once
dictation is set up. `Enter` or the microphone inserts the words. The form's own
button, such as **Comment**, **Save** or **Attach**, finishes the recording and
then submits it. If you cancel or the transcription fails, nothing is submitted.
A recording for a comment ends when you close the comment.

If access is blocked, select **Microphone settings** beside the microphone.
You can also open **Settings → General → Permissions → Review access** to
check access on this computer.

- **macOS** — Turn on Scient under **Privacy & Security → Microphone**.
  Restart Scient if macOS asks.
- **Windows** — Turn on microphone access for the device and desktop
  apps. The desktop setting also affects other apps on this PC.
- **Linux** — Choose an input under **Sound** and unmute it. Check your
  desktop’s privacy settings and any permissions for the app package.
  If Scient cannot open the settings, it shows steps to follow manually.

If your organization locks a setting, contact your administrator.
Select the microphone again when you want to record. Changing a
permission never starts a recording.

Dictation continues the current draft without forcing a new line. Existing
spaces and paragraph breaks you entered are preserved. Speech-recognition
segment boundaries do not introduce paragraph breaks.

With a local model, audio and the initial transcript are processed by a bundled
local speech model. Audio remains on the local computer and is never sent to
Scient or an AI provider.

## Dictate with ChatGPT

If Scient Agent or Codex is signed in to ChatGPT, you can dictate with ChatGPT
instead of a local model: choose **ChatGPT** the first time you use the
microphone, or later in **Settings → Voice & Transcription**. Nothing is downloaded, and it
works the same on any computer, however old. Each recording is uploaded with
your ChatGPT sign-in to ChatGPT's own dictation service, the one the ChatGPT and
Codex apps use, and the text comes back to your draft.

Nothing is sent until you choose ChatGPT. With **Automatic** selected under
**Cloud engines → ChatGPT**, Scient uses the chat’s ChatGPT connection when it
can. Otherwise it uses a signed-in Codex connection, or Scient Agent if Codex
is unavailable. You can also select a specific connection. Dictation with
ChatGPT needs an internet connection, and through Scient Agent it needs
version 0.1.9 or newer.

In a chat on another computer, Scient uses the ChatGPT sign-in on the computer
you are using first. If that one is signed out, not responding or taking too long,
it sends the recording to the chat's computer, whose sign-in can be a different
ChatGPT account. If you select a specific connection, Scient uses only that one. You can
keep dictating a draft while the chat's computer is disconnected, as long as this
computer can transcribe.

## Dictate with Apple Speech

On a Mac with macOS 26 or later you can choose **Apple Speech** under **Dictate
with**. The audio stays on your Mac. macOS may download a language the first
time you use it. The text appears after you stop.

## When transcription fails

The message beside the microphone offers what fixes the problem: **Sign in**,
**Settings**, **Record again** or **Retry**. If Scient heard nothing, it says so
for a moment and leaves the draft unchanged.

When only part of a long recording fails, **Retry** sends just the missing
parts. **Recover text** inserts the words up to the first missing part. You can
also copy those words. Retry keeps later words in order and avoids repeating
anything you already recovered. Scient never changes your clipboard by itself.

If the microphone disconnects, Scient stops recording. When audio is available,
**Retry** transcribes what was captured. Review the ending before sending, since
the interruption may have cut it short.

Scient keeps the recording until you retry it, start another one, discard the
draft or close the app. In a new chat, retry before you send the first message.
It holds the five most recent failed recordings. Select **Retry** beside the
microphone to transcribe one again. Retry uses the engine selected now, so you
can sign in again or choose another engine first. It adds the text to your draft
without sending it.

**Clean up** in **Settings → Voice & Transcription** is off by default.
When it remains off, a local model's transcript stays on your computer. When
you turn it on, Scient sends the transcript text—not the recording—to the
selected, authenticated AI provider, together with the selected language when
one is set. While correction is pending, you can use the original transcript
immediately. If the provider is unavailable, unsupported, not authenticated,
times out, or returns an invalid correction, Scient falls back to the exact
original transcript.

To use a cloud speech engine, choose its card in **Settings → Voice & Transcription**.
The card shows where audio goes. Its keys are in **Accounts & secrets**; **Keys** on the Voice page
opens them.

Voice dictation is available in the desktop app. The macOS voice runtime
requires macOS 12 or newer.

To change models later, open **Settings → Voice & Transcription**. **Dictate with** lists what
you can use now and changes it at once. If no local model is installed it offers to download one,
and if ChatGPT is signed out it leads to the sign-in. The page shows which model
is recommended for your language, which model is in use, download
progress, and removal controls.

## Record a session

Open **Collections → Sessions** in the sidebar to see all your sessions. In a
project chat, choose **+ → Collections → Sessions** in the side panel to see
just that project's sessions.

Choose **Record** in Sessions or **Record a lesson** from a project's sidebar menu.
Pick the project, session type, language and microphone, then choose **Start recording**.
Scient remembers the type and language for next time. Choose Hebrew explicitly for a
Hebrew lesson.

- Live captions use the recording engine for the selected language. They are a preview.
- Scient saves the audio to the project every second and recovers it after an interruption.
- **Mark** saves the current timestamp. **Pause** and **Resume** control the recording.
- **Stop** saves the recording and starts transcription with the default engine. Lecture notes
  include concepts, derivations and open questions. Meeting notes include decisions and
  action items. Interview notes include themes and candidate quotes.

### Ask a question out loud

Select **Talk** to ask about the lesson while it records. Recording pauses for
the whole conversation, so neither your question nor the answer is recorded.
**End and resume** goes back to recording. Use headphones, so the answer is not
heard by the microphone.

- With Scient Agent signed in to ChatGPT, ChatGPT answers. Your questions go to
  a **Lesson questions** thread in the project, which reads the live captions.
- Otherwise, if you added an OpenAI speech engine under **Cloud engines** and
  allowed audio uploads, OpenAI's realtime model answers with your own key. It
  hears the most recent part of the lesson's captions.

Talk is hidden when neither is set up.

## Manage sessions

**Sessions** shows recordings you made or added and transcripts you imported.
Use **Add → From your projects…** to find audio and video already in a project.
**Add → Audio or video files…** can also copy a file from outside the project.

- Select recordings in one project and choose **Combine** to play them in order
  on one timeline. Use the part menus to reorder or remove a part, or choose
  **Split into sessions** to restore the earlier sessions.
- **Transcript** shows each part's text and markers. Open a part's recording to
  transcribe it, review corrections or export its transcript.
- **Material** links files and Library sources, with optional pages and a recording moment.
  A check mark includes an item when making notes or asking in chat.
- **Notes → Make notes** uses the session type. Earlier versions remain available.
- **Ask in chat** attaches the chosen transcript versions, saved session and
  recording notes, and selected material.
  Timestamp links from that context continue to use the saved transcript after reorder or split.
- **Move to Trash** puts the session's files in its project's recoverable session Trash.
  **Sessions → Trash → Restore** puts the files back. Linked material stays in its original location.

## Recordings defaults

Transcription, podcasts and WhatsApp voice notes read audio with FFmpeg. Scient
uses the FFmpeg on the computer running its server when there is one. Otherwise
it downloads its own audio-only copy (about 5 MB) the first time it needs one.
On Windows on Arm, [install FFmpeg](https://ffmpeg.org/download.html), put
`ffmpeg` and `ffprobe` on that computer's PATH and restart Scient.

Under **Settings → Voice & Transcription → Recordings**, **Recording engine** sets
the recording engine for each language. The Recordings dialog preselects that
engine, and agents use it when starting a transcription without an explicit engine.
Pick the recording language on the left, or choose **Automatic detection** for
jobs that let the engine detect the language. Choose an engine on the right or
leave **Recommended engine** selected. When you start a job from the Recordings
page, you can override the default for that job. If Scient detects the language,
the dialog prefers its saved engine and otherwise uses the automatic-detection default.
Thorough correction still requires an estimate before each job.

For a selected project, enter a notes recipe to generate `notes.md` beside the
completed transcript. An empty recipe leaves automatic notes off. When notes
are enabled, Scient sends the transcript text to the configured correction
model. The original audio stays at its source.

## Podcast narration

See [Make and review a podcast](./podcasts.md) for episode setup, script review,
playback and recovery.

Under **Voice & Transcription → Narration**, choose the engine for **Generate audio**.

- **Automatic** uses Phonon for English when available and can fall back to an installed Kokoro model. On desktop, it selects Chatterbox for Hebrew.
- **Narration models on this computer** includes Phonon, Kokoro, Chatterbox, Pocket TTS, Supertonic, and KittenTTS. Download a model to select it under **Narrate with**. Open a model to preview or manage its voices.
- **Grok sign-in** uses the Grok sign-in in Scient Agent 0.2.0 or later, so no API key is needed. It appears once Scient Agent on this environment is signed in to Grok. xAI receives the script. Grok narrates English with the Eve and Rex voices.
- **OpenAI Realtime**, **xAI Voice**, and **OpenRouter (Voxtral Mini TTS)** use the corresponding API key configured under **Cloud engines** in this environment. The selected provider receives the script and supports two distinct host voices.
- **Off** disables audio generation. Saved podcasts remain playable.

Chatterbox, Supertonic and KittenTTS use Python 3.11 or 3.12. On Mac they
require Apple silicon. Chatterbox requires macOS 13 or later, and Supertonic
and KittenTTS require macOS 14 or later.
On Windows ARM64, Supertonic requires Python 3.12.
An **Unavailable** label means the runtime has no compatible download for
this computer.

Choose **Language** when creating an episode. Phonon, Kokoro, KittenTTS, the Grok sign-in, and the configured Voxtral voices narrate in English. Chatterbox, Pocket TTS, and OpenAI Realtime support Hebrew. ChatGPT sign-in is available for dictation.

## Cloud speech engines

Under **Cloud engines**, select **Add a provider…**. **Key** offers the keys in
**Accounts & secrets** and the saved **Custom models** connections for the provider's
address, and starts on a connection's key when one matches. **Add a key in Accounts…** saves an
ordinary key there. **Manage key…** on an engine opens its key in Accounts. Changing an engine's
key for the same address keeps your choice to send it dictation; a new address asks again. A connection test sends a short
silent sample. Choose **Use for dictation** to allow that engine to receive
microphone clips and any supported Words hints. Choose a default engine for lessons and meetings separately under **Recordings**.
