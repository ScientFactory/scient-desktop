# Native podcasts in Scient

This is the working instruction file for the feature. The defaults below are
starting points. Resolve open decisions here as we work through the checklist.

## What the feature should do

A researcher should be able to turn a project folder or material from the
project Library (Sources) into a short podcast, then listen to it and check
its claims against the original material. The whole workflow should be
available inside Scient, from choosing inputs to opening the finished files.

## Podcast collection

The sidebar's four-square **Collections** menu groups Library, Sessions and Podcasts.
The global Podcasts page lists saved episodes across projects, with playback and scripts.
Its **New podcast** action asks for a project and opens the composer in a thread.
Inside a thread, the side-panel Collections menu offers Library and Podcasts. Choosing
Podcasts opens the creation form in that panel. Folder, Library and answer actions from
the thread can preselect material for it. Sessions remains in the global sidebar menu.
Existing thread episodes and older podcast Markdown documents remain readable.

The researcher can paste source text, attach local files, and select project files or
Library papers. Create drafts the spoken script using standalone text generation,
then renders speech and saves a matching MP3 and Markdown script in the project's
`Podcasts/` folder. The Markdown contains only the text used for narration. Podcast
creation does not open a chat, post to an existing thread, or create a planning document.
Episode duration is a target of 1–60 minutes. English Phonon scripts budget 167 words
per minute. The language list follows the configured narration engine.

## Narration engine selection for the redesign

Follow the **Dictate with** engine-selection flow in Voice & Transcription.
**Narrate with** has its own saved selection. In order, offer
**Automatic** (local), **ChatGPT**, installed local narration models, configured
cloud narration engines shown as model and host, and **Off**. Off disables
narration and still allows script creation and playback of saved recordings.

Manage ChatGPT sign-in and cloud engine setup in **Cloud engines**, using the
existing provider sign-in and **Accounts & secrets** flows. Show ChatGPT's
sign-in-required state in the picker. List only configured engines that can
actually synthesize speech. Validate the selected cloud engine for the active
environment before saving the choice. Preserve an unavailable selection and
show its status so the user can repair it or explicitly choose another engine.
The episode panel uses the saved selection when generating audio. Selecting
a voice leaves the writing model and approved script intact.

## Possible follow-up workflow

1. Choose **Create podcast…** from a project folder or from Sources. Open the
   same dialog for both. In Sources, start with selected records and offer an
   explicit **Entire Library** choice.
2. Review the materials and remove anything that should be excluded. Start with
   PDFs with extractable text, Markdown, and plain text. Label Sources records
   that will use an abstract, and show items that will be skipped and why.
3. Optionally add a focus, such as “Where do these papers disagree?” Default to a
   short, single-narrator research briefing. Show which providers will receive
   excerpts or the script before the user starts generation.
4. Generate in the background with progress and cancellation. Save the
   Markdown transcript before synthesizing audio so speech can be retried
   without rewriting the script.
5. Save a playable MP3 and its transcript in the project. Open the MP3 in
   Scient’s existing audio preview. Link transcript claims back to their source
   files or Library records, with PDF page numbers when available.

## Narration assets and distribution

Desktop retains the existing Kokoro model directory under
`speech-models/kokoro/<revision>`. The client pins weights, tokenizer files and
voices to the same Hugging Face commit. The distributions verify SHA-256 before
loading model assets. A corrupt desktop file is replaced by a verified download.
The web worker uses a separate, revision-scoped cache.

Settings → About → Open source licenses lists the Kokoro model assets and library,
the phonemizer wrapper and embedded eSpeak NG runtime, and the MP3 encoder. The
renderer loads the published LAME JavaScript module as a separate asset. Server
podcast jobs use the FFmpeg executable available in their project environment.

Before distribution, resolve these packaging decisions:

- Confirm the corresponding eSpeak NG source, build inputs and notices for the
  binary embedded in phonemizer 1.2.1, and review the GPL obligations for the
  combined worker. The wrapper's Apache-2.0 notice covers the wrapper.
- Confirm the LGPL source-delivery and user replacement or relinking mechanism
  for the exact LAME module in web and signed desktop distributions. The
  separate module and notices document the dependency. They leave installer
  replaceability and release source delivery to be verified. The pinned
  phonemizer source contains the compiled eSpeak worker and voice data.
  Confirm the corresponding eSpeak source and build inputs, or choose a
  different phonemizer, before approving distribution.

## TODO

- [ ] Confirm where **Create podcast…** appears in Files and Sources, and how
      the folder picker handles nested folders.
- [ ] Build the shared review dialog with input selection, exclusions, an
      optional focus, and provider disclosure.
- [ ] Resolve the confirmed inputs in the project’s environment. Bound file
      counts and extraction size, and make any omissions visible.
- [ ] Draft the briefing from the confirmed material. Preserve disagreements
      and distinguish results based only on abstracts. Validate transcript
      citations against the selected inputs before saving.
- [x] Use local Kokoro for speech and expose its setup in Scient.
      Keep synthesis behind a provider adapter.
- [x] Show progress, stop local narration, and retry audio or saving.
      Publish the MP3 only when synthesis is complete.
- [x] Preserve both outputs per version and connect them to playback and the transcript.
- [ ] Verify both entry points, abstract-only and unsupported inputs, citation
      links, cancellation, speech retry, and chat responsiveness during a run.

Defer OCR, feeds, and publishing until the basic workflow
has been reviewed.
