# Transcription

Scient dictation and recordings share the environment speech service, model
catalog and native worker. The Scient composer and citation controls capture
dictation. The Transcription settings page manages models and engine choices.
On desktop, Electron handles microphone permission and offers to remove
previous local model files after successful catalog dictation. Local inference
runs on the environment host. Supported cloud bindings and ChatGPT use their
respective server adapters. Mobile retains its provider-only cloud compatibility
route during the transition. Its OpenAI, xAI and OpenRouter slots use the
connected environment's designated Accounts key or external credential
reference. Mobile Set Key updates that slot and the server resolves its key
when handling an upload.

## Podcast narration

A saved podcast uses a project Markdown document with episode and script-version
IDs in its front matter. The script body is the narration input. The collection
discovers Markdown and MP3 files in `Podcasts/`. A podcast Markdown document opened
from Files keeps its player. The panel’s **Write script**
action keeps the editable script in the draft until generation starts.

Phonon and API-key narration for current script versions use `PodcastJobs` on the
project host. Both the panel and the podcast agent tools use that service.
The server uses FFmpeg to encode speech and publishes audio against the matching
saved script. Jobs persist state and staged audio in the project. After a
restart, status can identify an interrupted job or a completed pair. Retrying
an interruption or a staged save is explicit. An agent job’s account scope
remains attached to its originating authorization.

Downloaded desktop models render and encode on the computer running the app.
They hand the completed MP3 to `PodcastJobs`, which owns staging and publishing
against the matching project script. A view asks for one status, then follows
`projects.subscribePodcastJobs` for the project, including changes to its
Podcasts folder.
Cloud adapters receive the script in bounded pieces and resolve credentials
on the project host. ChatGPT subscription narration has no adapter here.

## Recording jobs

The server accepts authenticated commands at `POST /api/transcription/jobs`.
Commands require filesystem read and write grants and the orchestration operate
grant. Paths refer to the server host. The server runs one long transcription
at a time.

