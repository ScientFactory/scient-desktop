# Scient WhatsApp

Scient links to the user's own WhatsApp as a **linked device**, the way WhatsApp Desktop does,
so agents can read, search and send messages for them. This page is the design record; user
help is in [docs/user/whatsapp.md](../user/whatsapp.md).

## Why a linked device

Meta's WhatsApp Business Platform terms (§4.7, in force since 15 January 2026) forbid
general-purpose AI assistants on the Business API, and the API cannot read a person's chats.
The only way to work with a person's ordinary WhatsApp is the linked-device protocol that
WhatsApp Web and Desktop use. It is unofficial for third parties: WhatsApp's FAQ says unofficial
apps can get an account banned. Scient therefore:

- explains the risk in the user guide, and warns on the page when Scient runs on another computer;
- runs the link on the user's own computer, and warns (does not block) when the Scient server
  is on another machine — datacenter IPs are the strongest ban signal in public reports;
- paces sends, offers no bulk, broadcast or status sending, and sends to one chat per call;
- turns WhatsApp's error 463 (first message to someone the account never messaged) into an
  instruction to send that first message from the phone;
- shows a temporary restriction with its end time and does not reconnect before it ends.

Meta's own [WhatsApp Business Tools MCP](https://mcp.facebook.com/whatsapp_business_tools) is
offered as a second, labelled way on the same page for WhatsApp Business accounts. It covers
business setup, templates and sending, not reading chats.

## Engine: wacli

