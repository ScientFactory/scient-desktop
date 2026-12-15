# Make and review a podcast

## Choose the material

Open **Collections → Podcasts** from the main sidebar to browse saved episodes
across open projects. Choose **New podcast** and select the project where it
should be saved. In a project chat, the side panel’s **+ → Collections → Podcasts**
opens that project’s collection.

In a project’s **Files** panel, select a file or folder and choose **New →
Podcast**. A selected file is added to the setup. A selected folder opens the
source picker in that folder. You can also use **Make a podcast…** from a file
or folder’s context menu, or select papers in the project Library and choose
**Make a podcast**.

Use **Sources** to choose what to include. You can add project files, Library
papers, uploads, or pasted text. Clear a source’s checkbox to keep it in the
setup while excluding it from the episode. After writing, expand **Sources**
to see the material used, entries that supplied only an abstract, and any
files Scient could not read. PDF page ranges show where text was extracted.

## Write and listen

1. Choose the episode language, one or two speakers, and a voice for each
   speaker. Let Scient choose a length or enter a listening-time target from
   1 to 60 minutes. The finished runtime depends on the script and narrator.
2. Describe what the episode should cover in **Podcast prompt**. **Draft prompt
   in chat** puts a request into your chat composer for you to review and send.
   On a reply formatted as a podcast prompt, **Use as podcast prompt** brings it
   back into the open setup.
3. Choose **Write script** to read and edit the script in the side panel. It
   stays in that session’s draft until you generate audio. If **New podcast**
   asks to discard your unsaved script, choose **Cancel** to keep editing.
   In a two-speaker
   script, keep the `Host 1:` and `Host 2:` labels at the beginning of turns,
   including when the dialogue is in another language. Choose the narrator
   and select **Generate audio** when the script is ready. The setup’s
   **Generate podcast** starts writing and narration in one action.
4. Play the saved episode in the panel. Expand **Transcript** to read the words
   used for the recording. Open linked sources to check facts against the
   material used.

The selected **Writing model** receives your focus and the selected source
excerpts. An explicitly selected cloud narrator receives the script for
synthesis. The **Narrate with** control identifies that provider before
generation. See the [narration settings](./voice-dictation.md#podcast-narration)
and [Accounts and saved sign-ins](./accounts.md) for key setup.

Narration continues if you close the panel or chat, and the episode shows
its progress again when you reopen it. Server narration runs in the project’s
environment. Keep the desktop app open while a downloaded model generates
audio. **Stop** cancels narration. Scient saves the script and MP3 in the
project’s Podcasts collection.

On desktop, Automatic uses Chatterbox for Hebrew once you download it.
Pocket TTS and OpenAI Realtime are other Hebrew options. With Chatterbox,
you can listen to the opening while the rest of the episode is being generated.

## Reopen or recover an episode

Open **Collections → Podcasts** and choose the episode. Scient uses the
project’s `Podcasts/` folder for the Markdown script and matching MP3. When you
open a podcast Markdown file in **Files**, use **Podcast** to see its player
and source links and **Markdown** to view the document. Keep the recorded
script with its matching audio. Ask an agent to create a new script revision
when you want to revise an episode that already has a recording.

Use **Stop** during writing or narration. Saving finishes as a single step
in the panel. If writing stopped before the script was ready, use **Retry
script** or return to setup. When a completed script is available, **Retry
audio** reuses it. When narration finished but the MP3 wasn't saved, **Retry
saving** saves that recording without narrating again. If a desktop upload
fails, keep Scient open and retry before generating another episode. Scient
keeps the latest unsaved recording in memory. If the temporary MP3
has expired, **Retry audio** generates a new recording and may incur charges
from your selected provider. For an interrupted
project job, reopen the saved script in the collection and follow the recovery
message.

## Ask an agent

In a project chat, ask an agent with podcast tools to create, list, read, or
revise a script and to start, check, or cancel narration. Name the project
sources and the intended language and speakers. For example, ask for a short
briefing based on two papers and ask to review the script before narration.
Project and tool permissions apply. Cloud narration started by an agent also
uses the account’s agent-use authorization. See [MCP servers and skills](./tools.md).