| Action               | Body fields besides `action` and `project`                                                                                                                                      |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start`              | Absolute `source`, `engine`, `model`, `language`, optional `rule`, `providerInstanceId`, `cloudEngineId`, `resume`, `range`, correction `mode`, `subtitleMode`, and `subtitles` |
| `status`, `cancel`   | Revision `id`                                                                                                                                                                   |
| `discover-subtitles` | Absolute media `source`                                                                                                                                                         |
| `use-subtitles`      | Absolute media `source` and `subtitles` selection                                                                                                                               |
| `list`               | None                                                                                                                                                                            |

`list` accepts `includeCreated` to include revision timestamps and sort newest first. With `query`, it also returns a short matching excerpt from a completed transcript. With `source`, it returns only that file's revisions.
`inventory` accepts an optional `language` and `details` flag. It returns
engine availability and recommendations without account secrets.
`revision` takes a revision `id`. A completed revision returns the published
segments and correction review items. An unfinished revision returns segments
from complete checkpoint records without modifying the ledger.

The Recordings UI registers added media with `media-register` and reads it
with `media-list`. Add first registers each file with `onlyInProject`, which
resolves real paths and registers nothing for a file outside the project; those
files are then copied in and registered. These registrations stay in the
project if the dialog is dismissed. `media-list` also returns audio and video
files found in the project that were never registered, from a bounded walk
(20,000 entries, depth 12, 500 files) that skips hidden folders, `node_modules`,
`__pycache__`, `venv`, the project's `Transcripts` folder and symbolic links.
Each project's walk is reused for 10 seconds, so the page's 3-second poll does
not rescan. A found file's duration appears once its background probe finishes.
`recording-rename` stores a shown `title` in the media record; an empty title
returns to the file name, and registering again keeps it. `recording-trash`
moves the media file, every revision directory whose `job.json` names that
source, and their notes to the host's Trash, then removes the media record. It
refuses while the source is queued or transcribing. `start-batch` accepts up to 20 recordings in one project and runs
them serially through the same job admission and checkpoint pipeline. Pending
batch requests live in process memory. `pause` stops the active job with its
checkpoints intact. An explicit resume fails if its original settings,
vocabulary or source have changed. An explicit rerun gets a fresh revision.

### Sessions

The `session` action uses the same job endpoint. Each added recording starts as a
single session, materialized on first use. The media record carries the recording
ID and, after materialization, a content hash for verified relocation. A
relocated file uses a separate media path, so earlier transcript jobs keep
their source identity.

`Transcripts/sessions/index.json` stores versioned session membership. A single
atomic write publishes Combine, Split, or a reorder. The file-move journal in
that index lets Trash and Restore recover after an interruption. Session Trash
uses a project-local bundle so it can restore IDs and paths on every host.
Audio, linked source documents, and transcript revisions are never concatenated.
A chat or notes run gets a separate context manifest and copies of its selected
transcript versions. Citation URLs address the context, recording ID, and source time.

`name-speaker` stores a name for one voice of one recording in the session's
`speakers` list, keyed by recording ID and the transcript's own label. The
transcript files are not rewritten; the page shows the name, and a snapshot
writes it into its copied evidence. Imported meeting transcripts keep the
speaker as a "Name:" prefix, which the page and the snapshot treat the same
way. Combine, Split and remove-part carry names with their recording.
`select-revision` without a revision follows the newest transcript again; the
client sends it after it starts a transcription or correction of that part.

One page, `RecordingView`, shows a recording or a session, live text while it
transcribes, and a cited snapshot read-only. `suggest-title` asks the thread
title generator for a name from the start of a completed transcript and saves
the answer as `title-suggestion.json` in the revision, so the text model is
asked once per transcript.

`list` with `includeCreated` names the voices of each completed transcript as
`speakers`, in order of their first words, with "Name:" prefixes read for
imported transcripts. Like the review count, the facts are parsed once per
version of `transcript.json` (keyed by size and modification time). The Sessions
list maps them through the session's names and shows the names, or a count when
every voice is unnamed.

The page's one notes screen lists the session's notes, those of the sessions it
was combined from and those of each part's transcript, each file once. With a
session it makes notes through `session-make`, which reads every part and the
selected material; `recipe` and `modelSelection` are optional there and default
to the session type's notes and the project's notes model. A page without a
session uses the per-revision `make`. Material uses the Podcasts source picker;
uploads are copied into the project first, since material references project
files.

#### Finding speakers

Two local speaker models label transcripts without speakers. Nemotron-3-Diarization
(Q8_0 GGUF, OpenMDW) runs on transcribe-cpp's diarize role and tells up to eight
voices apart. pyannote segmentation 3.0 with WeSpeaker ResNet34-LM embeddings runs
through `sherpa-onnx-node` and clusters any number (threshold 0.9, or the count the
person gives). Both run in the isolated speech worker: sherpa's `process()` blocks,
and its packages carry their own ONNX Runtime, which must not share a process with
`onnxruntime-node`. `diarize.ts` feeds the worker 30 s pieces: Nemotron's memory then
stays flat, where `run()` on an hour peaked at 1.5 GB. pyannote keeps the pieces and
processes the whole recording at the end, about 1 GB for an hour. Nemotron uses Metal
on macOS and the CPU elsewhere: on the Windows test PC Vulkan was only 1.4× faster and
took 9 s to load. Both use at most four threads.

The model files, their licence and Nemotron's NOTICE are pinned by size and sha256
in `speech/diarizer.ts` and downloaded on first use. They are `machineLocal`: on
Windows they go to `%LOCALAPPDATA%\Scient\<profile>\<state>\speech\models`,
never the roaming profile, and the store reads each new file once so Defender scans
it at download rather than at first load. `ServerEnvironment` advertises the
models this computer can run as `capabilities.speakerFinders`; the client hides the
setting and the menu item without them.

`assignSpeakers` gives each line the voice that overlaps it most, else the nearest
turn within 1.5 s, else the previous line's, and numbers voices by first word. A
line over 4 s where two voices each cover 35% gets `needsReview`. The user's text
model may then propose names; `acceptSpeakerNames` keeps one only if it appears in
a cited line of that speaker or next to their turn, is unique and fits 40
characters. Without a text model the labels stay.

A Meeting or Interview job runs this after transcription unless its engine
identified speakers or the transcript already has them; a failure leaves the
transcript as it is. `find-speakers` runs it on demand as a `speakersOnly`
revision. A failed or canceled run removes its revision, so the parent stays the
newest, and `status` still answers for it from memory. `speaker-rename` writes a
`speakersOnly` revision with one label renamed; a name another speaker has merges
the two. Session `name-speaker` names still show for transcripts that hold no
labels themselves, such as imported "Name:" prefixes.

### Lessons

A microphone capture can be a lesson. `capture-start` takes the capture `id`
and the recording `language`, renews the capture lease and returns the
recording default engine for that language as `captions`
(`{ kind: "local", modelId }`, `{ kind: "cloud", engineId }` or
`{ kind: "chatgpt", instanceId }`), or `transcription: "unavailable"` when no
engine can transcribe. Dictation carries no project, so a cloud default whose
key is kept for one project gets no captions; its job still uses that key.
`talk.openai` says whether an OpenAI speech engine with
upload consent exists.

The window cuts its own microphone stream into clips at a pause after 10
seconds, or at 30 seconds, and sends each to `voice.dictate` with that engine.
One clip is transcribed at a time and one waits; a newer clip replaces the
waiting one. `capture-caption` saves each result by window index under the
capture directory and rewrites `captions.md` there. Captions are provisional
and are deleted with the capture.

`capture-finish` with `lesson: { language, sessionType?, title?, prefer? }`
saves the type and title to the capture session, publishes the recording (the
title becomes its readable name), then starts a job through the same path as
`start-default`, as `transcription: "started"`, or `"queued"` behind the running
job. `capture-discard` ends a capture and deletes its directory.

`start-default` transcribes up to 20 sources with the saved
`recordingDefaults`, in order. With no explicit `engine`,
`resolveDefaultEngine` tries the saved engine (`engines[language]`, then
`engines.auto`); for a meeting or interview with none saved, a ChatGPT model
that labels speakers; then the window's dictation engine, passed as `prefer`
because dictation settings live in the window; then a ready local model; then a
signed-in ChatGPT. When none is ready it fails with `model-unavailable`, and the
page offers one choice. `previousId` with one source reruns that job. The job is
marked `lesson` in `job.json` when it came from a capture. It uses Quick
correction when the default is Thorough, because nobody is there to approve an estimate. When it completes, the server makes notes with
the `lesson` recipe, which reads the whole transcript section by section. A
nonempty project notes recipe replaces the built-in lesson instruction. The
direct `notes.md` generator skips lesson jobs. Finishing keeps every saved
chunk in index order, so a lost chunk costs only its own audio. The window
keeps the lease while it saves, and the server refuses later chunks, captions
and touches for a capture it has already published.

`capture-talk` takes the window's WebRTC offer, resolves the key of the first
OpenAI speech engine with upload consent, and posts the offer to
`https://api.openai.com/v1/realtime/calls` with `gpt-realtime-2.1`. Its
instructions carry the latest captions that fit in 24,000 bytes. The key stays
on the server; the window reads the call's events on its own data channel. For
ChatGPT, notes `lesson-talk` with the capture ID launches a **Lesson questions**
project thread that knows the captions path, and the window holds a Scient
Agent live voice call in its own agent for that thread.