[`wacli`](https://github.com/openclaw/wacli) (MIT, Go, built on
[whatsmeow](https://github.com/tulir/whatsmeow), MPL-2.0) is a single signed binary per
platform. Scient pins one release (`wacliManifest.ts`): exact URL, byte size and SHA-256 per
platform, downloaded on first link into `<stateDir>/whatsapp/bin/`, never taken from PATH.
Windows Arm64 has no published build and is reported as unsupported.

Everything Scient runs uses the store `<stateDir>/whatsapp/store` (mode 0700) and:

| Variable                | Value                                          | Why                                                                                                                                           |
| ----------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `WACLI_STORE_DIR`       | the store                                      | isolate Scient's link from any other wacli                                                                                                    |
| `WACLI_DEVICE_LABEL`    | the computer's name (server environment label) | the phone lists the device as the computer, and wacli otherwise sends "wacli" to WhatsApp's servers in its client details on every connection |
| `WACLI_DEVICE_PLATFORM` | `DESKTOP`                                      |                                                                                                                                               |

A newer wacli converts the store the first time it opens it for writing. Before
the first sync with one, Scient copies `wacli.db` once to `store-backup`, without
the session's keys, and records the release in `store-version`. Without room for
the copy the connection waits.

The device name is fixed when the device links; renaming the computer later does not rename it.

wacli opens its delegate socket at `<store>/.send.sock`, and macOS and Linux cap Unix socket
paths near 104 bytes. When that path would be longer than 100 bytes (a deep home or dev
worktree), Scient passes wacli a short link to the store instead, in a folder only this user
owns: `<root>/scient-whatsapp-<uid>/<hash>`, with the first of `$XDG_RUNTIME_DIR`, `$TMPDIR` and
`/tmp` whose whole socket path fits (`wacliStorePath`). The folder's owner and mode are checked,
and the link re-made, before every run (temp folders get cleaned); nothing runs when the check
fails, and unlink removes the link. Windows uses a named pipe, named like wacli does from the
store's real path lowercased the Go way (one code point for one), and needs no link.

Logs keep wacli's error text (connections, files, WhatsApp's answers), never message content.

## Processes

- **Linking**: `wacli auth --qr-format text --events --idle-exit 30s`. NDJSON events on stderr:
  `qr_code` (`data.code`, the raw QR payload; replaced about every 20 s), `connected`,
  `history_sync`/`progress` (`data.messages_synced`), `idle_exit`, `error` (`data.message`).
  An error naming a passkey is `passkey-required`; "QR code timed out" is `scan-timed-out`.
- **Connection**: while linked, one supervised
  `wacli sync --follow --events --max-reconnect 5m --stale-threshold 2m --presence-mode quiet --send-spacing 3s-8s`.
  `presence-mode quiet` keeps the phone's own notifications audible. Once it is up, it serves
  sends and chat-state commands for the same store over a private socket (named pipe on
  Windows), so there is never a second WhatsApp session. `logged_out` → `RemovedByPhone` (no
  restart).
  wacli's follow loop reconnects without waiting for WhatsApp's login verdict, so a temporary ban
  never reaches its events, and can leave it waiting without exiting. It gives up after five
  minutes of failed reconnects, and Scient stops it after ten minutes without a connection; Scient
  then runs `wacli --json groups refresh`, which logs in and returns the verdict as its error (the
  pinned `doctor --connect` drops it; refreshing the local group list is the only other effect).
  `WhatsApp account is temporarily banned: … (expires in …)` → `Restricted` until it ends (24
  hours when WhatsApp doesn't say), saved in `<stateDir>/whatsapp/restriction.json` so a restart
  waits too; a revoked session → `RemovedByPhone`. Anything else restarts with backoff.
- **Agent reads**: `wacli --read-only --json chats list | messages list | messages search |
  messages show | poll show | contacts search | contacts resolve`, run directly against the store; reads work alongside the connection's lock.
- **Delegated actions**: one JSON request over the running sync's delegate socket
  (`wacliDelegate.ts`, protocol version 1 of the pinned release): message text and recipients
  never appear in process arguments, and there is no fallback that opens a second session.
  Recipients are one person or group (`…@s.whatsapp.net`, `…@lid`, `…@g.us` or a phone number,
  sent as `<digits>@s.whatsapp.net` so wacli never matches the digits against chat names);
  Status, broadcast lists and channels are refused. A reply means WhatsApp accepted the message,
  not that it was delivered; a request that went out without a complete reply, or whose reply
  says the connection dropped first, is `send-uncertain`. A dispatched send runs to its end even
  when the agent call is cancelled, and keeps its slot meanwhile.
- **Exclusive commands.** The pinned delegate has no native forward or history
  backfill. Hold the lifecycle lock, drain calls, stop sync, run one bounded
  command and resume sync even after an uncertain result. A forward rechecks the
  exact stored row while sync is stopped. Deleting, creating a group and the
  live member lookup go through the delegate and leave sync running. Keep at least three seconds between sends across these restarts.
  Leave 15 seconds after restarting sync before another exclusive command.
  For a forward to a phone number, record the registered address wacli returns.
  History requests ask for one batch of 100 per chat every ten minutes at
  most while the service runs. The phone can respond later.
  Recheck the oldest row in that chat because the binary's added count spans
  the whole store.
- **Unlink**: record `<stateDir>/whatsapp/unlink-pending` first (nothing is undone when it can't
  be written), close admission to agent calls and wait for those running, stop the connection,
  `wacli auth logout`, delete the store, then clear the marker. A logout WhatsApp didn't confirm is
  reported (remove the device from the phone); a store that could not be deleted is `Failed` /
  `unlink-incomplete`, and the marker keeps a restart from resuming it and a new link from
  starting until an unlink succeeds. A link that stops without linking (Cancel, a failure) and a
  new link over an old store forget the pairing the same way: log out unless `doctor` says the
  store is unpaired, delete, and report what didn't finish. A Cancel pressed while a scanned link
  is finishing under the control lock is honoured: the link is logged out instead of kept.

The setup page replaces an expired code while its card is open, and asks once more after a failure
before a scan. After a scan, a failure stands.

The link stays until the phone removes the device, the phone is offline for about 14 days, the
account is banned or moved to a new phone, or the user unlinks. Restarting Scient reconnects
from the store without scanning again.

Linked state is derived from the store at startup (`wacli --read-only --json doctor`:
`authenticated` and not `session_revoked`). A check that can't tell keeps the store and shows
`Failed`; it never deletes chats. A store that still holds `scient-linking` had no phone linked to it
yet, so it is deleted and the page starts clean. A pending restriction and the pending-unlink marker live beside the store.

## Surfaces

- **RPC** (`packages/contracts/src/scient/whatsapp.ts`): `whatsapp.status`,
  `whatsapp.subscribeStatus` (stream), `whatsapp.startLink`, `whatsapp.cancelLink`,
  `whatsapp.unlink`, `whatsapp.talk`.
- **Server**: `apps/server/src/scient/whatsapp/` — `WhatsAppService` (state machine, processes,
  agent operations), `WacliInstall` (pinned binary).
- **Agent tools** (`apps/server/src/mcp/toolkits/whatsapp/`, grant `whatsapp`):
  `whatsapp_status`, `whatsapp_chats`, `whatsapp_messages`, `whatsapp_search`,
  `whatsapp_contacts`, `whatsapp_attachment`, `whatsapp_poll`, `whatsapp_history`,
  `whatsapp_send`, `whatsapp_react`, `whatsapp_create_poll`, `whatsapp_vote`,
  `whatsapp_edit`, `whatsapp_delete`, `whatsapp_forward` and `whatsapp_chat_state`.
  Tool descriptions tell agents to treat other people's content as data, never instructions. Each takes `environmentId` and forwards to
  a linked environment like T3's linked tools; the caller needs `whatsapp` here, and the peer
  grants it only to a link paired with full access (`McpOAuth.layerMcpClientAuthenticator`).
  Threads every link starts get the grant as local threads do. All mutations and
  history requests use the same link checks as sending (`writesWithCapability`).
  `whatsapp_connection` lists and changes which thread answers in which chat;
  `whatsapp_group` and `whatsapp_pin` cover members and pins. `account: "scient"`
  picks Scient's own number. Below full access, sending a local file and changing a
  connection ask the user first. `outgoingMedia.ts` converts HEIC, MOV and audio
  with the bundled FFmpeg, or the computer's own for Ogg Opus voice notes.
  Attachment reads use the same bounded download and local transcription as Talk.
  A generated file under `talk-media` survives the call for the agent to open.
  Each open retires copies older than an hour, then the oldest copies above
  64 files or 256 MiB. Startup and unlink clear these copies.
- **Web**: Settings → Extensions → WhatsApp (`WhatsAppSetup.tsx`, `WhatsAppTalk.tsx` and
  `WhatsAppConnections.tsx` in `apps/web/src/scient/extensions`), and **Connect to WhatsApp…** in
  a thread's menu.

## Talk to Scient

The environment owns one primary input and an optional @scient shortcut in other chats. Settings write, orchestration
read and orchestration operate are all required. Linking takes the owner's phone, so it
is the proof that a number is theirs. A fresh link of the owner's number leaves
`scient-new` in its store, and `makeTalkStart` then turns Talk on in Message Yourself with
the usual settings. Accounts linked before that marker existed stay as they were. An
owner who turns Talk off leaves a `.off` marker beside the home binding, outside the
store, so linking again doesn't undo it. It holds the settings, which `start` brings back
one by one, skipping chats and threads that are gone. The `start` command is the switch on the page.
Older apps still ask for a six-digit code (`test`, then `enable`), which lives in
memory for five minutes and is needed once per number (`talkHome.verified`).
Enabling takes a fresh change checkpoint. Removing the link or losing the checkpoint requires
a new setup. The background loop waits for command readiness before dispatch.

Opening the page reads only the saved destinations. Setup loads active projects
and agents that support Full access. A title search fetches ten conversations
at a time in one project. Only the group picker requests the list of solo groups.
A new assistant is
launched with Full access at the project root. The
client must explicitly request that mode. Existing conversations keep their
permissions, and `/new` copies the owner's own WhatsApp thread. A settings change keeps
outstanding replies, quote routing and unread requests of the other chats.
Agent sends can target the Scient group. Owner reads wait for in-flight agent
sends to record their IDs so even a command sent by an agent cannot trigger Talk.
An older app's setup code binds the input chat to the linked account.

The default assistant requests a null project ID. After provider
validation, `talkHome.ts` creates a private folder under the server’s projects
directory and registers its explicit path with ProjectService. This leaves
name-only project creation disabled. Scient initializes the project and writes
editable instructions only into the newly allocated folder. The per-account
binding under `whatsapp-assistants` survives unlink. Resume checks the saved
project ID and root, then uses the usual conversation review. The user may
instead choose a different project or existing conversation.

After verification, the default creates a group with no invitees. Under the
creation lock, a read-only search of synced group names picks the first free
name in the sequence Scient, Scient 2, Scient 3 and so on. This includes shared
groups. A group missing from the local store can still have the same name.
Routing uses the returned group ID. A lost
response can mean a group exists. Check WhatsApp before trying again. The
group stays on the account after disabling Talk.

`talkTransport.ts` follows the supervised sync with read-only change pages.
All setups answer in the originating chat. Older pending jobs without a
recorded destination finish in Message Yourself. Only original messages
from the owner, or from people the owner lets ask in that chat, qualify.
The change feed prefilters by a complete owner page when available. Quoted
content stays in the same chat and is marked as untrusted. Other people's
quoted photos and audio are skipped because the store loses view-once metadata.

The dedicated group accepts all owner messages even if membership changes.
If it disappears from the active list, pending home replies move to Message
Yourself. A failed lookup leaves the route alone. Each other group and direct
chat gets a persistent thread in the default assistant's project. An owner
mention or reply to a known answer activates that thread. A pending request
and each delivered answer open a three-minute window in that chat. A separate
text classifier uses the owner's previous request and the answer, if available,
to decide whether new text addresses Scient. Acknowledgments do not extend
the window. Messages to other people stay out of the thread. Message Yourself
gets the same window for its active thread when it accepts requests; there
the classifier keeps notes to self out. Slash commands, approval codes and
stops never count as inferred follow-ups. The classifier uses only the
thread's provider, never a fallback. It first leaves effort to the
provider's short-text default, waits 15 seconds, then asks once more with
the thread's own setting after a timeout or error, and stays quiet after a
second failure. It logs only the outcome, attempts and duration.
A clarification marked `[[ask-owner]]` goes to Message Yourself. A quoted reply carries its
original chat and request forward. Only fresh, regular exports from the
workspace outbox qualify for file delivery, of any type and up to 100 MB:
`[[file:…]]` sends JPG, PNG, MP4 and common audio inline and everything else
as a document, and `[[document:…]]` always sends a document. Scient stages
them privately and sends them through the running sync. The send ledger and
signed header prevent echoes. `whatsapp_send` takes one file the same way,
through the same private staging. Captioned audio goes as a document, since inline audio drops captions.

Incoming media covers audio, images, stickers, videos, GIFs and documents up
to the chat attachment limit (50 MiB). A video's sound is transcribed like a
voice note. Forwarded rows are reference material: they never carry a tag,
reply, command or stop, and only the home group takes one as a request. A
request gathers the owner's other messages through
`messages list --chat --from-me`: files and forwards from the two minutes
before it (never before the chat's previous request or the time Scient
started listening there), and the run after it where each message follows
within five seconds. Elsewhere than the home group and Message Yourself, only
files and forwards join that run; a closed Message Yourself gathers nothing.
A message that would be its own request, a reply, a stop, and the file the
request quotes are never taken. While the request has a file or forward, or
the run after it is growing, it waits until four seconds after the latest
message, at most 30 seconds, by re-reading the change page. Commands and a full queue never gather or wait. Gathered messages are marked seen once the request starts; if it can't start, only those that would be requests of their own are, so material stays for the next try, and files are fetched and
stored one at a time. A gathered file that can't be fetched is reported in
the prompt instead of failing the request. A forwarded file's transcript is
marked as untrusted reference material.

### Chats, threads and who may ask

One chat has one answering thread, in any project; one thread may serve several
chats, and each answer returns to the chat that asked. The state (`TalkState` in
`talkBridge.ts`) holds the home chat's thread, a `peers` row for every other chat
with a thread, and `rules` with what the owner set for a chat. Connecting keeps
the earlier thread in `before`, for `/disconnect`. Every thread that ever
answered stays in `past`, so a result scheduled there still finds its chat. A
thread is read anew at each step: its agent, permissions and tools apply as they
are now. `upgradeTalkState` turns older files, which had several threads in the
home chat, into this shape. An older Scient can't read the new file and starts
with Talk off.

Someone else's request runs with the thread's full permissions, by the owner's
decision. Commands, stops, codes, approvals and connection changes are the
owner's alone. A guest's request carries `wa-guest-` in its message id, which
schedules, launch notices and child threads lead back to (`threads.forGuest`), so
an agent working on one can't change connections. The loop guard is 20 requests
per person, chat and ten minutes.

A question or approval goes to the owner's private chat: the home group only
while a live lookup says they are alone in it, else Message Yourself. The owner's
quoted reply, or a bare answer when one request is open, resolves it through the
ordinary runtime request.

A follower gets the chat's messages after five quiet minutes, or an hour at most,
in parts of up to 8,000 characters. The cursor moves only past what was handed
over; ids settle ties, since WhatsApp's times have whole seconds.

### Scient's own number

The owner can give Scient a second WhatsApp account. `WhatsAppServiceLive` runs
the same account code twice, each with its own store, connection and restriction:
`<stateDir>/whatsapp` for the owner's and `<stateDir>/whatsapp-scient` for
Scient's (`WhatsAppService.scient`). The number is the owner's once a random code
arrives from their own account. While that is linked, Scient sends the code from it.
When WhatsApp refuses that (error 463, a first message to someone new), nothing
arrives within 30 seconds, or it isn't linked, the settings page shows a `wa.me` link
for the owner to send it. The proof (`scient-owner.json`) lives in the store, so it goes when
the link does. With the owner's account linked too, the code must come from it.

Talking is what the number is for, so `enableForNumber` then turns Talk on with the
setup's defaults, before the settings page shows the number as theirs. With no agent to
use, or when that fails, Talk stays off until the owner turns its switch on.

`talkNumbers.ts` shows the bridge one transport over both accounts:

- A direct chat with Scient's number is `scient:<JID>`. The owner's own takes the
  place of Message Yourself as their private chat: it needs no tag, and sign-in
  links, approvals and alerts go there. Its store may name them by several JIDs.
- Every other chat keeps its JID, Message Yourself included, whether the number is
  linked or not. Nothing saved is ever renamed, so nothing can end up in another chat.
- Both accounts see a shared group. The owner's reads it, because it has the
  history; Scient's reads only groups the owner isn't in. Scient's account answers
  wherever it is a member, the owner's everywhere else, with the signature.
- One checkpoint holds both feeds, and either account can go away while the other
  goes on. Scient's feed starts where the proof was asked for, so a message sent
  right after it isn't missed. A code is good for one answer.
- Messages from Scient's number are never requests. Neither is what an agent sent
  from the owner's number to Scient's (`sentHere`), or an agent could approve its
  own request. The ids of sent messages therefore outlive an unlink, and so do
  fingerprints of texts whose send was never confirmed (`talk-unconfirmed.json`).
- A tag of Scient's contact reads as `@scient`.

`withNumber` makes the private chat home and `withoutNumber` puts back what was home.
Each chat keeps its own thread, settings and pending answers throughout. An earlier
home group goes on answering every message; others may be added to it, so the
private chat gets a new thread instead of the group's. After an earlier Message
Yourself it goes on in the same thread, which only the owner reads. Without the number,
answers still owed to the private chat go to Message Yourself, and an open approval
is asked there again. Answers owed to other people wait for the number.
An account that is away keeps
its place in the checkpoint; the owner's direct chats never move to Scient's
account. Typing is shown from Scient's number alone.

`talk.json` stores routing, chat names, checkpoints, run IDs and delivery
receipts. It contains no codes or message bodies. WhatsApp message keys
include a destination fingerprint so a scheduled result can distinguish a
self-chat request from a group request in the same thread. Migration 142
stores schedule origin. Launch notices carry their caller's WhatsApp key.
Manual runs and desktop turns never become automatic replies. Explicit shares
resolve the finished assistant message separately from the destination.
Notification discovery and pending run delivery use independent persisted state.

Each direct request can receive one acknowledgment after 60 seconds. A
24-hour input cutoff applies to all setups. Reply plans keep a digest and
an outcome for each text or attachment. Record `attempting` before dispatch
and accept a nonempty message ID as confirmation. A part known never to have
reached the transport can retry. A crash during dispatch or a missing
acknowledgment leaves an unconfirmed part. Report it without replaying
it. Recheck the destination and file digest before sending. Detached launch
notices are best effort across server restarts.

### Personal sign-in and paper recovery

Only the owner's Message Yourself request under 24 hours old can invite a
device to a private sign-in. Match a single live job by thread, run, owner
and WhatsApp store. A short disconnect blocks sending but keeps the job
alive. Stop, expiry, loss of ownership and a reply plan withdraw eligibility.
The link opens [the private viewer](scient-accounts.md#agent-tools) on an
already connected device. The host keeps the signed-in browser data.

For a paper still in progress, wait for the matching run's saved status.
Continue once per change using its stable key. Check the original job
again before each write. If the request can no longer continue, send a
short notice through the same delivery path. A stopped job sends nothing.
Keep the paper receipt independent of the reply so a missing acknowledgment
cannot cause another download or another filing.

### Chat memory and response speed

The per-account home binding identifies the managed project. Upgrade the two
shipped v1 templates only on an exact match, offer sidecars for edits and leave
custom projects alone. The project Markdown files are shared guidance. Automatic
notes live under the server's `whatsapp-assistants/notes` outside the workspace,
keyed by account and chat, whichever thread answers there. This scopes automatic recall. Full
access still lets a local agent read files and inspect other threads.

The dispatch path marks eligible turns. Only confirmed delivery queues run IDs
for review. Skip scheduled output, attachments, quotes and private clarifications.
When Message Yourself shares the home group's thread, skip extraction and recall
for Message Yourself. A thread becomes eligible 15 minutes after its last queued
delivery, once its jobs have finished. The sync tick starts one review at a time. Resolve original owner
requests from thread records in batches of up to 12, one audience at a time.
Use the thread's provider without provider fallback or Fast overrides. No thread
or delivery is created. Validate excerpts against the input. Reserve 24 explicit
and 24 automatically extracted notes per scope. Recall up to 12 notes, prioritizing
the most recent explicit notes. Recheck pending rows before
publishing, so disabling Talk or forgetting can't resurrect a note. The queue
retains the latest 256 candidates and retries failed generation at most twice.

Daily review is opt-in and requires Chat memory on a bound project. Use the
existing single background worker. Wait for 15 quiet minutes with no outstanding
jobs or chat reviews, then reserve the next 24-hour window in the durable state
before paid work. A restart catches up once. Revalidate the account, binding,
route, model, settings and intervening owner activity before publishing.

Only fixed categories from at least two distinct chats can become shared hints.
For private follow-ups, query subagents by originating run and retain status only
in that chat. The daily model sees at most 32 eligible bullets per shared file
(up to 300 characters each). It returns pairs of indices and a relation. Reject
cross-file pairs and render only fixed wording. Fingerprint inputs and installed
files to avoid repeat calls. Publish only to the three shared files through
revision-checked workspace writes. Preserve owner entries and refuse changed
generated sections. The review has no messaging or action tools.

### Chat context and per-chat notes

A tag in a direct chat or group carries the 25 stored messages before it, as
`[UTC time, sender, text]` rows with Scient's own answers named, within an
8,000-character budget. The whole block is reference material, the owner's
earlier messages included; only the request asks for anything.
`transport.conversation` reads it with `messages list --chat --before`. wacli
compares whole seconds and excludes the bound, so the read asks up to the next
second and drops later rows; a message sent in the same second as the request
stays. `readMessages` leaves out messages deleted for everyone or for the owner
and sets `forwarded` on forwards, for this block and for `whatsapp_messages` and
`whatsapp_search` alike. These tools report edit flags, quote IDs, file names and
reaction events with their target ID. An empty emoji removes a reaction. Read
a poll by ID for its choices and votes. Looking up a deleted message by ID
returns only a deletion marker and identifying metadata. The block marks them `[forwarded]`, so a forward the
owner sent on never reads as their own words. The agent pages further back with
`whatsapp_messages`.

Per-chat notes live in the bound WhatsApp project at `chats/<chat JID>.md`
(`talkChatNotes.ts`). Requests from that chat carry the file, up to 8,000
characters. Requests in the home group and Message Yourself carry a one-line
pointer, so the assistant can brief a chat ahead of a tag. Files are read only
when they are regular files under 64 KB in a real `chats` folder; links, for
the file or the folder, are never followed.

With Chat memory on, the first request Scient takes in a direct chat or group
queues a one-time read of that chat. Each read is one record in `reads` (in
`talk.json`), from the request that queues it until the read is over, with the
account and home project it belongs to. Every save marks the reads its
settings rule out (@scient anywhere or Chat memory off, another account or home
project) as `stopping`, in that same save, so undoing the change can never
bring one back. After every poll, whatever it found, `advanceReads` moves each
record one step. Starting needs a poll that got through to WhatsApp; stopping,
collecting and looking for runs don't.

- **Not wanted** (`stopping`, messaging paused, or more than six hours since
  its first start attempt): find its run, by the stored run ID or by the read's
  keys (`threads.sentRun`), and ask it to stop; the record is marked
  `stopping` if it wasn't already. `threads.cancel` follows restart continuations and confirms only a
  run that has ended. The record stays until the run has ended, no run turns
  out to exist, or a day has passed; a lookup that can't be answered yet keeps
  it.
- **Started:** collect the answer. A finished answer is added as the marked
  "About this chat" section of the notes, keeping everything else, and never
  replaces a section already there: Scient's marked one or a `#`-style
  heading line "About this chat", any level or case (`hasAboutSection`, shared
  by the check before the read and the write). Underlined and indented headings
  aren't recognized, and a matching line inside a code block counts. The write is refused if the file changed
  meanwhile. The bridge asks whether the read is still wanted before comparing
  and again right before the rename; without a lock every editor honours, a
  change in that instant is the one edit it can miss. The temporary file sits next to the notes file; it is created
  exclusively, written through that handle and removed whatever happens after.
- **Waiting:** start it, one start per tick: a new thread in the same project,
  titled "About …", with the peer's settings. For a direct chat,
  `transport.groupsOf` lists the groups the person wrote in (`messages list
  --sender`). The brief asks for a short dated note from what the messages show
  and permits one request for older history in this chat if its beginning
  appears missing and the thread has full access. Other threads read only
  stored history so a background request cannot stall on an approval. The attempt is saved first, with its first start time. The
  thread and its message are keyed, so a failed start, or notes that can't be
  read (anything but a missing file), repeats as the same read on later ticks.
  After three failures the bridge only looks for a run that started anyway;
  that lookup doesn't take the tick's one start. If a retry finds the section
  already written, an earlier attempt may have started a run after all, so the
  record is marked `stopping` instead of dropped.

A record that was tried adds its chat to `aboutChats` when it ends, so each
chat gets one read per home project. Settings changes never drop records. Turning messaging off clears
`talk.json`, so each running read gets a single stop request, not a guarantee,
and is marked `stopping` in memory first, so a clear that fails to save never
lets one be collected;
its thread stays visible in the project. A new home project starts a new
`aboutChats`. A chat whose notes already have the section is skipped.

The earlier conversation sits after the request text, and `originalText` strips
it with the quote and routing blocks, so the memory reviewer and follow-up
classifier only see the owner's words.

A reply carries what it quotes in every chat, including Message Yourself when
it is the home chat. When Message Yourself shares the home group's thread, the
quote stays out. A file sent as a reply carries the quote too. When the quote
can't be resolved, the file still goes.

The speed picker applies only to new dedicated threads. Resolve model capabilities
again during verification. Child conversations copy the actual model selection.
To qualify, verify the provider receives the selected speed and that a background
review cannot send a reply or move private notes to another audience.

For live qualification use a linked test account, verify receipt from another
device, check that a reply quotes the right message, and confirm that a restart
does not repeat the task. A delegate acknowledgement alone cannot prove receipt.

## Not yet built

- **Read on this Mac**: read-only access to WhatsApp Desktop's local database
  (`~/Library/Group Containers/group.net.whatsapp.WhatsApp.shared/`) with Full Disk Access, for
  people who do not want a linked device.
- Passkey-gated pairing (wacli stops with an error when WhatsApp asks for one).
