# Voice dictation

Scient desktop transcribes a short voice recording with a local model, ChatGPT, or a configured cloud speech engine. You can optionally ask the selected AI provider to correct the
resulting transcript text before Scient inserts or sends it.

1. Select the microphone in the chat composer.
2. On first use, choose a model. Scient suggests a local model for your
   language and offers ChatGPT if you are signed in. A local model is downloaded
   once. You can cancel and resume the download later.
3. Allow microphone access if asked.
4. While recording, choose cancel, insert the transcript, or transcribe and
   send. `Esc` cancels and `Enter` inserts.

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
requires macOS 12 or newer. A recording is limited to three minutes. If no
speech is detected, Scient leaves the draft unchanged.

To change models later, open **Settings → Voice & Transcription**. The page shows which model
is recommended for your language, which model is in use, download
progress, and removal controls.

## Record a session

Open **Collections → Sessions** in the sidebar to see all your sessions. In a
project chat, choose **+ → Collections → Sessions** in the side panel to see
just that project's sessions.

Choose **Record** in Sessions or **Record a lesson** from a project's sidebar menu.
Recording starts at once, in the current project or the last one you used, and
the session's page opens. Edit the title and session type on the page.

- The recorder sits where the player goes: time, microphone level, **Mark**,
  **Talk**, **Pause** and **Stop**. **⋯ → Discard recording** deletes it.
- Live captions fill the transcript area. They are a preview.
- Away from the page, a small recorder at the top keeps **Pause** and **Stop**.
- Scient saves the audio to the project every second and recovers it after an interruption.
- **Stop** saves the recording and transcribes it on the same page with your
  Recordings settings. The page shows progress with **Cancel**, or the reason it
  failed with **Try again**. Lecture notes include concepts, derivations and open
  questions. Meeting notes include decisions and action items. Interview notes
  include themes and candidate quotes.
- **⋯ → Transcribe again** reruns a recording with another engine or language.

### The session page

A session's page holds its player, transcript, notes and material, at full height.

- **Follow** keeps the playing line in view. **Find** (⌘F or Ctrl+F) searches the
  transcript. **⋯** copies or exports it, shows timed lines, changes the session
  type and opens **Recording details**.
- While a recording is transcribed, the page shows the text as it arrives, with
  progress and **Cancel**. A failure shows its reason and **Try again**. A
  recording that was never transcribed shows **Transcribe**.
- **⋯ → Correct** runs a Quick correction of the newest transcript with your text
  model. **Version** switches between transcripts; a new transcription or
  correction becomes the one shown.
- After a meeting or interview is transcribed, Scient finds who spoke on your
  computer and labels the lines **Speaker 1**, **Speaker 2**… If you set up a
  text model, it names a speaker when the conversation says who they are.
  GPT-6.3 Astra and xAI name speakers as they transcribe; imported meeting
  transcripts keep theirs. Lectures are not labelled. **⋯ → Find speakers** labels
  any transcript, optionally for a given number of speakers. The first run
  downloads the speaker model (about 110 MB).
- Click a speaker's name to rename them. The new name replaces that speaker
  everywhere in the recording, as a new version, and goes into **Ask in chat**.
  Typing another speaker's name merges the two; the arrow beside a name offers
  **Merge into** without typing.
- The bookmark button in the player marks the playing moment. Marks show on the
  seek bar; click one to play from there.
- While a session still has its first name, such as "Recording 8:49 PM" or the
  file name, the page suggests a title from what was said. Click it to use it.
- A session of two or more recordings plays them as one timeline and shows
  **Part 1**, **Part 2**… to switch between them. **⋯** moves, removes or splits
  parts.
- **Notes** makes notes of the kind you choose: the session type's own notes
  (lesson, meeting or interview), **Summary**, **Study notes** or **Action items**.
  Notes read every part and the selected material. **Rewrite** writes the shown
  notes again as a new version, **New notes** adds another kind, and **Edit**
  opens them as a document. Earlier versions stay in the list.
- **Material** uses the same picker as Podcasts: **Add** chooses project files or
  Library papers, and **Upload files** or dropping files on it copies them into
  the project. A check mark includes an item when making notes or asking in chat.
  Point at an item and click the link button to tie it to the playing moment.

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
**Add → Files…** takes audio, video and transcript files (SRT, VTT, ASS and Word);
the file type decides. **Add → From your projects…** finds audio and video
already in a project. Added recordings are transcribed with your Recordings
settings, one after another. **Transcribe** in the file viewer does the same.

The list works like Podcasts. Each row shows the project, the speakers' names
(or how many speakers there are) and the date, with sections by date when sorted
by newest.

- The play button plays a recording under its row without opening it.
- The filter button narrows the list by state or project, and opens
  **Archive** and **Trash**. The sort menu orders by newest, oldest, length or
  title. The grid button shows cards instead of rows.
- Right-click a row, or click its **⋯**, to open, select, transcribe, import a
  transcript, show info, rename or move it to the Trash.
- ⌘-click (Ctrl-click on Windows and Linux) or **Select** starts selecting; then every
  row has a check box. The bar above the list combines, transcribes or trashes
  the selected sessions.
- Select recordings in one project and choose **Combine** to play them in order
  on one timeline. On the session's page, **⋯** reorders or removes the part
  being played, or **Split into sessions** restores the earlier sessions.
- **Ask in chat** attaches the chosen transcript versions, saved session and
  recording notes, and selected material.
  Timestamp links from that context continue to use the saved transcript after reorder or split.
- **Move to Trash** puts the session's files in its project's recoverable session Trash.
  **Filter → Trash → Restore** puts the files back. Linked material stays in its original location.

## Recordings settings

Transcription, podcasts and WhatsApp voice notes read audio with FFmpeg. Scient
uses the FFmpeg on the computer running its server when there is one. Otherwise
it downloads its own audio-only copy (about 5 MB) the first time it needs one.
On Windows on Arm, [install FFmpeg](https://ffmpeg.org/download.html), put
`ffmpeg` and `ffprobe` on that computer's PATH and restart Scient.

Under **Settings → Voice & Transcription → Recordings**:

- **Transcribe with** picks the engine, grouped by account and then model.
  **Automatic** lets the session type decide: lectures use your dictation
  engine; meetings and interviews use a ChatGPT model that tells speakers apart
  when your ChatGPT sign-in has one. Agents use the same choice.
- **Find speakers with** picks the speaker model: **Nemotron** tells up to eight
  speakers apart; **pyannote** handles more. **Automatic** uses Nemotron unless
  you ask Find speakers for more than eight. The option is hidden on computers
  that can't run either.
- **Language**, **Correction** (with its model), **Microphone** and **Words** apply
  to every recording.

If the chosen engine can't run, Scient uses your dictation engine, then a
downloaded local model, then a signed-in ChatGPT. When none is ready, the
session's page offers one choice and remembers it. Thorough correction needs an
estimate, so recordings transcribed on Stop use Quick.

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