The authenticated notes endpoint, `POST /api/transcription/notes`, uses the same
grants and resolves a registered project before accessing revisions. Each notes
recipe (`summary`, `study-notes`, `action-items` or `lesson`) launches a project-root thread with the Transcripts skill. Its manifest
associates the thread and Markdown output with the recording's root revision,
so notes stay visible when the user switches transcript versions. Ask drafts store their thread ID, source revision and source-time range alongside the recording.

`project` is the absolute project folder. Use `auto` for automatic language
selection. Local jobs use the `local` engine and take an installed speech
catalog model ID or an absolute path to a local GGUF. ChatGPT jobs use
`chatgpt` for both engine and model and use the configured Codex instance.
To identify speakers, pass one of the instance's models that accept audio as
`model`; `scient_transcription_engines` lists them as `chatgpt.speakerModels`.
Pass `providerInstanceId` to select an instance. Otherwise the server uses the
first enabled Codex instance. The OpenAI engine uses `gpt-transcribe`, and the
xAI engine uses `grok-voice-transcribe-2.0` with `diarize=true`: consecutive
words of one voice become a segment labelled "Speaker N". The numbers hold within
one request window. The OpenRouter engine uses a configured transcription model
and requests zero data retention.

Both decode passes start at the beginning. The first counts planned windows.
The second streams PCM again and recognizes only unfinished speech windows.
The decoder uses the server's `SERVE_EMU_FFMPEG` override, then `ffmpeg` on the
host's PATH, then Scient's own audio-only build, downloaded on first use. See
[Media tools](../operations/media-tools.md). Listing and capture never download it.
Jobs and resumes record the path they ran, but resume compares only the decoder
version, so a reinstalled copy still resumes.
Silero gates all window rules. Local jobs default to `meetily` unless the model
name identifies Cohere, which defaults to `fixed` at 28 seconds. Text-only
providers can explicitly request `short` for finer window-level timestamps.
Models that identify speakers use `long`, up to five minutes with pauses kept.

`speakerRecognizer.ts` transcribes each long window in its own ephemeral Codex
thread, with the user's MCP servers, plugins, apps, hooks and web search off.
The model hears every window separately, so `speakers.ts` sends it up to ten
seconds of each voice already heard, taken from that person's longest turns
without overlap. A resumed job rebuilds those samples from the source. Segments
carry the person's name when the recording makes it clear, otherwise
`Speaker 1`, `Speaker 2` and so on, which the window shows in the interface
language. A transcript that stops well before its window ends is requested once
more, then its last segment is marked `needsReview`. Reaching the plan's usage
limit pauses the job, and **Resume** continues it.

Each revision has a directory under `Transcripts/`. `results.jsonl` is the
synced checkpoint ledger. It stores sample mappings and text for completed
windows. `transcript.json` and `transcript.md` are rebuilt from the committed
prefix. Resume uses the same revision if its source, decoder, engine and
settings fingerprints match and it is unfinished. A rerun creates another
revision. Text-only engines use source-window bounds and use `und` when they
return no language and none was selected. Local results use `und` under the
same condition. Transcript clients can derive direction from the segment
language and use the text to resolve unknown or mixed-language segments.

## Words

Global Words live in server settings. Project Words live in
`Transcripts/words.json`, and recording Words live in the recording directory.
A narrower scope wins when normalized term and language match. Dictation
reads the global and registered project vocabulary through `voice.readWords`
on the draft's environment. It passes at most 16 ranked suggestions to
recognizers that accept them, and applies explicit spelling variants
separately to the transcript. Correction uses the ranked vocabulary as context.

### Released-client transition

The legacy dictionary remains an additive compatibility view for older
clients. New terms and aliases fold into Words. The legacy protocol sends
whole snapshots without a base revision or an explicit deletion, so an
omission only removes the entry from that compatibility view. Use the Words
editor for authoritative edits, deletions, and language-specific entries.
Project writes are buffered in
server settings until the Words file can record the imported snapshot and
the number of applied writes together.

The client moves its legacy dictionary into a read-only archive after the
first confirmed server receipt. It keeps the batch and an acknowledgment per
environment so later connections can import it.
`MINIMUM_SUPPORTED_WORDS_CLIENT_VERSION` stays unset during the transition.
Set it to the enforced client version only after desktop and mobile use
Words, the old/new protocol matrix passes, and archives have reached all
intended environments. Until then, keep the legacy read, write, and audio
adapters, the project write history and receipts, and the client archive.

## Local worker arbitration

The environment speech service leases its ASR worker to recording jobs for
one recognition window at a time. Queued local dictation runs before the next
window. When the current window blocks dictation for two seconds, the service
retires the worker and repeats the unfinished window after dictation. The
abandoned attempt never reaches the checkpoint ledger. The Silero scoring
session keeps its state across ASR windows. Model and Silero transfers are
shared by artifact, and canceling one waiter preserves a transfer with other
waiters.

The HTTP route accepts ad-hoc project folders from sessions holding all three
required grants. Register or resolve project IDs before enabling this action
for project-scoped clients.

## Dictation batch RPC

Send `voice.dictate` a base64 24 kHz mono PCM16 WAV from the Scient recorder
with up to 180 seconds of audio. Pass `selection` as one of these shapes.

| `kind`    | Required field                                              |
| --------- | ----------------------------------------------------------- |
| `local`   | `modelId` from the installed speech catalog                 |
| `cloud`   | `engineId` for an account-bound cloud speech configuration  |
| `chatgpt` | `instanceId` for an enabled provider with ChatGPT dictation |

The optional `language` applies to the selected engine. A local model must
support the requested language. Local and account-bound cloud selections
receive audio resampled once to 16 kHz. ChatGPT receives the original WAV.
The RPC returns `{ text }` for the existing draft delivery and correction
flow. ChatGPT uses the selected instance’s sign-in. An account-bound cloud
engine requires upload consent for its current destination, which the server
checks again before each request. The agent upload setting governs agent-started
jobs.

While the local RPC is pending, poll `voice.dictationWait`. Its `waiting`
flag becomes true only when a dictation request has queued for two seconds.
Both RPCs require the environment orchestration operate scope.

## Agent access

The Scient transcription tools use the calling thread's verified project.
Start accepts a project-relative or absolute audio path that resolves inside
that project and uses catalog IDs for local models. File inputs must be
standalone media. Optional ranges use source seconds. Transcript timestamps
retain the source audio's time origin. Start and status can wait up to 30
seconds. A wait ending leaves the job running. The engine inventory reports
cloud configuration and ChatGPT connection and sign-in separately. A sign-in
probe that cannot finish returns an unknown sign-in state. Use the optional
language filter and details flag for model metadata.

The server setting **Agents may send audio to cloud engines**
(`transcription.agentsMayUseCloudEngines`) defaults to on. This applies to
agent-started ChatGPT and other cloud recognition jobs, including resumes.
Local defaults choose an installed Whisper model, with installed ivrit.ai
turbo preferred for Hebrew. Select Cohere Arabic or Parakeet explicitly to
use those alternatives.

After persisting a completed, failed, or canceled agent job, the server queues
a background notification in its originating thread. The message is kept with
the thread across client reconnects. A stable command ID deduplicates notices
for the same revision, thread, and outcome. A wait may return the result before
the queued notice is delivered. A process restart interrupts active jobs and
leaves them available for resume by revision ID.

## Accounts and dictation

The Accounts-backed speech adapter resolves the API-key account on the
server for its configured provider origin. Engine configuration stores the
account ID. Job provenance identifies the provider and account display name.

When dictation adopts speech bindings, resolve the bound account inside the
server speech service. Continue accepting existing mobile cloud-voice settings
and use the legacy settings credential when no account binding is configured.

`POST /api/transcription/engines` requires settings write and provider management.
Send `{ "action": "list" }` to list configurations. Add takes `provider`,
`model`, `accountId`, and `maxAudioBytes`. For `compatible`, include
`baseUrl` through the API prefix, such as `https://api.openai.com/v1`.
Update takes the same fields and the engine `id`. Remove and test take only the
action and ID. Test sends one second of silent audio and returns a status.

Create an Accounts API-key record with `details.speechOnly: true`, bearer
authentication, the provider origin in `sites`, and the token saved in Scient.
The speech-only designation is set at creation. Loopback HTTP endpoints use an
exact origin including the port. The agent-facing Accounts tools omit these
records, and connector and agent secret resolvers reject them.

For a cloud job, send `engine: "cloud"`, `cloudEngineId`, the configured
`model`, and the usual job fields. The provider-specific engine names also
accept a binding to that provider. The WAV planner applies the configured byte
limit and the duration limit of the selected rule.

## Correction and vocabulary

Pass `mode` (`off`, `quick`, or `thorough`) to `start`, or submit
`correct` with a completed revision `id` to create a child revision. The
server uses Quick by default when the text-generation selection refers to
a configured generator or enabled provider. `notes` supplies optional
context. Text generation uses the selected provider and the existing
text-generation routing policy. Each revision records that selection and
the correction prompt version.

Quick requests edits for flagged, low-confidence, and glossary-mismatch
segments. Thorough also checks variants observed elsewhere in the recording,
sends bounded context, and can corroborate proposals with a second recognition
pass. A proposed edit must preserve IDs, timing, digit runs, negation, token
order and script to auto-apply. Sentence marks can only be added at the end of
a segment when the following segment signals a new sentence. Names and notation flagged by the model, and
edits outside the automatic rules, go to review. The transcript keeps raw text
and an audit of applied edits and their reasons. Status and provenance report
why correction was skipped when a model is unavailable or there are no targets.

Correction requests an object with segment proposals and suggestions through the
configured generator. Codex uses its output schema, OpenAI-compatible APIs use
JSON Schema, and Anthropic APIs use tool input. A failed or rejected response
gets one repair attempt, with plain JSON as the fallback for custom model APIs.
The preflight includes that attempt. Transcript provenance records rejection
codes by window and attempt.

Use `review-accept` or `review-reject` with the completed revision `id` and
zero-based `item` index from its review items. Each decision creates a child
revision on top of the latest completed revision for that recording. Acceptance
updates the segment and retires competing proposals for that span. Rejection
records the decision and retains the segment text.

Use `correction-estimate` with a completed revision `id`, or an absolute
recording `source` and optional `language`, plus the intended correction
options. For an existing revision the preview counts segments and targets.
For a fresh recording it budgets calls and tokens from its measured duration.
The configured text-generation interface exposes no tokenizer. The preview
estimates one token per four characters for general text, two for Hebrew and
Arabic, and one for Han and Japanese kana. Fresh recordings use a duration-based
projection. Pricing uses configured usage rates when known.
Thorough requires the returned `estimateId` on `start` and `correct`.
The job records the estimate it uses.

For Thorough re-listen, pass `relisten` with a stronger installed local
`model`, `audioSeconds`, and `wallSeconds`. The correction pass runs within
its estimated call budget and limits local re-listen by both audio and wall
time. Local re-listen has zero provider charge. The estimate covers correction
and re-listen.

The words commands use `level` (`global`, `project`, or `recording`).
Recording operations also take a revision `id`. `words-list` returns the
scope's entries. `words-add` and `words-remove` take a `word`, identified
by term and language. A word may include a preferred spelling, variants,
and a note. Use `suggestions-list` with a completed revision `id`, then
`words-accept` with the selected `word` and its `suggestionRevision` ID.

Global words use server settings. Project words live beside the transcripts.
Recording words live with the first revision and follow its lineage. Each job
snapshots a ranked vocabulary. Compatible native engines, OpenAI, and xAI
receive a subset as recognition hints. Recording notes also supply context to
prompt-capable native engines. Native prompts use a 96-token budget
with the model tokenizer and a UTF-8 byte budget when it is unavailable. A
split retry drops hints. `recognitionHints` in the transcript
indicates that the recognizer received terms.
Before starting a cloud job, call the engine API with
`{ "action": "set-upload-consent", "id": "...", "allowed": true }`.
Consent persists until revoked or the engine is updated. Provenance records the
approved endpoint origin and that upload consent was present. Agent starts also
require the server setting `transcription.agentsMayUseCloudEngines` (default
on), labelled **Agents may send audio to cloud engines**.

Speech keys are released only to an exact origin. Plain HTTP is available for
literal loopback addresses `127.0.0.1` and `[::1]`. Any local process that takes
the configured port can receive the clear-text bearer key. Use a dedicated
local credential for a loopback endpoint.

Accounts activity records each attempted upload's provider, speech account and
job ID. Connection tests appear as `connection-test`. The recognizer retries
confirmed connection failures before upload, honors bounded `Retry-After`
values, and retries server errors at most once. A 429 without a retry time the
server can honor pauses the job. Success bodies are limited to 1 MiB per window.

### Subtitle sources

The jobs endpoint accepts `discover-subtitles` for a media path. It lists text and
unsupported embedded subtitle streams and neighboring subtitle files. Embedded
stream selections use the absolute FFmpeg stream index. File selections use an
absolute path and can specify `language`, `zoom-vtt` or `teams-docx` when needed.
Discovery looks for `ffprobe` beside an absolute FFmpeg path (configured or
Scient's own), then on the server's PATH. Detection of captions inside
video streams depends on FFprobe reporting their presence.

Start a local job with `subtitleMode: "assess-subtitles"` and a `subtitles` selection to
receive an assessment directly without creating a revision. Agreement uses
sampled local ASR as a reference. Language matching can fall back to text
inference when the model or track supplies no language.
The current thresholds are heuristic. A separate `use-subtitles` request starts a cancellable job that publishes
an aligned transcript with speaker attribution where available and records the
timing correction under `transcript.json`’s `subtitles` key, without opening an ASR engine. A start job with `subtitleMode: "both"` uses
aligned subtitle words as vocabulary hints with OpenAI, xAI, or a local model that supports vocabulary or prompts.
Subtitle-assisted requests start fresh revisions.

### Saved speech keys

The server resolves an Accounts key for speech using the exact destination origin, bearer authentication and a Scient-sealed value. General API keys, Custom models keys with compatible authentication, and speech-only keys can be used within their configured project scope. A scoped key requires a known project, including at the upload boundary. Agent-read controls govern access to the credential itself. Agent-started audio uploads also require the transcription cloud-upload setting and the engine's consent.

Engine setup requests for Add, Update, and Test accept the intended `projectId`. The server checks the key against that project and sends a specific error if it falls outside the key's scope. The project selection is used for the setup check. Job start and upload still check the running job's project.
