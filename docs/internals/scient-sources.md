# Scient Sources foundation

Status: implemented local-first foundation; user visual acceptance remains a
separate gate.

## Ownership and dependency shape

`packages/scient-sources` owns the source schema, normalization, metadata
diagnostics, duplicate assessment, operations, receipts, and project-local
store. It has no React, Electron, or T3 application dependency. Zotero and
direct PDF intake are adapters into that model; neither defines Scient's
scientific truth.

`packages/scient-citations` is a separate derived-output layer. It maps the
canonical Scient source record to CSL JSON and formats references with pinned
Citation.js/CSL dependencies. It does not import Zotero adapter data, mutate
source records, or persist rendered strings. The web surface lazy-loads the
processor only after source details are opened, keeping the normal app bundle
and Sources overview path free of the citation engine.

The server owns environment-scoped transport, local Zotero access, bounded PDF
metadata extraction, and identifier resolution. The web feature owns
presentation and orchestration. The inherited host is changed only at narrow
seams:

- additive typed environment HTTP endpoints;
- one Scient-owned right-panel surface registry for the library and its peer
  PDF tabs; the inherited store accepts validated descriptors without owning
  their subtype shapes, persistence normalization, labels, or icons;
- lazy Sources and source-PDF render branches; and
- one Sources entry in the existing right-panel menu.

The feature does not replace project registration, panel layout, environment
auth, asset signing, or the PDF reader. A Sources-owned authenticated endpoint
resolves an attachment ID through the project store and asks the existing asset
signer for an exact PDF URL. `SourcePdfPreview.tsx` translates that URL into the
existing `ScientPdfReader` contract. Preview authorization therefore does not
depend on a chat thread already having been persisted.

Every Library change the client sends (Sources, annotation writes and reference
check fixes) is a guarded HTTP command (`createEnvironmentHttpCommand` in
`packages/client-runtime/src/state/scientSourcesCommands.ts`), registered with
the scope its server route requires in `CLIENT_GUARDED_HTTP_SCOPES`. These tags
stay out of `CLIENT_GUARDED_RPC_SCOPES` because the server's RPC scope table
must list exactly its WebSocket methods. The command checks the destination's
grant when it runs, and the web's `useCanChangeLibrary` reads its
`permissionAtom`, so a connection that can only read sees the Library with its
change controls disabled; the server still authorizes each route.

The Sources library, source details, and metadata editor are local states within the
same Scient-owned panel. A source row opens details even when no attachment is
present; an explicit PDF action opens a peer source-PDF surface. This keeps
source identity and bibliographic information separate from document display
without adding another host navigation concept or environment endpoint.
`useScientSources` delegates the panel's transient import, overview, and Zotero
browsing state to one reducer. The durable server import operation remains the
only authority for import phase, per-item status, cancellation, retry, and
resumption. Synchronous request tokens are partitioned by workflow lane and are
reset to the exact same values in the hook and reducer when the selected project
changes. This lets routine overview refreshes and Zotero searches progress
without invalidating a running import, while late responses from an older
request or project are discarded.
Concrete material selection is centralized in
`@scientfactory/scient-sources/material-selection`: one eligible PDF may be
selected automatically, while several eligible PDFs require an explicit
stable attachment ID. The details surface presents that choice instead of
treating `attachments[0]` as architectural meaning. List and context-menu PDF
actions use the same contract: one eligible PDF opens directly, while several
PDFs route the researcher to the details choice. PDF-based metadata refresh
also refuses to choose among several materials implicitly; identifier-based
refresh may still proceed independently. The same provider-neutral contract
distinguishes absent, unsupported, missing, duplicate-ID, hash, and byte-length
states for adapters without silently selecting another material.
Normal local-PDF and Zotero intake use one user action after selection:
preflight runs as part of the import pipeline, new items are imported
immediately, and a single completed source opens in the existing details state.
The preflight surface is retained only for the weak possible-metadata-match
decision that cannot be made safely on the researcher's behalf. A local PDF
the preflight finds already here (same origin, identifier or PDF) goes into
the operation too: `importOrAttachScientSourceOperationItem` judges it and,
when it is certainly a work here that lacks this very file, attaches it in the
same store lock (staging checks the expected hash; a stale record there fails
the item and keeps its staged file for Try again), and the item is marked
`attachedPdf`. Every skipped item that is certainly a work here
records its `sourceId`. `describeImport` counts attached PDFs apart, and for a
PDF import names new sources with metadata diagnostics (**Check details**) and
those `scientSourcesMayBeVersions` pairs with another record.

Journal artwork is optional presentation, not source truth. Rows and card
headers show the publisher's website icon, decided in the client by
`publisherMarks.ts` with no network request: the DOI registrant prefix first,
then the publisher field, then the article's own host. A few journal families
with their own icon (The Lancet, Cell Press, Nature, Cochrane, WestJEM, the
preprint servers) are matched by title, but only when the DOI or publisher field
names their owner, so a same-named journal elsewhere keeps its publisher. Indexes
such as PubMed are never treated as the publisher. Without evidence the row keeps
its source-type icon. The icons ship in `apps/web/src/assets/publishers/`
(64 px PNGs from each publisher's own site; see `NOTICE` there).

Cards of journal articles and conference papers show the journal's current cover;
`journalCoverEligible` and the DOI and cover-evidence reading (`journalRecordDoi`,
`journalCoverDoiParts`) live in `@t3tools/shared/scientJournalIdentity`, so the
client's cache keys and the host's addresses come from the same reading. A
preprint card asks nothing. The host derives at most four
publisher addresses from the record (`journalCoverCandidates`): Springer Nature's
journal id in the DOI, Atypon journal codes by title (Science, PNAS, Health
Affairs, ACP, NEJM, AHA, RSNA), and Elsevier and Wiley covers by ISSN, including
an ISSN embedded in older DOIs. Downloads go only to those publisher hosts over
HTTPS, to public addresses, through at most three redirects that stay on them,
and are capped at 6 MB, three at a time. A short-lived child process decodes the image after its
declared dimensions are checked and writes a JPEG 240 px tall (at most 128 KB).
Covers are cached for 30 days under `scient/journal-covers/v1` and stay visible
offline and while a stale cover is refreshed. Failures back off exponentially
from one minute to a day. The old `journal-icons` cache is deleted in the
background. Signed cover URLs renew without removing a working image; client
successes are shared within an environment and project only for the same journal
identity, and cards sharing a success renew it with one request: the others wait
on it.

Discovery has a six-second network budget after registry-lane admission.
Public-address checks and DNS pinning apply to every request, including
redirects. Requests retain HTTPS, redirect and body limits. Image redirects
cannot change registrable domains, including private suffix boundaries. Raster
and embedded ICO payload headers have dimension bounds and must actually decode
before caching. SVGs reject active content, external/file references, entities
and excessive complexity, then rasterize into bounded PNG pixels; SVG documents
never reach the renderer. At most three native decode children run at once;
queued and active decoding obey discovery cancellation. Children have bounded
input/output and a kill deadline: malformed native decoder input cannot crash
the server. PNG output must be complete, and packaged workers flush it before
exiting. Cache metadata retains artwork URL and attribution and
is replaced atomically.
Icons never enter project records, block the list, or permit the renderer to
contact arbitrary publisher URLs. Discovery remains best-effort: a blocked or
unavailable website leaves the honest publisher/platform or source-type fallback.

## Durable project store

`.scient/project.json` remains the sole project identity authority established
by Scient project initialization. Sources use this project ID and create only
their own subtree:

```text
.scient/sources/
├── records/                 one versioned JSON record per source
├── files/sha256/<prefix>/   content-addressed PDF copies
├── history/<source-id>/     kept prior revisions (first one plus the latest 49)
├── trash/<source-id>.json   removed sources, whole, until restored or deleted
├── text/sha256/<prefix>/    extracted PDF text, one JSON file per PDF hash
├── collections.json         collections and saved searches
├── categories.json          study design and topics per source, from registries
├── reviews/<review-id>.json systematic reviews
├── bulk-edits/<batch-id>.json what a bulk edit changed, for Undo
├── operations/              resumable import state
├── receipts/                terminal import evidence
└── staging/                 bounded temporary copies
```

There is deliberately no canonical mutable manifest. An overview is derived
from validated records and operations. The overview contract returns bounded
summaries only (tags included, so the list can filter by them); complete
abstracts, provenance, and revision evidence are
loaded through a direct source-ID detail endpoint when a researcher opens an
item. Journal covers use the same direct record lookup, so rendering one row
does not repeatedly decode the rest of a large ledger. Source-PDF preview keeps
the existing host seam and resolves its content-addressed attachment only when
the researcher opens it; avoiding another `ChatView`/right-panel state branch is
the deliberate upstream-maintenance tradeoff. JSON writes use a temporary file,
`fsync`, and atomic promotion. New source records use exclusive creation. PDF
copies are size-bounded, require a regular non-symlinked `%PDF-` file, are
hashed while copying, and are promoted before a source record can refer to
them. A process crash can leave unreferenced content, but never a committed
record pointing to a partial PDF. These guarantees cover process interruption,
not sudden power loss: parent directories are not fsynced after every promotion,
and filesystem/hardware power-loss durability has not been qualified.

Direct uploads use the selected environment's authenticated HTTP channel and a
bounded multipart body rather than an Electron-only filesystem path or a
base64/JSON copy. The environment server stages and hashes one file per request,
which bounds memory and concurrency while the UI may still select a batch.
Staged descriptors carry the normalized candidate and content identity so the
item inspected during preflight is the item later imported. Completion,
failure, cancellation, and explicit duplicate-review dismissal remove its
staging material.

Stored attachment paths use portable POSIX-relative syntax and are resolved
only within `.scient/sources`. Records whose project identity does not match
the current folder are rejected. All durable record reads enter through one
explicit format-version decoder; future migrations extend that boundary rather
than scattering version checks through adapters and UI code.

## Personal library store

The personal library is the same store over a library root instead of a
project root, and it is the Sources backend: `SCIENT_SOURCES_BACKEND` in
`apps/server/src/scient/sources/SourcesBackend.ts` is `"library"` (the switch,
M3). Requests, agent tools, the papers queue and annotations reach it through
the resolvers below. The project store above still serves a project before its
move (reads only), a project moved back into its own folder, and the
`"project"` backend, which stays in the code for the move back and for tests;
no setting reaches the constant.

The library lives under the server's resolved state directory for the launch
mode, `scientLibraryRootFor(stateDir)` = `<stateDir>/scient/library/`, so dev
apps never touch the installed app's library.

```text
<stateDir>/scient/library/
├── library.json             formatVersion 2, libraryId, owner {kind: "user"}
├── library.lock             cross-process write lock (below)
├── records/                 one formatVersion 2 record per source, no projectId
├── history/<source-id>/     kept revisions, same cap as projects
├── trash/<source-id>.json   formatVersion 2 entries
├── files/sha256/<prefix>/   PDFs
├── text/sha256/<prefix>/    extracted text
├── collections/<id>.json    one file per collection, nesting kept
├── saved-searches.json
├── categories.json
├── instances.json           this computer's project checkouts
├── projects/<instance-id>.json  per checkout: project source ID → library ID
├── aliases.json             merged source ID → survivor, with Undo tombstones
├── distinct-pairs.json      pairs never merged automatically
├── notice-watch.json        the weekly notice check: when it last ran, what it found
├── merges/<merge-id>.json   one per merge: report and what Undo reverts
├── merges/pending/          merges and Undos a stopped process left halfway
├── zotero/<source-id>.json  Zotero merge bases
├── annotations/v1/<sha256>.json  highlights on the library's PDFs
├── migrations/<instance-id>/    each checkout's move: journal, move lock, kept v1 copy, review backups
└── bulk-edits/ operations/ receipts/ staging/
```

Store functions take a `ScientSourceStoreLocation`: a project root (a string)
or `scientLibraryLocation(root)`. `ensureScientLibrary` creates the folder and
publishes `library.json` with an exclusive create, so two processes agree on
one library ID. In a library:

- Records, trash entries, import operations and receipts are format version 2.
  Records name no project; operations and receipts name the `libraryId`. New
  source IDs are derived from the library ID. The single record decoder
  accepts version 1 only with a `projectId` and refuses a version 2 record
  that names one, so no project link is silently dropped.
- Each collection is its own file (`formatVersion` plus the collection), so
  two computers editing two collections never touch the same file. Writes
  replace only the files that changed and remove the files of collections no
  longer kept. Saved searches stay in one file.
- Attachment paths are relative to the library root. The library folder is
  Scient's own, so project link checks are skipped there; PDF reads still
  refuse any path that resolves through a symlink.
- `registerScientLibraryInstance` gives each (project ID, canonical real path)
  pair a random `instanceId` in `instances.json`. A copied or moved folder is a
  new instance. Nothing removes entries yet: an unattached drive looks like a
  deleted folder, so the move decides.

### Library lock

`withScientLibraryLock(root, run, { timeoutMs, signal })` holds `library.lock`
across processes while `run` runs. Every library write takes it: the store,
collections, categories and full text through `withStoreLock`, and the move,
background passes and sync worker are to call it directly. The library lock
is taken before the store's process-local operation key, so a holder's nested
writes never wait on a key a waiter holds. Calls nested inside `run` re-enter;
other writers in the same process queue behind it.

The lock is an exclusive transaction on an empty SQLite file
(`node:sqlite`, `busy_timeout = 0`, in-memory journal), the technique the
server's `server-owner.sqlite` ownership lock already uses. The operating
system releases it when the holder's process exits, even on `SIGKILL` or a
crash, on macOS, Linux and Windows, so a dead owner never leaves a stale lock
and there is no PID file to clean up. A waiter retries with backoff and fails
with `ScientLibraryBusyError` after 30 seconds by default; `timeoutMs: 0`
tries once, for passes that can come back later. The held handle is kept in a
module map, because a collected handle would close its file and drop the lock.
Nothing else may open `library.lock`: closing any other descriptor of it in the
holding process drops the POSIX lock. A replaced lock file is detected by
comparing its identity before and after locking.

The server's ownership lock already stops two servers from sharing one state
folder. `library.lock` covers the writers that are not that server.

### Merge engine and aliases

`@scientfactory/scient-sources/library-merge` merges duplicates library-wide.
Every function takes a `ScientLibraryLocation` and writes under the library
lock. The move (5d) runs the bulk pass; the Possible duplicates screen, its
routes and the agent tools read the pairs, merge one pair on request and undo
merges (5f).

Three strong matches link two records: the same external item (`system`,
`libraryId`, `itemKey`, such as one Zotero item imported twice), a shared
work-level identifier (`workLevelIdentifierKey` in `sourceIdentity.ts`: DOI,
PMID, PMCID, arXiv, OpenAlex, Semantic Scholar), or the same PDF hash, unless
it is a book's PDF on its parts (`scientSourcePdfIsEvidence`: two chapters, or
a chapter and a book, with different titles). Identifiers conflict when both
records name a scheme (ISBN included) and share none of its values.

A link is evidence, not proof. Two records corroborate one work
(`scientLibraryIdentityProblem`, `sourceIdentity.ts`) only when both have a
title and the titles are equal once Unicode form (NFKC), case, spacing and
punctuation are evened out (every word and number stays; no subtitle
stripping), both have the same known type (`other` is unknown), they name no
different explicit arXiv versions (`v1` against `v2`; normalization strips
versions, this check reads the raw values) and no identifiers conflict.

A merge set is a connected component of links that corroborate and are
neither distinct, undone nor held by an unreadable receipt; the set merges
only when every two of its members also corroborate (and none of those pairs
is excluded). Connectivity is positive: two records that agree on paper but
share no link of their own never merge, even when a third record links both.
Example: A "Editorial" with DOI X, B "Different work" with DOI X and PMID Y,
C "Editorial" with PMID Y. Both links disagree on the title, so nothing
merges; A–B and B–C are listed `titles-differ`, A–C only as a metadata match.
A record that agrees with two copies that disagree (A has DOI X and arXiv Y,
B only arXiv Y, C arXiv Y and DOI Z) puts all three in one set that fails, so
a bridge never joins A and C and B is not guessed into either. A set merges
outward from its survivor (`outwardFrom`, `libraryDuplicates.ts`): the next
loser is the most preferred member with a corroborated link to one already
merged, and its receipt names the strongest such link. The survivor holds by
then every identifier, item and PDF of the records merged into it, so the
receipt's kind is evidence the two sides of that merge share; there is no
default kind. Example: A with DOI X, B with DOI X and PMID Y, C with PMID Y,
all agreeing, survivor A: B merges first, then C on the PMID A now holds. Each
loser carries its corroborated links to the records ahead of it, and the pass
uses the strongest link to one whose merge succeeded in this pass; a loser with
none (its bridge failed) is not merged and is reported as a failure, so a
receipt never names evidence the survivor did not gain. The next pass plans
again.

Every linked pair not merged is listed as `possible-item-match`,
`possible-identifier-match` or `possible-pdf-match` with a `reason`:
`merge-undone`, `merge-record-unreadable`, `title-missing`, `titles-differ`,
`type-unknown`, `preprint-and-published` (a preprint against any other type),
`types-differ` (book and chapter, article and dataset),
`arxiv-versions-differ`, `identifiers-conflict`, or `conflicting-group` (the
pair agrees but its set does not). Two copies sharing only a PDF under
different titles are therefore reviewable (`possible-pdf-match`,
`titles-differ`); equal titles still gate the automatic merge. Pairs are listed
by kind (item, identifier, PDF, metadata, container), then by source IDs. Pair
problems are computed per shared key and for the members of each merge set,
never for every two records of a large linked cluster.

**Intake: the shared identity assessment.** `assessSourceDuplicate`
(`duplicates.ts`) is the one rule every intake uses: the store's locked import
(both checks and the concurrent-create path), the pre-import assessor
(`readScientSourceIntakeAssessor` / `assessScientSourceIntake` in `store.ts`,
bound to the store's records, its owner ID and the Library's current
exclusions) behind the coordinator's check before asking a registry, Zotero and
local-PDF preflight, a bare identifier add and a paper download, the
reference-file plan and the agent add paths. It collects the
records that share the candidate's external item, work-level identifier, PDF
(not a book's PDF on its parts) or, between two whole books, an ISBN (ISBN-10
and ISBN-13 compare equal), and reuses one only when nothing the candidate
supplies contradicts it (`scientSourceIntakeProblem`, `sourceIdentity.ts`) and
no Library decision keeps the two apart (a distinct pair, an undone merge, or a
record an unreadable receipt names, judged against the ID the candidate's own
source key derives). Intake differs from the merge rule in one way: a fact one
side lacks (no title, type `other`) is no contradiction, so a bare DOI selects
the copy carrying it; two titles that differ, two known types that differ,
different explicit arXiv versions or conflicting identifiers are. The record
the candidate's own key derives gets the same check: a derived ID (an
identifier hash, an agent key without the type, a Zotero item key) is no proof
of one work. Of several passing records, the locked import first takes the one
this same operation already wrote (the ID derived from source key and
operation, or the derived ID with `origin.operationId` equal): that durable
record is how a genuine retry is recognised, and exclusions are judged against
it. Otherwise the own-key record is preferred only when no two passing records
disagree with each other (intake rule, distinct pair or kept-apart pair):
missing facts that make disagreeing copies look alike choose none of them.
Otherwise exactly one passing record is reused. Several, or only disagreeing
ones, leave the candidate `new`: it is stored as its own record, `matchingSourceIds` names the others
and `reason` says why ("Kept as a separate source: it shares an identifier
with an existing source, but the titles differ."), and the Library's
duplicates read lists the pair. A new record never takes an ID that names an
existing or merged-away record or that a live alias forwards; it takes one
derived from its source key and operation instead. Two entries of one
reference file repeat each other only when they do not contradict.

Preflight equals the final import: Zotero preflight assesses the candidate
under the source key the import will give it (`zotero-group-<id>-<key>` and the
group's library ID for a group item, `zoteroImportCandidate`), and local-PDF
preflight under its staged key, both through the assessor, so an undone or
held-back pair is offered as `new` rather than hidden as an exact duplicate.
The locked import checks again.

A bare identifier (`SourceIdentifierAdd.ts` `selectIdentifierCopy`) that
exactly one stored record carries (for an ISBN, one whole book) and that the
assessment reuses is reported as that record without a registry call, offline
too. The identifier list and an agent add whose citation fields are identifiers
alone (`identifierOnlyInput` in the sources handlers; type `other` without a
name counts as no type) select the same way; when nothing is selected, the
latter goes through the agent add with type `book` for ISBNs only and `other`
otherwise, never a type it has to invent to pass validation. Two or
more carriers are not chosen between: the identifier is resolved and the
registry's title and type are judged. The identifier-only agent fallback resolves
before the coordinator's preliminary assessment and passes that answer into the
agent add; the locked import judges those facts. Without a reachable registry or
a catalogue record, it returns `unavailable`, naming no copy and pinning nothing.
A paper download (`paperIntake.ts`)
builds the paper's own candidate (type `article`, or `preprint` for an arXiv
ID alone; the lookup's title), goes through the agent add (assessment, registry
when not reused, locked import) and attaches its PDF to the record the import
named, through `attachScientSourcePaperPdf`, which judges again under the
store lock with the candidate the import judged (registry facts applied) and
the Library's current exclusions; it never takes the target's type. An
identifier add that only resembles a stored record (`possibleMatch`) is not
added to the project.

Three kinds of match are only listed as `possibleDuplicates`, never merged:
title, lead author and year (`possible-metadata-match`), a shared ISBN or
ISSN plus the same title between records with no work-level identifier
(`possible-container-match`), and a preprint with a published paper of the
same title and first author whose identifiers do not disagree
(`possible-version-match`, reason `preprint-and-published`; years may differ;
`scientSourcesMayBeVersions`, which the PDF import's result also uses).
`workLevelIdentifierKey` reads arXiv's own DOI (`10.48550/arXiv.<id>`) as that
arXiv ID, and a record whose only DOIs are arXiv's counts as a preprint for
identity, whatever type its registry gave (arXiv's DOI registry says
"article"), unless a person or agent set the type (type provenance `user` or
`agent`); the DOI resolver types such a DOI as a preprint. Chapters of one book share an ISBN and articles
of one journal an ISSN, so a shared container identifier alone lists nothing.
Pairs in `distinct-pairs.json` (`marked-distinct` from a person or agent,
`divergent-copies` from the move) are never grouped, not even through a third
record, and are not listed. Pair members resolve through aliases.

`mergeScientLibrarySources` merges one pair on request; the bulk pass
`mergeScientLibraryDuplicates` merges every group and returns `mergedCount`,
`keptDifferentCount` (merges with a non-empty report), the merges, failed
pairs and what is left as possible duplicates. One merge:

- The survivor has the latest `verification.checkedAt`, otherwise the oldest
  `importedAt`, then the lower source ID, so every computer picks the same one.
  A request may name the survivor.
- Bibliographic fields: an empty value takes the loser's, a different one
  keeps the survivor's and goes into the report. The citation key,
  verification and editorial status fill when empty and are never reported.
  Abstract sections come along only with the abstract they belong to.
  Each extended `more` detail follows that rule independently. Creator
  incompleteness follows the creator list actually selected, rather than the
  other record's list. Both participate in change receipts and guarded Undo.
- Tags (case-insensitive), identifiers, attachments (by hash) and external
  references are united. A second value of a work-level scheme, such as
  another DOI, is reported instead of added. Personal notes are joined, each
  under `From <label>:`, where the label is the caller's (the project name at
  the move), else the citation key.
- Library collection membership moves to the survivor. When the survivor
  gains a Zotero link it lacked, the loser's Zotero base is copied to it
  (`withGainedZoteroBase`); recovery of a stopped merge repeats that step.
- The loser goes to the trash with `mergedInto` (survivor and merge ID). A
  plain restore refuses it; only the merge's Undo brings it back. Such an
  entry is Undo material, not something a person removed: the Trash list, its
  count and Empty Trash leave it out (`removedByPerson` in `store.ts`; the
  agent's Trash list reads the same through `readScientSourcesRemovedByPerson`),
  a deletion that names it still deletes it, and deleting a source for good
  takes every copy merged into it (`withCopiesMergedInto`). The copies are
  deleted first and the source last, so a deletion that stops part way leaves
  the source in the Trash to delete again; the merges of copies already gone
  can then no longer be undone.
- `aliases.json` maps the loser to the survivor. `resolveScientLibraryAlias`
  (`/library-aliases`) follows aliases to the last survivor and skips
  tombstones; the instance map (5c) resolves through it.

A merge first writes `merges/pending/<id>.json`, then the survivor revision,
then the trash entry, then membership, aliases and the final merge file.
`settleScientLibraryMerges` finishes a pending merge whose loser is in the
trash or whose survivor revision landed, and drops one that stopped earlier;
the pair is then found again. An Undo first writes
`merges/pending/undo_<merge-id>.json` (who started it and when); settling runs
that Undo's writes again, each of which is safe to repeat, and skips a source
that has gone since. Every merge, bulk pass and Undo settles first, and so does
every server write call (`finishInterruptedLibraryMerges` in
`SourcesBackend.ts`) and the background pass, which covers a server that only
gets read-only sessions. With nothing pending, settling reads one directory and
takes no lock. So neither a killed process nor an error in a process that
stays up (a full disk) leaves a merged source in the Trash without its alias,
or a restored one with an alias to the survivor, past the next successful write.
A failed settle is logged and blocks that server write with
`ScientLibraryRecoveryError`; unresolved intent is retained for a later attempt.
The background pass logs failures and retries. Known limit: settling and the
write that follows are not one step under the lock. If another process stops
halfway through an Undo between admission and the write, and that write changes
the same collection's membership or sets a merged field back to its merged
value, the later settle can replay the Undo over that change.

`undoScientLibraryMerge` restores the loser as a new revision, reverts each
field the merge set only where the survivor still holds the merged value,
removes united items that are still there, and names the fields a later edit
changed (`unrevertedFields`), which keep the later value. It puts collection
membership back and marks the alias `undoneAt`; the tombstone stays so sync
never brings the alias back. Undo refuses while the survivor itself was merged
on or removed, and when the trash was emptied.

**Undo is a durable correction.** Every automatic pass, intake, and the
duplicates read treat the pair of a merge file in state `undone` (or `done`
with its merged-away source live again, an Undo that stopped after restoring
it) as excluded (`libraryExclusions.ts`). They are read from `merges/*.json`
each time, so they survive restarts and need no second file, and resolved
through aliases, except an alias whose merged-away source is live again: an
interrupted Undo still has an active alias, and following it would turn the
pair into one ID and drop the exclusion. A later merge of either side
therefore cannot reunite them through a third record. Unlike a distinct pair
the pair stays listed (`merge-undone`), so Merge or Not duplicates remain a
person's or an agent's choice; Undo does not claim the two are different works.

**Receipts are kept for good.** Nothing prunes `merges/*.json`; emptying the
Trash deletes trash entries and history, not receipts. A receipt this Scient
cannot read (bad JSON, another format version, not a regular file) is
reported, never skipped: one schema (`ScientLibraryMerge`,
`libraryMergeReceipt.ts`) decodes receipts for the merge engine and for intake,
so a valid JSON file missing part of the body is damaged for both. The bulk
pass returns `damagedReceipts`, the
duplicates read and route send them, the screen says how many, and the agent
list tool returns them with the source IDs still legible in the file
(`survivorId`/`loserId` read from the raw text). Those records, and what their
IDs resolve to, are not merged automatically or reused at intake
(`merge-record-unreadable`); when no ID is legible, no automatic merge or
intake reuse happens at all until the file is repaired or removed by hand.

Measured once at 20,000 records with 1,000 seeded DOI duplicates (generated
records in a temporary folder; Apple M5 Pro, Node 24.19, load average about 8):
the bulk pass took 34 s and merged all 1,000, each with a kept title in its
report; peak process memory grew 65 MiB. A second pass, finding nothing, took
1.6 s. Each merge is about six synced file writes of about 5.5 ms each, so the
time is the disk's.

### Derived record index

Records stay the truth. Listing a library's records goes through an in-memory
index per library root. The index keeps each record file's result under its
stamp (inode, size, mtime, ctime) and the records folder's identity. While the
folder is unchanged, a listing answers from the index without touching a
file. When the folder changed, each file is checked by its stamp and only new
or changed files are read again. Every Scient write replaces, creates or
removes a record file by rename, which changes the folder. Timestamps within
two seconds of the scan are not trusted, for volumes with coarse clocks. A
record file edited in place by hand is seen once the folder changes or the
server restarts. A scan stats, and reads where needed, 32 files at a time and
keeps them in file-name order; one at a time, 20,000 serial stats alone took
0.6 s (scale gate, below).

Measured once at 20,000 records (42.5 MiB of generated record files with
abstracts, in a temporary folder; Apple M5 Pro, Node 24.19, under shared agent
load):

| Measure                                                           | Result  |
| ----------------------------------------------------------------- | ------- |
| Cold build (first listing)                                        | 1.53 s  |
| Heap retained by the index                                        | 76 MiB  |
| Process memory growth                                             | 166 MiB |
| Repeat listing, timestamps settled                                | 0.3 ms  |
| Listing after one write (stat every file, read one)               | 219 ms  |
| Repeat listing within two seconds of the writes (reads all again) | 1.77 s  |

The in-memory index is enough for 5a. If a library grows far past this, the
same index can move into a SQLite file in the library, rebuilt from records.

**Built at start for a large Library.** `libraryIndexWarmLayer`
(`apps/server/src/scient/sources/LibraryIndexWarm.ts`) forks once the server
is activated and, five seconds later, calls `warmScientLibraryRecordIndex`: it
counts the `.json` names in `records/` from one folder listing, and only at
`LIBRARY_WARM_MINIMUM_RECORDS` (3,000) or more builds the index with the same
scan a list uses. A smaller Library holds nothing until it is opened. Nothing
waits for it: start goes on, and a list asked for while the first build runs
(the warming or another list) awaits that build and then checks it as any
later list does, so it never reads every record a second time and never waits
longer than the build it would have run itself. Shutdown interrupts the fiber;
its abort signal stops the scan between groups of 32 files and leaves no index.
A failure is logged and the first list builds the index as before.

Measured with `measure:sources-scale --only start-cold,start-warmed,start-during-warming`
(fresh process per call, the OS file cache warm; Apple M5 Pro, Node 24.19.0,
load 4.6 to 7.5; median of three, first list through `libraryOverview`):

| Records | First list, cold | Warming | First list after it | Opened 250 ms into it | Heap held |
| ------- | ---------------- | ------- | ------------------- | --------------------- | --------- |
| 2,000   | 0.12 s           | 0.09 s  | 0.03 s              | 0.03 s                | 12 MiB    |
| 5,000   | 0.27 s           | 0.22 s  | 0.07 s              | 0.07 s                | 30 MiB    |
| 10,000  | 0.49 s           | 0.39 s  | 0.11 s              | 0.25 s                | 60 MiB    |
| 20,000  | 1.35 s           | 0.93 s  | 0.23 s              | 0.86 s                | 119 MiB   |

The event loop's p99 delay during the warming was at most 24 ms (max 40 ms) at
20,000. The threshold follows from the cold cost, about 60 µs a record here,
and the scale gate's slowest machine, the Intel Mac runner, whose first list
took 6.4 times this Mac's: there a first open passes 1 s at about 2,700
records.

### Reading status

Library records (format version 2) carry `readingStatus` (`unread` or `read`)
and `starred`. New library records start unread and not starred, and a version
2 record written before these fields decodes the same way. Project records
(format version 1) never carry them: the version 1 decoder drops them. The
shared `ScientSourceRecord` schema does not list them either; library-mode
results add them where a reader needs them (see "Highlights, the two notes and
reading status" below). The trash keeps them because a trash entry's record
goes through the central record decoder.

`setScientLibraryReadingState` (package `store.ts`) sets either or both on one
source or many under the library lock. It writes the record file in place with
no new revision and no history entry: reading state is about the person, so an
editor open on the record is never made stale. For the same reason revisions
never list it as a change, a revert keeps the current values, and a write that
finds its revision already kept in history (one stopped before) compares that
copy without them. A merge keeps
the survivor read if either record was read and starred if either was, as
ordinary merge changes, so Undo puts each record's own values back. A source
that arrives through the move starts unread and not starred.

### Pins and project keys

`@scientfactory/scient-sources/project-pins` keeps a project's list of library
sources in `<project>/.scient/library/pins.json`:

```json
{
  "formatVersion": 1,
  "pins": [
    {
      "citationKey": "smith2020deep",
      "sourceId": "source_3f…",
      "pinnedAt": "2026-11-12T09:00:00.000Z",
      "pinnedBy": "agent",
      "note": "Why I cite this here.",
      "work": {
        "type": "article",
        "title": "…",
        "creators": [],
        "issuedYear": 2020,
        "identifiers": [{ "scheme": "doi", "value": "10.…" }],
        "containerTitle": "…"
      }
    }
  ]
}
```

- The file is sorted by key (case-insensitively, then exactly), pretty-printed
  with fields in a fixed order, and written only when its bytes would change,
  so the same pins are the same bytes on every computer. Fields a newer
  Scient wrote at the file, pin or `work` level are kept on every rewrite,
  after the known fields in sorted order. Unknown fields inside creators and
  identifiers are not kept. The file may be 64 MiB: 20,000 pins with long
  author lists are about 26 MiB. Writes go through the store's atomic write under
  `withScientProjectPinsLock`: the process-local `<project>:pins-write` key, then
  an OS file lock on `.scient/library/pins.lock` (the library lock's SQLite
  technique, an empty file), so two servers with different state roots editing
  one project folder take turns. Every writer holds it: pin, unpin,
  change-pins, note, rename, refresh, package import, and the move and move back
  for their whole run. Order: project pins lock, then the move lock, then the
  library lock; nothing takes the pins lock inside a library-lock hold. It does
  not coordinate two synced replicas of the folder or an older Scient. Taking
  the lock writes `.scient/library/.gitignore` with the anchored line
  `/pins.lock` when that file is missing (exclusive create, never rewritten), so
  only the runtime lock stays out of git.
- `pinScientLibrarySource` copies the record's preferred `citationKey` (or a
  generated one) as the project key, with the usual suffix when the project
  already has it, compared case-insensitively. The key is frozen: changing the
  record's preferred key later never changes the pin. A source already pinned
  under any ID that resolves to it returns the existing pin.
- `note` is the project note, set and cleared with `setScientProjectPinNote`
  on the pin only; an empty note removes the field. The library record's
  personal note is never touched. Replacing or clearing a note needs `base`,
  the note the writer saw on that pin (absent means "no note"); a mismatch
  writes nothing and answers `stale` with the current pin. The same check
  applies to a note sent with `pin` on an existing pin and per change in
  `changeScientProjectPins` (`noteBase`). The panel sends `expectedNote` and an
  editor `noteSession` (a restore from Earlier versions starts a new session,
  so it never replaces the checkpoint before it); the agent sends `noteBase` on
  organize `pin`. With several pins resolving to one source (after a merge) the
  agent addresses one by `citationKey` on `scient_sources_get` and organize
  `pin` (`projectPinOfLibrarySource`); without it, both take the pin stored under
  the ID named, else the first pinned, and `get` lists the others as
  `alsoCitedAs`. The panel does the same through an optional `citationKey` on the detail
  and note requests (validated by `projectPinOfLibrarySource`; the record keeps
  its first-pinned `citationKey`, only `note`, `projectNote` and
  `projectNoteHistory` follow the key): its "Note for" picker loads and saves
  another key's note beside the cached detail, never into it.
- Note history (`projectNoteHistory.ts`): `.scient/library/note-history/<pin
  source ID>.json`, oldest first: the first note kept (`original`, seeded
  from the pin when no history exists), then accepted versions (`edit`, with
  actor and time), keeping the first nonempty version however it was written
  (seeded, on pinning or added later) plus the latest 20. Saves of one
  editor session within ten minutes replace the session's version. The history
  is written before `pins.json`; when its newest version is not what
  `pins.json` holds (an interrupted write, an outside edit, an older client),
  the next change first records the file's note as `found`. Unpin records the
  note it drops. The detail (`projectNoteHistory`) and the agent's
  `scient_sources_get` return the versions; restoring is an ordinary checked
  write of an earlier text.
- Built from a record, a pin's `work` and a review's record snapshot keep the
  first 256 creators, identifiers and tags with the whole `creatorCount`; a pin
  marks the cut roles incomplete ("et al."). No list is capped on read: a longer
  one an older Scient wrote stays whole until a record holds it, and a copy keeps
  its fuller list over a shortened record that begins the same. A longer list is
  written as its first 256 (cut roles marked "et al.") plus an `overflow` field,
  so older Scient versions still read the file; `overflow` joins back only onto
  the exact list it was written after. A package import rewrites a review
  snapshot an older Scient wrote with longer lists into that form. Records keep every author. A pin or entry this version cannot read is left out of view and
  written back as it was; a pin's key stays reserved and its managed entries
  stay. An unusable `creatorCount` is ignored.
- `work` snapshots every citation input the formatter reads (type, title,
  creators with roles and incompleteness, issued year, identifiers, container
  title, and the optional `customType`, `issuedRaw`, `publisher`, `volume`,
  `issue`, `pages`, `language`, `url`, `tags`, `more`); never an abstract, note
  or PDF. Missing optional keys are unknown, not empty (`pinCitation.ts`);
  explicit `more: {}` is known-empty. Hydration and repinning preserve that
  distinction, including snapshots with no other populated citation values.
  Hydrated records retain their project origin and the explicit optional inputs
  in `hydratedCitationFields`; this knowledge is not inferred from whichever
  editable-field provenance happens to survive. A later edit can establish that
  field independently without blessing unrelated missing inputs. Fresh pins,
  virtual snapshot records and package imports carry the same knowledge.
  Older hydrated records without that set use conservative provenance/value
  evidence; an ambiguous year-only derived date stays unknown.
  `refreshScientProjectPinSnapshots` and `listScientProjectPinnedWorks` take a
  known snapshot value when the resolving record lacks it
  (`withKnownPinCitationValues`; a bare year, or a year with no stored date, is
  less than a full date of that year), unless the record's provenance shows a person or agent edit of that
  field (a deliberate correction). A source is _unmerged_ when an alias with `undoneAt` names it
  as merged-away or as kept (`scientUnmergedSourceIds`): a refresh made while
  that merge stood may have written the other source's values into project
  copies, on both sides (the kept record held the merged-away one's values
  until the Undo reverted them). For an unmerged source the snapshot is its
  Library record whole, with no known values kept from the old snapshot:
  from the live record when the pin resolves to it, and, for a pin that is
  `removed`, from the source's own Trash entry or tombstone (the pin's ID
  through aliases, `readScientRemovedLibraryRecords`). A field the old
  snapshot did not know and the record has no information on stays unknown
  (`scientPinWorkKeepingUnknown`), so a fuller managed entry is still kept.
  `listScientProjectPinnedWorks` applies the same rule when it reads, for a
  live and for a removed source, so the bibliography never cites the stale
  snapshot before the refresh; a review read gives an unmerged record no
  abstract from its snapshot. Any other removed pin keeps its
  snapshot untouched. The copy a key or a review held is kept before the first
  whole replacement after an Undo, when its content differs from the record
  in any field (`projectDisplacedCopies.ts`): the copy as it was, who held
  it, the Undo's time and the fields that differ, in
  `.scient/library/displaced/project.json` for keys and
  `displaced/reviews/<review-id>.json` for a review. One copy per holder,
  source and Undo, so a retry or a later edit of the paper adds none; no cap;
  a file that cannot be read is moved aside under a dated name; a failed keep
  stops the replacement, as does a folder on the way that is a link (checked
  from the project root, as every read checks it). Nothing puts them back on
  its own. `readScientDisplacedCopiesOf` reads one source's copies from every
  holder's file, and `countScientDisplacedCopiesInProject` counts copies and
  unreadable files (including those set aside, and a linked folder) without
  keeping them. A Library source's detail, live or from a pin's snapshot,
  carries its copies as `keptCopies` (holder, whether the key or review is
  still in the project, and each differing field beside the value the details
  show now), in HTTP and in `scient_sources_get`. Only fields the holder's
  projection has are shown (`ScientPinWork` for a key, `ScientReviewWork` for a
  review), so a file naming another field, such as the personal note, shows
  nothing of it; review titles come from the named review files alone. A
  project package does not carry them: the export
  result (`keptCopiesLeftOut`, `keptCopiesUnreadable`), the panel's summary and
  the package README say how many stay in the project. Limits: a pin whose ID is another computer's and
  was matched here by its data is not repaired after removal; a source merged
  again and unmerged again marks only its latest pair. A refresh from a record hydrated from an
  older snapshot keeps the unknown keys absent. A `type` this version does not
  know is read as `other`.
- `listScientProjectPinnedWorks` returns the pins under the project's keys for
  the managed bibliography: the library record when this library resolves the
  pin, otherwise a record built from `work`. It accepts no library at all (a
  collaborator's checkout or CI). Personal notes are left out of the record;
  the project note comes beside it. `incompleteSnapshot` marks a work built only
  from an older snapshot: the snapshot itself, or a record hydrated from it
  (`scientPinCitationStillUnknown`) while a citation input the snapshot lacks
  has no provenance from anything but the project file. A correction of another
  field (the title) does not end it: rendering would drop pages or a date only
  the kept entry knows, so the correction waits until those inputs are known;
  `syncPinnedBibliography` then writes the entry it wrote before (from its
  written copy) instead of the poorer render and reports the key in
  `keptEntries`.

### Instance map and resolving project source IDs

`@scientfactory/scient-sources/library-instance-map` resolves every project
source ID through one function, `resolveScientProjectSources`, which takes each
ID with its snapshot (a pin's `work`, later a review's record snapshot):

1. `projects/<instance-id>.json`, the checkout's map (`registerScientLibraryInstance`
   gives the instance). The mapped ID is followed through `aliases.json`, so a
   merge's Undo puts the old target back.
2. The same ID in this library, through `resolveScientLibraryAlias`.
3. A live record bound to the project source ID by hydration or package import,
   checked against the snapshot with the same identity rule (`same-id`). Otherwise
   the snapshot: a shared work-level identifier, then title, lead author and
   year (`assessSourceMetadataDuplicate`). Records whose work-level identifiers
   conflict with the snapshot's are skipped. A match counts only when it
   corroborates the snapshot by the merge engine's own check
   (`scientLibraryIdentityProblem`: title, known type, arXiv version, no
   conflicting identifier). More than one corroborated match is `ambiguous`;
   matches of which none corroborates are `contradicted` (for example a
   Library record carrying the work's DOI by mistake). Both stay unresolved.
   A record the Library holds apart from the project source ID or from its
   mapped ID (Not duplicates, or a merge that was undone:
   `readScientLibraryExclusions`, read only when a snapshot matched) is never
   a candidate: every live record is vetted, not only the first match, so a
   title match that an identifier match hid is vetted too. A refresh while a merge stood may have left the survivor's
   data in the snapshot, so after the Undo the snapshot is no evidence for
   that record. With only such matches the source is `removed` when its own
   record is gone, else `contradicted` with those records as candidates, and
   it is never hydrated. A damaged merge receipt does not block resolution;
   only decisions that can be read do.
4. Otherwise unresolved: `no-match`, or `removed` when the map named a record
   that is gone and nothing else matched. Only a corroborated match in the
   trash counts as removed.

`read` mode writes nothing at all: no instance registration, no map, no lock
file. `write` mode holds the library lock, registers the instance and records
each new resolution in the map, written only when it changed. Map entries keep
the ID resolved to then, never the alias survivor.

`resolveScientProjectPins` resolves a project's pins. In `write` mode each
`no-match` pin is hydrated: a library record built from its `work` (intake
`file`, field provenance `project-file:<field>`, no abstract, no PDF, the
pin's key as preferred key), recorded as `hydrated` in the map. Its source ID
is derived from the library ID and the project source ID; intake may choose an
alternate ID when that ID is already taken by a contradicting record. New
hydrations and package-created records keep `hydratedFromProjectSourceId` on
the record and in its tombstone, so even a sparse snapshot in a fresh checkout
finds the removal of an alternate ID. Records without that binding retain the existing fallback
matching. `ambiguous` and `removed` pins are never
hydrated, so hydration never adds a duplicate or brings back a record in the
trash. A record deleted for good (Empty trash, `deletePermanently`, the agent's
`permanent` removal) first leaves a tombstone, `deleted/<sourceId>.json` in the
Library: its trash entry with the record cut to what identifies the work (no
abstract, note, PDFs or history), written before the trash entry is erased and
under the same lock. The source's Zotero base, which holds Zotero's note text,
is removed before the trash entry too, and a base is written only under that lock
while the source is live or in the trash, so a Zotero sync still running when
the source went does not bring it back. The resolver treats tombstones as it treats the trash (by
ID, alias, hydration identity, or a corroborated match of the pin's `work`, a
merged-away copy only while its survivor is gone), so such a pin stays
`removed` and its snapshot serves it; a `removed` resolution names the removed
records in `candidateIds`. The move asks the same rule
(`scientProjectSourceRemovalCheck`) before it creates a library record or trash
entry from a v1 store whose ID the library lacks, so neither an old copy nor
another project that imported the same work under its own ID brings a removed
record back; a contradicting work is still copied. PDFs, full text and
highlights are copied only for the records and trash entries the library keeps
(bytes a kept source shares stay). The allowlist includes the Library's retained
live records and actual Trash entries, even when a resumed move settles a v1
live record as `removed`. Keeping an existing same-ID Trash entry uses that
entry's attachments, not the incoming copy's. Tombstones and unreferenced orphan
payloads add no hashes. The rest is in the sealed pre-move archive
and the move's backup, never in the live Library. Nothing clears a tombstone: a
live record of the same work, imported again on purpose (by intake or a project
package), resolves first. Each move to the Trash gets a `removalId`, unique to
that removal (an entry from before has one derived from its removal time and
revision). The listing, every request to delete for good (agent and panel) and
the tombstone name it, so a deletion acts on one removal only: neither a delayed
request nor a begun deletion's tombstone matches a copy imported again under the
same ID (whose revision restarts at 1) and trashed later. Begun deletions are not
listed but named in the listing's `unfinished`, which the panel offers to finish;
the overview counts them (`unfinishedDeletions`) so the menu keeps the Trash.
Permanent deletion collects every PDF no live record or remaining Trash entry
attaches; saved versions keep none, since a restore never brings PDFs back, so
deletion reads no history. A collected PDF's hash is noted in `collected/`
before its bytes go and the note stays until its text and highlights are gone;
every later deletion retries it. A PDF whose note cannot be written, or that
cannot be unlinked, fails the deletion before its Trash entry goes, so it stays
unfinished. The Trash listing names, per entry, the checkouts that would
keep citing it (`citedBy`), and the agent's permanent removal answers
`stillCitedBy`.
A `contradicted` pin is not hydrated either: the project snapshot serves it,
with no PDF of the contradicting record, until a person or agent resolves it.
Review records resolve through the same function, so a review record behaves
the same way.

**Deliberate repair.** Automatic matching stays strict; a person or agent
settles a `contradicted` or `ambiguous` pin on purpose. The snapshot's detail
(and its row in the agent list) carries `libraryMatch`: the reason, the
candidate records with title, year, journal and what disagrees
(`scientLibraryIdentityProblem` against the pin's `work`), and whether it was
kept separate (`libraryMatchOf` in `LibrarySourcesRoutes.ts`). A review record
no pin names gets the same: the review record carries its resolution
(`unresolved` on a snapshot entry), its detail from the review and the agent's
review read (`libraryReviewRecordMatches`) carry `libraryMatch`, and the repair
actions take its project source ID; Keep separate looks for the match among
pins, then the project's reviews. It never becomes a pin.
`link-pin` (`linkScientProjectSourceKeepingCopies` in `projectSourceLink.ts`)
writes a `linked` map entry with `linkedBy` and the entry it replaced, under
the library lock; the pin's key, project note and review membership hang on
the project source ID, so they all stay, and the managed bibliography is
rebuilt. The entry also keeps what the project's files held for the source at
that moment (`replacedCopies`: the pin's stored `work` and each review's stored
entry, as they are in the files): the next refresh writes the linked record's
data over them, and without the originals an Unlink could not hold, because
the rewritten copy would match the record and link again. They live with the
link, in this checkout's map, because only this checkout can undo it; a second
link keeps the first one's copies. `unlink-pin`
(`unlinkScientProjectSourceRestoringCopies`) holds the review lock and the
pins lock (the move's order), puts the copies back where the pin or review
still has the source (a review that took the source while it was linked gets
another review's copy, else one built from the pin's), then puts the replaced
entry back (or none) under the
library lock, and keeps the record that was linked out of automatic matching
for this source through its `keptSeparate` entry, until a new link or Ask
again: the restored copy may by now match that record alone (another
candidate was removed meanwhile). A stop between the two steps leaves the
source linked with its copies still kept; the next refresh rewrites the files
and it is fully linked again. `keep-pin-separate` records the decision in the map's
`keptSeparate` list with actor and time; the resolution then carries
`keptSeparate: true`, and `clear-pin-separate` withdraws it. The decision
holds: resolution leaves the rejected IDs (and what their aliases resolve to)
out of matching for that project source ID, so a rejected copy whose metadata
later agrees still does not resolve it, and nothing is hydrated meanwhile.
When nothing matches any more (the rejected copy's identifier was corrected),
the source stays unresolved as `contradicted` with `keptSeparate` and the
rejected IDs as candidates, so its detail, the review read and Ask again still
show it; only after Ask again can a write-mode resolution hydrate it. A
later link withdraws it and keeps it on the `linked` entry
(`replacedSeparate`); `unlink-pin` puts it back. Older map files without these
fields read as before.

**Two pins, one source.** A project that pinned both sides of a pair keeps
both pins after they are merged: its documents may cite either key, and the
managed bibliography keeps both. Everything that lists or counts the
project's sources (`LibraryProjectSources.ts` `distinctPinnedWorks` and
`projectPinGroupsByLibraryId`: the overview and its `scopes.project`, the
details, export and the agent list) shows the source once, under the key
pinned first, the one its documents have had longest; the other keys travel
as `alsoCitedAs` ("Also cited as" in the details). Remove from this project
unpins every key. Every answer that carries a record (metadata edit, refresh,
revert, both notes) carries these project fields too
(`ScientSourceProjectRecord`). Pins change without a new revision, so the
panel takes a source's project keys (the key shown, "Also cited as" and what
Remove sends) from the latest overview row alone (`shownSourceRecord`): never
from a detail answer, which may have been read before the newest pin change,
and a row rebuilt from a record keeps the row's keys. A source with no
overview row has no project keys.

### Review record snapshots

`@scientfactory/scient-sources/library-reviews` is the library-mode review
store. Reviews stay in the project, in `<project>/.scient/library/reviews/`,
with the same schema and rules as the project store: both run one shared
change function (`changeReviewIn` in `systematicReviewStore.ts`) and differ
only in the folder, the set of known source IDs and a hook that runs before
the review is written. `changeScientSystematicReview` passes no
hook, so the active path writes no snapshot.

Each review has a record snapshot, `<review-id>.works.json`, so a collaborator
without the author's library can still list, screen and count:

```json
{
  "formatVersion": 1,
  "reviewId": "review_…",
  "records": {
    "source_3f…": {
      "type": "article",
      "title": "…",
      "creators": [],
      "issuedYear": 2020,
      "identifiers": [],
      "containerTitle": "…",
      "abstract": "…",
      "abstractSections": [],
      "capturedAt": "2026-11-12T09:00:00.000Z",
      "capturedRevision": 4
    }
  }
}
```

- Keys are the project source IDs the review stores, never the resolved library
  ID. Entries hold no notes, tags, PDFs or full text. Keys are in code-unit
  order, fields in a fixed order, unknown fields kept after them, and the file
  is written only when its bytes would change.
- `changeScientLibraryReview`, under the reviews lock: resolves the IDs the
  review names and the IDs the change brings in (`write` mode), builds entries
  for named IDs that have none from the library records, publishes the
  snapshot (atomic write, then read back), checks that it holds every record
  the change adds, and only then writes the review. `create-review` publishes
  an empty snapshot first. New IDs must resolve in this library; others are
  skipped, as the project store skips IDs it does not hold.
- Every ID the review names counts in screening and PRISMA: from the library,
  from the snapshot, or with its details missing. Only an ID this computer's
  library reports `removed` (in the trash) is left out, as the project store
  counts a trashed record as removed before screening. Review records are
  never hydrated into the library.
- `listScientLibraryReviewRecords` and `readScientLibraryReviewRecord` return
  `from: "library"` with the library record, `from: "snapshot"` with a record
  built from the entry (the project source ID as `sourceId`,
  `capturedRevision` as `revision`), or `from: "missing"`. When the library
  record has no abstract the snapshot's is used (`abstractFrom: "snapshot"`).
  `readScientLibraryReview` returns the usual detail; possible duplicates also
  pair review IDs that now resolve to one library record.
- `read` mode writes nothing at all. `write` mode also records resolutions and
  fills missing entries.
- `refreshScientLibraryReviewSnapshot` updates entries from the library. A
  field the library lacks keeps the snapshot's value (an imported abstract
  survives), `capturedAt` and `capturedRevision` change only with the content,
  entries the review no longer names anywhere (searches, records, duplicates,
  distinct pairs, screening, retrieval) are dropped, and nothing is written
  when nothing changed. An unmerged source's entry (see pins above) is its
  Library record whole, live or from its own Trash entry or tombstone (a
  tombstone has no abstract, so the entry then has none).
- Recovery: entries the review does not name (a crash after the snapshot, before
  the review) are ignored by readers and reused by a retry. A file that does not
  decode is read as empty; a `write` call renames it to
  `<name>.broken-<time>` and rebuilds what this library resolves. A
  `write` listing removes snapshots whose review file does not exist.
- Size: a 10,000-record snapshot with realistic abstracts is about 58 MiB
  (records keep the abstract text and its sections). Once one file would pass
  32 MiB the snapshot moves to sixteen shard files, `<review-id>.works/<h>.json`,
  where `<h>` is the first hex digit of the ID's SHA-256, and stays sharded.
  Only shards whose bytes change are written. After a crash while sharding,
  readers merge both layouts (shard entries win) and the next write removes
  the single file.

### Agent tools on the library

`apps/server/src/scient/sources/SourcesBackend.ts` holds the backend constant,
`"library"`. It is not a setting or an environment variable; tests choose
their backend through the `ScientSourcesBackend` reference, whose default is
the constant (tests written for the project store provide `"project"`). `resolveScientSourcesStoreFor` gives every Sources
call its store: the project root, or the project root plus
`scientLibraryLocation(scientLibraryRootFor(stateDir))`. For an agent in a
thread the project comes only from the thread's workspace binding
(`resolveScientSourcesProject`), so its tools take no project argument. The same reference picks the advertised
tool list (`ScientSourcesToolkit` or `ScientSourcesLibraryToolkit`); both
share operations and handlers. The agent-context budget tests measure the
complete advertised tool list against `agentContextBudget.scient.json`; output
schemas are not part of that input-context metric. Package paths use the same
environment authority for people and agents.

- Write authority is the invocation's `sources:write`, not the call's intent.
  The resolver defaults to read even when that grant is present. Only actual
  mutations request write admission; absent write authority they fail closed.
  Read admission neither creates the Library nor records instance mappings or
  hydrates pins: unresolved pins and review records use their saved snapshots.
- Any tool that takes a source ID accepts a library ID or a project source ID
  of this project; both resolve through aliases and the instance map.
- A client connected through Copy MCP URL (no thread, not a peer link) is
  offered the Sources toolkit only (`toolkits/sources/outside.ts`):
  `outsideCall` is the one eligibility rule that listing
  (`ScientMcpProtocol.ts`) and dispatch (`registerScientToolkit` in
  `McpHttpServer.ts`) share. McpOAuth grants it `sources:read`, plus
  `sources:write` unless it was approved Read only; a tool whose grants it
  lacks is not listed and its call is refused before any store is resolved.
  Its listing is generated from the same tools with an extra `projectId`
  property; the call takes `projectId` out and decodes the rest with the
  tool's own schema, so a thread's tool list and decoding stay byte for byte
  the same. `projectId` resolves through the project registry
  (`ProjectService.getById`) and `resolveWorkspaceRoot` to the verified
  canonical checkout on this server, and reaches the handlers as
  `ScientSourcesOutsideCall`; `resolveScientSourcesProject` answers
  `project-required` without it. Without a project only whole-Library calls
  run (`resolveWholeLibrary`): list `scope: "library"`, `recentChanges` and
  `libraryCopies`, and the organize backup, restore and join actions; their
  rows carry no checkout's keys, notes or `pinned`. A Read only client writes
  no file, also when its project still has its own store: PDF text is read
  without being stored and no indexing pass starts (`storesFullText`), and
  the style catalogue stays in memory.
- A thread's call may name another registered project with `projectId` on the
  tools that take one. `resolveNamedProject` verifies it as it does an outside
  client's, from `ScientSourcesProjectRegistry`, which `registerScientToolkit`
  provides with the registry. The thread keeps its own grants: naming a project
  adds no permission and asks for none (owner decision, 2026-12-22). Its own
  project stays its checkout, so a worktree thread writes its worktree; another
  project is always its registered folder. File paths are that project's. Zotero
  keys follow the thread's own project (`agentZotero`), so naming a project
  never borrows its accounts. A change's result carries `project`
  (`sayingProject`).
- Child projects (`LibraryTree.ts`): a registered project whose real folder is
  inside another's, worked out from the registry on each read and never saved.
  They join the project's sublibraries in one tree that the panel, the combined
  list, agent `includeSublibraries` and export of named sources share. Nesting
  is for finding papers and grants nothing. Node IDs carry the project's ID
  because two copies of a project hold sublibraries with the same IDs. The
  overview lists them only for a request with `childProjects`: an older client
  would take them for sublibraries it can edit. A worktree has the children of
  its registered folder, found by the host's project ID; a copied folder shares
  the Scient identity, so that cannot decide. A child on its own store is
  reported and left out, and a folder not set up as a project is not listed.
- A read in a folder Scient has not set up as a project answers from the whole
  Library (`resolveReadableStore`): its own list is empty, with a `warning` and
  `libraryTotal`, and nothing is set up or written. A caller without
  `sources:write` stores no PDF text in any project (`storesFullText`).
- A project that keeps its own store reads My Library beside it
  (`libraryBeside`): `scope: "library"` and `recentChanges` answer from the
  Library, and `libraryTotal` counts it. An unscoped search takes hits from both,
  and an unscoped quote check weighs the PDFs of both together, so a quote is
  unique or absent only when it is so in both. A get or text read tries the
  project's store first, then the Library when that copy lacks the PDF or
  its text. Changes stay in the project's store.
- A Zotero run's record decides where it files. A continuation that names
  another project or sublibrary is refused before anything is brought. An
  outside client names a project on every call, so its name counts too, except
  for a run that adds to My Library alone.
- `scient_sources_list` lists this project's pins under their project keys
  (`fromSnapshot` marks a pin this library lacks); `scope: "library"` lists the
  whole library with `pinned` per record. The project's list also counts what
  the same request matches in the whole Library (`libraryTotal`), so an empty
  project does not read as an empty Library. `scient_sources_search` searches the
  whole library and marks pinned hits with their project key.
- Intake (`scient_sources_add`, identifier lists, `scient_sources_save_page`,
  reference files, `importEdited`, Zotero, `scient_paper_get` and the papers
  queue) adds to the library and pins the source here, or the record an exact
  duplicate is; a possible metadata match is not pinned. Review searches log
  existing library IDs and pin nothing.
- The durable imports (`ScientSourcesCoordinator.ts`: Zotero, local PDFs,
  reference files) take a `ScientSourceStoreLocation`, so their operation,
  receipt and staging files live in the library's `operations/`, `receipts/`
  and `staging/`, and Zotero merge bases in `zotero/<sourceId>.json`. An import
  started from a project names it with `pinInto`; the operation stores that
  checkout's `pinInstanceId`, so an import resumed, retried or advanced later,
  by any caller, still pins the rest into it. Each item is pinned before the
  item is recorded, so a crash in between pins it when the item runs again.
  When the import settles (completed or cancelled) the project's managed files
  are built from the pins once. A cancel keeps what was pinned. Reference-file
  entries already in the library never become items; they are pinned when the
  import begins. A pin target whose folder is gone or holds another project is
  skipped.
- `scient_sources_import_file` and `scient_sources_zotero_import` take an
  optional `pin` in library mode only: `false` brings the records into the
  library without pinning them and leaves the project untouched.
  `importEdited` always pins, because the entries were added to this project's
  file.
- `scient_sources_zotero_refresh` and `scient_sources_zotero_send` act on the
  library records the call names, by library ID or by this project's source
  ID; refresh with no IDs refreshes this project's pinned records. A refresh
  refreshes the pin and review snapshots like an edit.
- The papers queue keeps its own state in the project. In library mode a paper
  filed on a source goes onto the library record (its PDF copied into the
  library's `files/`), and a paper added to the Library is pinned here. The
  N1 rule is unchanged: filing or adding needs `sources:write` when it is
  asked for.
- `scient_sources_cite` pins each source first and cites it by its project
  key, never the record's preferred key; the managed files are written from
  the pins first, so pins this library lacks are hydrated before the check.
- `scient_sources_note_update` edits the personal note on the library record;
  the project note is set with the `organize` action `pin`. `organize` also
  has `unpin` (by project key), `merge` (through `mergeScientLibrarySources`;
  the result lists each `mergeId`) and `undo-merge`. Collections and saved
  searches are the library's.
- A new `citationKey` on a source pinned here renames this project's pin
  (`renameScientProjectPinKey`) and this project's documents; the record's
  preferred key is left as is. For a source not pinned here it changes the
  preferred key only.
- Edits, removals and merges report `alsoPinnedIn`: the other registered
  checkouts on this computer whose pins resolve to the record. Their pins are
  read only; a checkout whose folder is gone is skipped.
- After a metadata edit, revert, merge or undo, the same call refreshes this
  project's pin snapshots, the snapshots of its reviews that name the record,
  and its managed files; each writes only when bytes change. Other projects
  refresh the next time a call with write authority opens them. Every pin is
  refreshed each time, so a snapshot that a failed refresh, another project or
  another process left behind is caught up by this project's next change
  (refreshing only the changed pins was tried in the scale gate; with the
  record index warm it saved about 6% of a type change in parts, not worth the
  stale snapshots it allowed). Each live review's snapshot is loaded once and
  written only when the review names a changed record. The bulk route
  refreshes after a type change and after the
  Undo of a bulk edit that changed a type (`scientBulkEditChangedType`), never
  after tag-only edits or their Undo: tags are in no snapshot and not in the
  bibliography. With one 10,000-record review the refresh costs about 1.4 s
  per part of 100 right after the write (scale gate, below).
- In library mode the managed `references.bib` and `references.json` come from
  `listScientProjectPinnedWorks`, with the same state machine and kept copies;
  the last-written copies live in `.scient/library/bibliography/`.
- Systematic review tools call the library review functions with the same
  mode; review records keep the project source ID the review stores, are
  labelled "From this review's snapshot" or "Details missing" when this
  library lacks them, and never carry the personal note.
- On a computer with no library, read calls pass `library: null` to the review
  readers (`readScientLibraryReview`, `listScientLibraryReviews` and the record
  readers accept it in `read` mode only): every record comes from the review's
  snapshot and nothing is created. A `write` call needs a library and creates
  it.

The tool-use eval runs these tools on a real Library made for each case
(`evals/mcp-tool-use/cases/scient-sources.ndjson`, `scientSources.ts`) and
grades what the Library holds afterwards, not only which tools were called.
`scientSources.test.ts` runs every case with a scripted model in CI, once as
asked and once for each wrong outcome the case must reject, except the
503-reference Zotero import, which runs every night in
`.github/workflows/scient-library-deep-tests.yml`. A change to a tool's
description, inputs or result is run on those cases with a model before and
after; `evals/mcp-tool-use/README.md` says how, and what each case guards.

### Library routes and the scope filter

The HTTP routes in `apps/server/src/scient/sources/http.ts` resolve their store
the way agent tools do, through `resolveScientLibraryStoreAt(root, access)`:
`read` for read endpoints, `write` only for change endpoints (those that need
`orchestration:operate`). Under `"project"` that returns null without reading
anything, and each route makes its earlier call with the same arguments. Under
`"library"` the route calls the library version in `LibrarySourcesRoutes.ts`.
A folder that is not a Scient project still gets the v1 overview, which reports
its state.

- **Overview.** `scope` (`project` by default, or `library`) picks this
  project's pinned works or the whole library. The payload adds `scopes`
  (`listed`, plus a count for `project` and for `library`); its presence is how
  the web learns the server keeps a library. Each record adds `pinned`,
  `projectNote` when pinned, and `fromSnapshot` for a pin this library lacks
  (its `sourceId` is then the project source ID). A pinned record's
  `citationKey` is this project's key. `activeOperation` is the library's,
  whichever project started it. Indexing and categorizing are started only for
  a caller that also holds operate, because they write library caches.
- **Source IDs.** Every route that names a source accepts a library ID or a
  project source ID of this project. Detail for a pin this library lacks
  returns the pin's snapshot with `fromSnapshot`.
- **Notes.** Routes serve any connected client, so list and overview payloads
  never carry a library record's personal note; only the detail adds it, as
  `personalNote`, for a session holding operate ("Two notes" below). A route
  record's `note` is this
  project's note on its pin instead, and `updateNote` sets that note
  (`setScientProjectPinNote`); a source not pinned here has no project note,
  and the panel hides the note editor for it. Exports carry the project note
  the same way.
- **Edits.** `updateMetadata`, `refreshMetadata`, `remove` and `revert` act on
  the library record and add `alsoPinnedIn`; a new key on a pinned source
  renames this project's pin, as the agent tool does. Edits refresh this
  project's pin and review snapshots and its managed files.
- **Organize.** The request also takes `pin`, `unpin`, `merge` and
  `undo-merge`; a merge result lists each `mergeId` for Undo. A project server
  refuses them.
- **Imports pin by view.** Begin calls (`beginImport`, `beginScopedImport`,
  `localBeginImport`, `fileImport`, and the `addByIdentifier` and `savePage`
  intakes) take `pin`. From "This project" the web sends nothing and the route
  passes `pinInto: <project root>`; from the Library view it sends
  `pin: false` (the string `"false"` in the multipart file import) and nothing
  is pinned. The file import also passes `projectRoot` for linked PDFs. Advance,
  cancel, retry, upload, discard and preflight take only the library location.
  One import runs per library: a second is refused with "Another source import
  is already running in the Library."
- **Reviews.** `systematicReview` adds `records`: each record the review names,
  under the ID it stores, with `label` ("From this review's snapshot" or
  "Details missing"); records removed from this library are left out. Detail
  with `reviewId` returns the review's own record, from its snapshot when this
  library lacks it. On a computer with no library both read with
  `library: null` and create nothing.
- **Get PDF** goes through the papers queue, which resolves the library record
  from a library ID or a project source ID (see above).

The web (`useScientSources.ts`) sends `scope` after the person picks the
Library view. **This project / My Library** is always above the list when the
overview has `scopes`, including empty projects and read-only sessions; the
labels are `LIBRARY_LABELS.scopes`, while the scope values stay `project` and
`library`. **Choose from Library** in an empty project opens its nonempty Library;
the empty list's words (`emptySourcesLabel`) say how to add sources, never how
to recover them. Collections only filter within the selected scope. A pin this Library lacks
keeps its **Not in this Library** warning; routine membership and added-time
labels live on hover or in details. The review screen uses the review's
`records` when present.

**Header and menus.** The header holds the university slot (`UniversityCrest`
in `accounts/University.tsx`: the crest when a university is saved, **Sign in**
beside it when its sign-in lapsed, a quiet **Connect your university** that
opens `UniversityPicker` otherwise; nothing for a session without account
write permission), **Import sources**, **Activity** and **⋯**. Import sources
holds every intake, including `ImportPackageSubmenu` from `ProjectPackageMenu.tsx`.
`AskLibraryButton` sits beside the scope toggle. `SourcesHeaderMenu` groups the
rest with separators: research (Check references, Systematic reviews, Possible
duplicates, missing PDFs, Refresh from Zotero when sources came from Zotero),
output (Citation style, Export, whose last group is `SaveProjectPackageItem`
because a package is always the whole project), records (Recent changes, Trash)
and one **Backup and recovery** submenu (backup, restore, join, then
`RecoverPreMoveItem` and move back). A submenu repeats no title its item already
says; Export's group label stays because it adds the scope and count.
**Package imports** is a section at the end of `RecentChangesDialog`, opening
`PackageImportsDialog` (Undo only for a session that may change the Library).

### Moving a project into the library

The one-time move of design section 5 lives in
`packages/scient-sources/src/libraryMove.ts`; the server reaches it only
through the library backend. On the `"project"` backend nothing calls it, no journal is written and every route reads the v1 store as before.

**When it runs.** `resolveScientSourcesStoreFor` (`SourcesBackend.ts`) on the
library backend:

- A mutation with write authority (a route that needs `orchestration:operate`,
  or a mutating agent call with `sources:write`) first settles interrupted
  Library merges. A failed recovery blocks the new write with
  `ScientLibraryRecoveryError`, without turning it into a project-store fallback;
  read admission does not attempt recovery. The mutation then runs
  `moveProjectIntoLibrary` (`LibraryMove.ts`). A project with nothing to move
  costs a journal read and a folder listing; git runs only when a move runs.
- A read-only call never starts a move. It reads the v1 store while the
  project is not moved (`readScientLibraryMoveState`), and writes nothing.
- A project that was moved back, or whose v1 store has an import another
  process touched in the last ten minutes, stays on its v1 store. So does a
  project whose move failed; the failure is logged and the next write retries.
- `LibraryMovePass.ts` runs the same move for every project the environment
  lists, two minutes after start and every six hours, one project at a time.
  A folder that is not there (an unattached drive) waits for a later pass.
  The same pass then runs the weekly notice check ("Weekly notice check"
  below); there is no second timer.

**Journal.** `<library>/migrations/<instanceId>/journal.json`, written with an
atomic replace. States: `copying`, `prepared`, `committed`, `cleanup`, `done`,
`restoring` while "Keep this project's sources in its folder" runs, and `moved-back` after
it. It records the run
number, each v1 source's library ID and identity outcome (`copied`, `same`,
`older`, `newer`, `diverged`, `removed`), the PDFs and annotation files moved,
every project artifact (destination, plan `create` / `keep` / `replace` /
`conflict-copy`, destination hash at staging, staged hash), the cleanup and
retry lists, the merge counts, review conflicts and whether git tracks
`.scient/sources`. Only this checkout's journal in `committed` or `cleanup`
deletes v1 files; a `pins.json` on its own never does.

**Steps.**

1. Locks: this project's move, reviews and pins locks, then this checkout's
   move lock (`migrations/<instanceId>/move.lock`, the library lock's SQLite
   file lock on another file), held for the whole run so no other process
   moves the same checkout. The library lock itself is taken only in bounded
   holds (see "Lock holds" below). Abandoned staging is dropped. A project with
   no journal and no v1 store returns before any lock and writes nothing.
2. Copy: records rewritten to format 2 (no `projectId`; the note goes to the
   pin), their history, trash entries, Zotero merge bases, PDFs and full text
   by hash, and annotation files for library PDFs, joined by annotation ID
   (the higher revision wins). Full text is named by its PDF's hash, so other
   text already at that name stays in force. A copy cut short is replaced in
   one rename, so the path is never empty: for a PDF, the start of the right
   bytes under the wrong hash; for full text, the start of the source that is
   not whole JSON. Every other
   write is an exclusive create; a record ID
   the library already has goes through the identity check below. Each
   project source ID is written to the instance map (`resolvedBy: "moved"`).
3. Verify and back up: every copied PDF is hashed and every mapped record read
   back. Every v1 file except PDFs, and full text the library holds byte for
   byte, is copied to `migrations/<instanceId>/v1/<run>/` (a PDF whose bytes
   do not match its name goes there too). A backup file is never overwritten; another version
   sits beside it as `<name>.~<sha12>`.
4. `mergeScientLibraryDuplicates`, then collections and saved searches move in.
   A collection already in the library under the same ID gains the members; a
   name another collection or saved search uses gets the project's title,
   "Methods (Fjord field notes)", then "Methods (Fjord field notes 2)". The
   server passes the title from its project list (`projectTitle`, matched by
   real path); the folder name stands in when the list does not know the
   checkout. A long title is shortened so the name, its closing bracket and
   number fit in 200 characters, and the name is trimmed.
5. Stage under `.scient/library/.staging/<runId>/`: each review (its v1 bytes),
   its record snapshot (built from the library records, captured at each
   record's last change so a rerun stages the same bytes), the bibliography
   copies and the pins. Each staged file is read back and decoded, then planned
   against the destination's bytes (the join rules below).
6. Switch: each artifact is published from its staged bytes, `pins.json` last,
   and read back against its staged hash. A destination that changed since
   staging restages the plan (up to four times). A destination that is the
   start of the staged bytes is a copy cut short; it is set aside as
   `<name>.broken-<time>` and published again.
7. Archive (`libraryMoveArchive.ts`), before anything is deleted: the v1
   files cleanup will delete, minus `text/` and `staging/`, plus all pre-move
   highlight documents are copied to
   `.scient/library/retained-before-library/<runId>/` (`sources/…`,
   `annotations/…`, `manifest.json` with original paths, sizes, SHA-256,
   counts and missing files, `README.md`). Archive annotation discovery is
   independent of the Library payload allowlist: a removed paper still keeps
   its original highlights there. Cleanup still names only the highlights
   verified in the Library. Each archive copy is checked against its
   original's hash; the folder is built as `.<runId>.partial`, checked again
   and published with one rename, and only then does the journal (`archive`:
   path and manifest hash) move to `cleanup`. A crash leaves `committed` and
   every v1 file; the rerun keeps matching copies. A sealed archive whose files
   changed is refused, so the move keeps the originals. Nothing reads the
   archive except `restoreScientProjectPreMoveArchive` (organize
   `restore-pre-move`): it checks the manifest, refuses while `.scient/sources`
   holds files, rebuilds it in `.scient/library/.restoring-archive/` and
   renames it into place, and copies highlight files that are missing. Before
   reading anything it checks every manifest entry: a payload under `sources/`
   or `annotations/<sha256>.json` whose `original` is exactly the legacy path
   it came from, no `..`, root, drive or backslash. Every path it reads,
   deletes or writes (manifest, payloads, the staging folder, the progress
   record, `.scient/sources`, each destination) is checked from the project
   root down, last part included: existing parts are real folders, payloads
   and destinations regular files, never links; otherwise `archive-changed`
   before anything is read or written. Each copy goes to a temporary file in
   the destination folder, is hash-checked and published with an exclusive
   hard link, so a destination is never a part-written copy nor replaced; there
   is no check-then-rename fallback. A link that fails other than `EEXIST`
   (unsupported on that volume) throws `ScientPreMoveRestorePendingError` with
   the error code and keeps the progress record. Sources are first copied into
   the restore's own staging folder (`COPYFILE_EXCL`, hash-checked), which needs
   no link. `.scient/library/restore-progress.json` is written before
   the store is published; a retry, or the next move (`finishScientPreMoveRestore`
   in `recover`), finishes the highlights first. A pending restore that cannot
   finish (archive changed, gone, or its manifest hash differs) throws
   `ScientPreMoveRestorePendingError` and keeps the record, so the move fails
   with that reason until the archive is repaired or organize
   `restore-pre-move` with `abandon` drops the record.
   It needs no journal; the restored store is then an ordinary v1 store the next move
   takes in. The archive is not a v1 store, so it never restarts a move. The
   done summary names the Library folder and the archive path.
8. Cleanup: each v1 file is deleted once its counterpart verifies (library
   record, PDF by hash, text by its own bytes in the library, annotation file
   by IDs, review or bibliography copy by journal hash, everything else, and
   text the library holds differently, by its backup copy). A file that
   cannot be deleted (a PDF open on Windows) stays in `retry` and the journal
   stays in `cleanup` until a later open deletes it.

**Recovery** follows the design's table: no journal or `copying` reruns from
step 1 (a rerun finds its earlier copies identical); `prepared` reruns the
switch, which treats an artifact already at its staged hash as done; a
`pins.json` that does not decode is set aside, one that decodes but differs is
joined on restage; `committed` and `cleanup` finish the cleanup; `done` with
files under `.scient/sources` again starts run `n + 1`. A staging folder that
came with a copied project is dropped by the next move.

**Joins.** A review with other bytes at the destination stays in force; the
incoming version and its snapshot go to
`.scient/library/conflicts/reviews/<reviewId>/<sha12>.json` and `.works.json`.
Equal reviews unite their snapshots, keeping the existing entry where the two
differ (the incoming entry goes to `snapshot-<sha12>.works.json`). A
bibliography copy is replaced only when the root file equals the v1 copy. A
`pins.json` that exists gains the v1 pins it lacks, under its own keys where
the source is already pinned (`joinScientProjectPinsText` keeps every existing
pin's bytes and fields a newer Scient wrote).

**Copies of one project** (`lineage` in `libraryMove.ts`): same content at the
same revision, or the library's history holding the incoming revision, maps
the ID to the library record; incoming history holding the library's current
revision applies the incoming revisions; otherwise the copy is imported under
a new ID (`moved-copy:<instanceId>:<id>`), the instance map sends this
checkout's ID to it, and the pair is marked `divergent-copies` so the
duplicate pass never merges it. A record merged away since an earlier run
maps to its survivor; one in the library trash with the same lineage stays
removed.

**Review conflicts** (`libraryReviewConflicts.ts`): `listScientReviewConflicts`
and `resolveScientReviewConflict` with `keep`, `use-other` or `combine`. The
version not kept goes to `migrations/<instanceId>/reviews/<reviewId>/` first,
written inside the Library lock so a backup holds its review and its work
snapshot together or neither.
Combine unites searches (a search in both keeps its details and the union of
its IDs; differing details are reported), other IDs, duplicates, distinct
pairs, screening and retrieval. A pair marked duplicate in one version and
distinct in the other, or whose duplicate decisions close a cycle once united
(opposite directions, or A→B and B→C in one version with C→A in the other,
which would leave every record of it out of screening), is dropped from both
lists and reported as undecided. A
source whose latest decision differs between the two gets a `cleared` entry
with the note "Decided differently in two copies". The snapshot covering the
whole membership is published and read back before the review. A combine that
leaves something to decide stores its report as `combined.json` in the
review's conflict folder (the conflict listing never offers it) until someone
dismisses it (`dismissScientReviewCombineReport`). `readScientReviewVersions`
summarizes the version in force and each other version for the picker: title,
who changed it last and when, searches, records, decisions in force and the
latest decision's date.

**Differences between two versions** (`scientReviewVersionDifferences`, read
from the two files by `readScientReviewVersionDifferences`): the version in
force (`here`) against one other version, joined by the IDs Combine joins
them by, source IDs and search IDs. A decision row is a record and stage whose
decision in force differs in decision, reason or note, or that only one
version has decided (a decision one version reopened counts); who decided and
when is carried but is not a difference. A search row is a search only one
version has, or one in both whose database, query, date, result count, notes
or set of records differ; each side carries its record count and how many of
them the other side's entry lacks. Two entries the copies logged separately
have different search IDs and are two one-sided rows, as Combine keeps both. A
record row is a record only one version has. Whether the review is deleted
(`deleted`, compared by presence of `deletedAt`), the title, the question, the
exclusion reasons, duplicate marks with distinct pairs, and each record's
latest retrieval outcome are compared whole and named in `alsoDiffering`,
without rows. The answer has the counts of everything and one page of 100
rows from `offset`: decisions that differ, searches, one-sided decisions,
one-sided records; `nextOffset` is null on the last page. Titles come from
the copies of the sources' details saved with each version, the one in force
first, so the list needs neither the Library nor the folder the other version
came from. It is null when either file is missing or does not decode. Nothing
is written.

**Git.** `libraryMoveGitTracked` runs `git ls-files -z -- .scient/sources`
through `GitVcsDriver` before the first cleanup. Tracked files are deleted from
the working tree like any other and left for the person to commit;
`scientLibraryMoveStatusLines` gives "The Library moved out of this project.
Commit the change to stop storing PDFs in git." and the merge line "Merged N
duplicates. K kept different values: Review." for 5e to show.

**Keep this project's sources in its folder** (`moveScientProjectBackIntoProject`; the
organize route and `scient_sources_organize` take `move-back`): finishes a
pending cleanup, then builds the v1 store in a staging folder,
`.scient/library/.restoring/sources`: every run's backup, each pinned record's
later library state as a new v1 revision under the pin's key and project note
with the Library's Zotero base for it under the pin's key, its PDFs, and the
current reviews and bibliography copies over the backup's.
One rename publishes the folder as `.scient/sources`. After that it restores
highlight files that are not there, backs up and removes `pins.json`, and sets
the journal to `moved-back`. Library records stay. It refuses while
`.scient/sources` holds files again.

The staging folder is created first and the journal set to `restoring` second,
so an interrupted move back resumes on the next move back, write or background
pass. With the staging folder present, the build reruns from the start (only
the move back writes there); if `.scient/sources` holds files by then, an older
Scient wrote them, so the staging folder is dropped, the journal returns to
`done` and the ordinary move joins those files. With the staging folder gone,
the store is published, and nothing under `.scient/sources` is written again:
changes made there since are kept. Until the move back finishes, the project
counts as moved.

#### Project packages (FP-1)

`projectPackage.ts`, organize `export-package`, `list-packages` (panel only;
agents list folders themselves), `import-package` and `undo-import`, through
`LibraryProjectPackage.ts`. A package is a new folder: `relativePath` (in the
project, or absolute), or "Scient project package <date>" made in `inFolder`
(absolute) or the project. Before any folder is made the destination is
resolved through links (`canonicalPath`) and refused inside the project's
`.scient`. Export and import share `checkedPackagePath` for people and agents:
canonical paths, including the internal folder itself, are resolved on the
server's environment. Outside paths need no remembered grants or prior panel
action. An existing package cannot be overwritten. The import itself reads only the manifest and files it lists,
and refuses (`package-changed`) any whose real path, links resolved, leaves the
package folder; `organization.json` is read only when listed. The panel
offers a chosen folder only when `window.desktopBridge` is present and the
selected environment is primary (`ProjectPackageMenu.tsx`; the picker starts
beside the project). The web app and remote environments offer **In this
project** and import from the package folders listed at its top level. The
save message says that a package in the project is committed with it.

```text
manifest.json      kind scient-project-package, counts, every file's size and SHA-256, unavailable
README.md          what it holds and how to import it (organize import-package)
project/           pins.json, note-history/, reviews/ (with snapshots), as the project keeps them
sources/<project source ID>.json   the Library record (no personal note or reading state)
pdfs/<sha256>.pdf  annotations/<sha256>.json   exact bytes and the Library's highlight files
organization.json  collections holding these sources and their ancestors, by ID and parent ID
```

Saved searches are personal and stay out. Export resolves every pin and every
ID a live review names in read mode, writes the package hidden and renames it
into place; PDFs or records the Library lacks are listed in `unavailable`.

Import is evidence from another computer and overwrites nothing here. Before
any import effects, it checks every listed path and file against the manifest
(`package-changed`) and decodes the source records. Every attachment it will
read needs a manifest entry with its recorded hash and size and canonical
containment in the package. An unlisted PDF is reported as unavailable without
opening it, even through a linked parent. Containment is checked again at the
PDF read boundary.
The imported candidate retains extended citation details and creator-list
incompleteness from the packaged record; successful transport must not turn a
partial author list into a complete one or discard report numbers and editions.

For each paper, `preparePackagedPdfs` reads, hashes, verifies and copies its
PDFs to private staging before taking the Library lock. The store publishes
their immutable content-addressed blobs (including any fallback copy and
existing-blob verification) outside the hold. Unreferenced blobs can remain
after an interrupted or refused import; ordinary blob cleanup can remove them.
Inside the hold, each prepared attachment rechecks the blob's regular-file
identity, size and modification/change times against the verified staging
result before publishing its reference; a removed or replaced blob fails
that attachment. No PDF byte reads, copies or syncs run under this hold.
`placePackagedSource` keeps the decision and every write on that source
(notices, abstract, PDF references, its instance-map entry) together in one
Library-lock hold. Proposed targets are the same library ID, then a resolution by the
instance map, the same ID or a corroborated identifier (`metadata` resolutions
are refused). Each is checked (`packageTargetHolds`) against current records:
`scientLibraryIdentityProblem` must find nothing and the Library's exclusions
(Not duplicates, undone merges) of the package record's own ID must not keep
the pair apart. A stable ID or a mapping is never proof alone. Without a
holding target, `importScientSource` decides with `incomingSourceId` (the
package record's ID, whose exclusions apply as well as the derived ID's) and
`refusedSourceIds` (targets refused so far, never reused). Under the same
Library hold, the project’s Keep separate decisions seed that refused set,
including their current alias targets, for proposals and intake alike. Once a
target is refused, the source key is made unique to the import. A record
intake reuses is checked by `packageTargetHolds` too; a refusal adds it to the refused set and
intake runs again (at most four times). A title likeness adds a new record.
Every write is conditioned on the revision just decided or written; a `stale`
result stops that source (`failed`, nothing further attached, no mapping)
rather than going on with an unchecked revision. A new record
carries the package's structured abstract and its `verification` and
`editorialStatus` with `carriedAt` (the original `checkedAt` stays). On a
matched record each part joins on its own (`scientPackageCheckJoin`): notices
are unioned and the graver state wins, marked `carriedAt`, whatever this
computer checked before; the package's verification is taken only when this
computer never checked (or only `unchecked`); an abstract is added when the
record has none. The panel's lifecycle line and verification label say "from
another computer's check" for `carriedAt`; with no local editorial status the
incoming one is taken as it is, clear included. Then the package's PDFs it
lacks are attached and the instance map records the project source ID.
Highlight files
join by content (`joinAnnotationFiles`): a branch whose history holds the
other's current version wins; two that changed apart keep this Library's as
current at a new revision and the other's as the history version just before
it, marked `importedAt`. The reader's document read lists such versions of live
annotations that differ from the current one (`alternatives`), and its note
popover offers **Use this version**: a `revert` checked by `expectedRevision`
and addressed by `toRevision` with `toNote` and `toHighlighted`, so two kept
versions at one revision stay separately restorable. Pins and note
histories join in one hold of the pins lock (`joinScientProjectPins`, so a
`pins.json` written meanwhile is joined): histories merge by version (note,
time, kind, actor), this copy's newest stays newest; missing pins are added (a
taken key gets a suffix); a differing note is recorded as a `found` version.
Reviews reconcile decisions and snapshots separately: a missing review is added
with its snapshot; a differing review, or an equal one whose snapshot differs,
is kept under `.scient/library/conflicts/reviews/<reviewId>/` as `<tag>.json`
with its snapshot (the package's single file and shards joined, shards winning,
plus this project's entries for IDs that review names and its snapshot lacks)
published through the review store's own publisher at that place
(`publishScientReviewSnapshotAt`): `<tag>.works.json`, or `<tag>.works/<h>.json`
shards once one file would pass the shard threshold, each within the per-file
limit. An equal review whose snapshot is missing gets it in the package's
layout. `resolveScientReviewConflict` reads both versions' snapshots in either
layout (`readScientReviewSnapshotAt`), publishes the chosen entries joined into
the snapshot in force through the same publisher (nothing it held is dropped,
so a crash before the review file is written loses no entry), and then removes
the kept version's file and shards (`removeScientReviewSnapshotAt`). Tests
lower the threshold through `scientReviewSnapshotLimits`. Each other file is
copied hidden, checked and renamed, decisions last. Collections that hold a paper it brought are
found or made with the ones above them through `placeScientSourceCollections`
(below), so two same-named siblings of the package stay two. Anything that fails is listed in
`failed` and never counted. The managed bibliography is synced after.

Each import writes a receipt, `package-imports/<importId>.json` in the Library
(`projectPackageReceipt.ts`): the records, PDF attachments, highlight files,
pins, review files and collections it added; `added.created`, each created
object as the import's own write left it, taken from that write's result under
its lock and never read back later (a new record's revision after its last
attachment, each added pin's source and note and each note given to a pin
without one from `joinScientProjectPins`'s `written`, each created
collection's `updatedAt`); what it joined (`sourceIds`, `pinKeys`,
`collectionIds`, `evidence` labels and counts); and what failed. `undo-import`
removes only unchanged project additions: pins
(`unpinScientProjectPinIfUnchanged`), notes
(`clearScientProjectPinNoteIfUnchanged`) and collections
(`deleteScientSourceCollection` with `expectedUpdatedAt`), each compared under
its own lock, and only when no other receipt not undone references it.
Library records are never removed by import Undo. All PDFs, highlights, review
files and joined evidence stay. `retainedSourceIds` names imported papers still
live in the Library, following merge aliases and deduplicating survivors;
`kept` names preserved project additions and `left` lists joined evidence.
A receipt without `added.created` keeps everything. A failed step leaves the
receipt available to retry. `list-package-imports`, shared by the panel and
`scient_sources_organize`, lists only this project's receipts, newest first
with the import ID as a tie-breaker. It returns dates, added counts, failures,
Undo availability, retained paper IDs and the complete `kept` and `left` lists,
including after Undo. Receipt files are read independently: `packageImportDiagnostics`
names skipped unreadable files. Live-paper enrichment is best effort and reports
unreadable record or alias files separately, preserving the historical row.
These listing diagnostics do not relax Undo's authoritative receipt and version
checks. Recent changes → Package imports reads that list on every open
and after Undo; Undo rechecks the receipt and each project's addition at apply.
The panel reports the retained paper count and
**Show them** selects My Library with an explicit source-ID filter and a
**Show all** control; other list filters and selections are cleared first.

#### Lock holds, progress and one move per project (5e-1)

**Lock holds.** No single hold of the library lock grows with the number of
PDFs, so other library writers interleave with a long move:

| Hold                                                           | What runs in it                                                                                                 |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Each batch of 200 records                                      | `settleRecord` (records, history, the identity check, diverged imports); aliases are read again per batch       |
| Each batch of 200 trash entries, merge bases, annotation files | exclusive creates; annotation joins                                                                             |
| One                                                            | the instance map write                                                                                          |
| One                                                            | `mergeScientLibraryDuplicates`, collections and saved searches                                                  |
| One                                                            | stage, `prepared`, switch, `committed`                                                                          |
| Move back: one, then one                                       | the records, reviews and bibliography of the rebuilt store; then publish, highlights, `pins.json`, `moved-back` |

Between holds, with only the move lock: PDF and full-text copies (both
directions), verification and backups, and the whole cleanup. A crash between
holds leaves `copying`, which reruns from step 1; the crash point
`after-first-batch` and the test for an edit made in that gap cover it.

**Progress.** `runScientLibraryMove` and the move back take `onProgress`
(`{ phase, done, total }`, phases `sources`, `files`, `verifying`, `merging`,
`switching`, `cleaning-up`, `restoring`; each counts its own items).
`verifying` counts the PDF hashes, the moved records it checks, and the v1
files and highlights it backs up, each once its check or backup has finished,
so the line keeps moving through the backups and never shows done early. Nothing about progress is written to the journal.

**Measured** with `packages/scient-sources/scripts/measureLibraryMove.ts`
(`pnpm run measure:library-move` in that package, Node 26; 5,000 records,
1,250 PDFs with text, one review, five collections; the longest time another
writer waited for the lock): before, 67.5 s total and 67.5 s held; after,
63.4 s total and 1.6 s longest wait (Apple M5 Pro, 18 cores, macOS 26, shared
with other work).

**One move per project in the server** (`LibraryMove.ts`). A process-wide map,
keyed by the project folder's real path, holds the running move or move back
and its latest progress, plus the last failure's reason. A write's lazy move,
the background pass and the move back all join a run that is going instead of
starting another. A write waits up to `ScientLibraryMoveWait` (20 s); past it
the call fails with `ScientLibraryMoveBusyError`, "This project's sources are
still moving into your Library (1,240 of 5,000). Try again shortly.", and the
move goes on. Agent tools return that message; routes fail with the reason
`scient_sources_library_moving`. The background pass and the papers queue
worker wait until the move ends. The move back runs in its own request, as
before, but is registered in the same map.

**Status** (`readLibraryMoveStatus`, route `moveStatus`,
`POST /api/scient/sources/move/status` `{ root }`, read scope; a project
server answers `nothing-to-move`). `ScientSourcesMoveStatus` by `state`:
`nothing-to-move`; `waiting` (a v1 store not moved, or a move interrupted
before it committed); `moving` with `progress`; `done` with `lines`;
`cleanup-pending` with `filesLeft` and `lines`; `restoring` with `progress`
(null when a move back stopped); `moved-back` with `restoredSources` and
`restoredPdfs`; `failed` with `reason`. A running move and a failure come from
memory, the rest from the journal (`readScientLibraryMoveStatus`). `lines` is
`scientLibraryMoveStatusLines`: the merge line, the git line, and "Undo for
bulk edits made before the move was not kept." when the v1 store had
`bulk-edits/` (the journal's `bulkEditUndo`). The organize action
`dismiss-move-summary` hides the lines of the latest run;
`migrations/<instanceId>/summary.json` records the dismissed run, so a later
run has a summary of its own. Agents see the same state as `move` in
`scient_sources_list` results (library mode, while it says something) and
dismiss it with `scient_sources_organize`.

**Review conflicts on the wire.** `systematicReview` carries
`conflictVersions` (when above zero) and `combineReport`.
`systematicReviewConflicts` (read) returns `{ current, versions,
combineReport }`, and with `differencesOf: { conflictId, offset }` also
`differences` (null when they cannot be read), from the same read of the two
files as `currentRevision` and the summaries (`readScientReviewVersions`). `systematicReviewConflict` (operate) takes
`{ root, reviewId, change }`, with `change` `{ action: "resolve", conflictId,
pick }` or `{ action: "dismiss-report" }`. In library mode
`scient_sources_systematic_reviews` lists `conflicts` and `combineReport` on a
review, and with `differencesOf` (a `conflictId` and an optional `offset`)
answers with `differences` in place of the review, or `not-found` when that
version is gone. `scient_sources_systematic_review_update` takes
`resolve-conflict` and `dismiss-combine-report`. These inputs are in the
Library's tool list only; the project list is unchanged.

**The v1 record-change listener** (`startManagedBibliographySync`) skips a
root that is the personal library (`library.json` and no project file).

#### Highlights, the two notes and reading status (5e-2)

**Highlights on library PDFs.** On a moved project in library mode, the
annotation service (`ScientAnnotations.ts`) keeps a PDF's annotations in the
library's `annotations/v1/` when the library holds that PDF's bytes
(`files/sha256/<xx>/<sha256>.pdf`), and in the project's `.scient/annotations/v1`
otherwise. The hash and the library's files decide, never a path. Every caller
goes through this: the reader's routes, the `scient_annotations_*` tools, quote
anchoring (which reads the library's stored text for a library PDF) and the
listing. Reads resolve with `read` and never create the library or start the
move; writes resolve with `write`, so the first one moves an unmoved project
like any other library writer, and a library write holds the library lock. A
write that waits past the move bound fails with `scient_sources_library_moving`
on the route and the move's progress sentence for agents. The listing joins the
project folder's files with the library's files for the PDFs this project's
pins hold. The reader still names a Source PDF by its v1 store path
(`.scient/sources/files/sha256/...`); on a moved project that path reads the
library's copy when the library has those bytes. The move back joins the
library's annotation file for each PDF it restored into the project's file, in
the hold that publishes the restored store; the library keeps its copy. A
project that is not moved behaves as before.

**Notes are Markdown.** The read view renders a note with `ChatMarkdown`
(line breaks kept, raw HTML off). The editor is Lexical with bold and italic
only; `noteMarkdownForEditor` and `noteMarkdownFromEditor` (`SourceNote.tsx`)
escape the note before Lexical reads it and unescape what Lexical writes,
because Lexical escapes `` ` ``, `~`, `_` and `\` in all text on every
change, which would rewrite the rest of a Markdown note at the first edit.

**Two notes.** In library mode a source has the project note (on the pin) and
the person's own note (on the library record). `note` keeps meaning the project
note on every route. The detail adds `projectNote` and, only for a session
holding `orchestration:operate` on this environment, `personalNote`; list and
overview payloads never carry it. `updatePersonalNote`
(`POST /api/scient/sources/personal-note/update`, operate) sets it with the
editor's `expectedNote`, checked under the source-write lock. Without that
field, older callers still use the record revision. The authorization model has no finer notion of the
environment's owner than this grant: every connection holding it can already
change the library. In library mode `scient_sources_note_update` sets the
personal note and `scient_sources_organize` pin sets the project note.

**Reading status on the wire.** Library-mode overview and detail records carry
`readingStatus` and `starred` (a pin's snapshot has neither). The overview takes
`readingStatus` and `starred` filters; `scopes` still counts every source.
`setReadingState` (`POST /api/scient/sources/reading-state`, operate) takes
`{ root, sourceIds, readingStatus?, starred? }` and answers each ID with
`updated`, `unchanged` or `not-found`. Agents filter `scient_sources_list` by
both and set them with `scient_sources_update` (library mode: `metadata`
becomes optional; reading state alone is not checked against the revision).
The library tool list is 112,563 bytes; the project list is unchanged. Project
servers refuse both new routes.

#### The move in the Library panel (5e-3)

**Which server.** A library server marks every overview with
`libraryBackend: true`, also for a project it still serves from the project
folder (not moved yet, moved back, or a failed move), whose overview has no
`scopes`. A project server never sends the key, so its overview is unchanged.
The panel asks `moveStatus` only when the overview carries the mark
(`useLibraryMoveStatus`); a project server's panel sends no status request.

**When the panel asks.** Once when the panel opens, after every Library change
on that environment settles, landed or failed (`runSourcesCommand` notifies
`libraryWrites.ts`; highlight writes go the same way), about once a second
after each answer while the state is `moving` or `restoring`, or while this
panel's own move back is running, and every ten seconds while it is
`waiting`: every project not moved yet reports `waiting` until its first
change or the background pass (two minutes after start), and a change from
this panel asks at once anyway. A read that fails is tried again
every five seconds, so a panel whose first read failed still finds a running
move. Nothing is asked while the panel
is closed, and nothing animates: only the numbers change. When a move or a move
back that the panel saw running ends, the overview is read again, because the
project's store changed.

**The line** (`libraryMoveLine`, `LibraryMoveNotice`) sits above the store
notices, one line. A `done` or `cleanup-pending` summary is the server's lines
plus "Undo history of bulk edits from before the move was not carried over.",
which replaces the server's own bulk-edit line. `moveStatus` carries no
"dismissed" flag, so empty `lines` (dismissed, or a move with nothing to say)
show no summary; `cleanup-pending` still shows its files-left sentence. Dismiss
(organize `dismiss-move-summary`) is offered for a summary, and a failure offers
"Try again" (organize `retry-move`): like every write call it runs the move
before anything else, and answers `moved`, or `not-moved` when the move failed
again; the line then shows the new status. Agents have no tool for it because
any change they make does the same. **Review** opens Possible
duplicates at **Merged**, where each merge explains the values it kept. A write refused with
`scient_sources_library_moving` shows "The Library is still moving. Try again
when it has finished." (`scientSourcesErrorMessage`, and the reader's highlight
toast).

**Recovery** lives in "More Library actions" > "Backup and recovery": "Recover
sources from before the move" calls `restore-pre-move`, and "Keep this
project's sources in its folder", shown only while a move back is possible,
explains the archive and calls `move-back`. A current handoff is saved from
Export ("Save a project package…"); package import is under Import sources.

**Move back** is offered on a `done` or
`cleanup-pending` project to a session holding operate, after a confirmation.
It calls organize `move-back`. A failed answer is not shown as an error when
the status then reads `restoring` or `moved-back`, since the move back runs on
after a lost answer. When no answer came back (a timeout or a failed
connection) and the status does not show the move back, or the status cannot be
read, the panel says the move back could not be confirmed, because the server
may still be waiting for the library's lock. It then asks every five seconds
for two minutes and does not offer Move back again meanwhile. It reports a
failure only when the server answered with one. On a library server, `move-back` on a project already
moved back answers `not-moved` (the route serves that project from its own
folder, where the action used to be refused). The project then stays on its own
store: lazy moves and the background pass skip `moved-back`, and nothing moves
it into the library again.

**Review versions.** A review whose detail has `conflictVersions` shows "This
review has another version from a copy of this project.", which opens a picker
read fresh from `systematicReviewConflicts`: the version in force and each
other version side by side, with "Keep this version", "Use the other" and
"Combine" (`systematicReviewConflict`, its own command and grant). For each
other version the picker then reads the first page of differences
(`differencesOf`) and shows the counts as one sentence above the choices and
the rows below them, in the two-sided layout the Library's join differences
use (`Sides.tsx`; words in `reviewVersionLabels.ts`); "Show more" reads the
next page. Every page, the first included, carries the revision it was read
against; one that differs from the revision the picker holds makes it read
everything again. A version that deleted the review says when in its summary,
and the differences name `deleted`, so a deleted version is never described as
the same as a live one. The choices
are off until the versions and their differences have been read after the
picker opened and after each choice; differences that cannot be read are said
in one sentence and do not block the choice. The picker's read names the version in force by a hash of its file
(`currentRevision`; two versions can share an `updatedAt`), and the pick sends
it back; if another version is in force by then, the server changes nothing and
answers `version-changed`, and the picker says so and reads again. The agent
tool sends no such value. Combine's
report stays on the review, counts first and the lists behind "Details", until
dismissed. After a choice the review and the list are read again; nothing is
patched locally. A read-only session sees the line and both versions, with the
choices disabled and no Dismiss.

The Markdown Library citation popup is constrained to the rich editor pane's
available inline width, including panes narrower than the popup's usual width.
The completed move notice keeps paths, merge results and older Undo limits under
Show locations. Empty Sources text directs people to a project package to carry
PDFs and highlights.

#### The Library in daily use (5e-4)

Everything here depends on the overview's `scopes`, not on `libraryBackend`: a
project the library server still serves from its own folder renders as on the
project backend, plus the move line. With `scopes` absent the details view,
rows, filter menu and bulk bar are unchanged.

**Words.** The interface never says "pin": a source is "In this project", and
the actions are "Add to project" and "Remove from this project". Library-mode
strings live in `LIBRARY_LABELS` (`libraryLabels.ts`), whose test keeps the
word out. Server error text does not reach the panel (routes answer with a
reason code), so the server's own "pin" messages are seen only by agents.

**Two notes.** Details show "Note for this project" (the existing editor, which
edits the pin's note) and "My note" side by side, or one under the other when
the panel is narrow (a container query on the notes). "My note" appears only
when the detail has the `personalNote` key, which a session without operate
never gets. It saves through `updatePersonalNote` with the editor's checked
note base; `stale` is handled like the project note. A source not in this
project has no project note: details show "My note" and "Add to project". Edit
results other than the personal note's own lack `personalNote`; the reducer
keeps the one on screen (`keepPersonalFields`), and when the revision moved the
panel reads the detail again in the background so a later save is not made on
an older note.

The note editor submits the draft with the last note it saw as its checked base.
`scientSourcesHttp.ts` forwards the complete note request, including
`expectedNote`, `noteSession` and `citationKey`, through the generated HTTP client.
Keep mine uses the text shown under Saved elsewhere for one checked write.
Personal and project-owned notes compare that base under the source-write lock,
so an unrelated metadata or PDF revision does not refuse the write. A supplied
base takes precedence over the record revision; absent bases retain revision
checks for older callers. These notes normalize line endings and preserve edge
whitespace in nonempty text; pin notes trim it. A refused outcome or a returned
note that differs under its owning storage normalization stops in conflict,
including a repeated refusal with the same remote text. No automatic retry follows
a refusal. An accepted normalized answer becomes the confirmed draft;
only text typed during a successful request can start another save. Blurring or
unmounting a conflicted editor does not silently choose Keep mine.

**Reading status and star.** Rows show an unread dot and a star; details show
"Mark read" / "Mark unread" and the star; the row menu has the reading change;
the bulk bar has "Mark" with "Mark read", "Mark unread", "Star" and "Remove
star", sent as one `setReadingState` request for every selected ID. A
`not-found` entry is counted in the toast ("1 source is no longer in the
Library."), not shown as a failure. Rows and details take the values from the
route's answer (`readingStateArrived`); nothing waits for a revision, since
reading state changes none. Opening details does not mark a source read. A
session without the command's grant sees the markers and no controls; a pin's
snapshot (`fromSnapshot`) has no reading state, so it shows neither. The filter
menu adds "Unread" and "Starred", applied in the panel over the overview's
records like the other filters and shown in `SourcesActiveFilters`; they live
beside `ScientSourceFilter`, not in it, so saved searches and agent filters do
not carry them.

**This project and All.** In "This project", the row action, the details menu
and the bulk bar offer "Remove from this project" (organize `unpin` by the
project key); the Library keeps the source. In "All", rows not in this project
offer "Add to project" (organize `pin`), as do details and the bulk bar, and
Move to Trash stays there. Details offer Move to Trash in either view, except
for a pin's snapshot, which this library lacks. A move to Trash says in its
toast how many other projects have the source (`alsoPinnedIn` from the removal
result); Undo restores it as before. Add and remove send one organize `change-pins`
request for the whole selection and then read the overview again. An import begun from "All"
(no `pinInstanceId` on the operation) ends with "They are in your Library, not
in this project." and an "Add to project" button for what it brought in; add
by identifier from "All" says the same in its toast.

#### The sources list at Library size (F5)

With Library scopes the list in `ScientSourcesPanel.tsx` is a virtual list
(`SourcesList.tsx`, `@legendapp/list/react`): only the rows near the view are
mounted, so a Library of thousands of sources renders a few dozen rows. The
project backend keeps the shared `ScrollArea` with every row mounted, so it
shows no change before the flip; `SourcesList` takes `virtualized` and the
panel passes it only when the overview has scopes. Each
row (`SourceRow.tsx`) draws its own divider, since mounted rows are positioned
rather than stacked; the university row is the list's header and the full-text
matches its footer. The estimate (`SOURCE_ROW_ESTIMATED_SIZE`, 63 px) is the
shortest row, a one-line title and one line of details, with or without the
star slot; real rows are taller, so the first render never leaves a gap, and
the list then uses the average of the rows it measured.

Data is not paged. The overview still carries every record, and sorting,
grouping and every filter, the reading filter included (`matchesReadingFilter`),
run in the panel over all of them; the virtual list bounds rendering only. A
server-paged list would send the overview's `readingStatus` / `starred` and
keep `scopes` for the counts.

The panel's pieces live beside it: the row menu (`sourceRowMenu.ts`), the
Library's project and reading actions with the snapshot-removal dialog
(`useLibraryProjectActions.tsx`), the import summary with its "in your Library,
not in this project" sentence (`ImportSummary.tsx`), the import review
(`ImportReview.tsx`) and the panel's header and empty states
(`PanelChrome.tsx`). The dialog is the panel's, not a row's, so a row scrolled
out of view and unmounted does not close it. `SourcesList.browser.test.tsx`
renders 3,000 rows over the real `useScientSources` and checks the window, a
star kept against an older overview through the reading overrides, the
snapshot dialog from a row reached by scrolling, and the project backend
keeping every row in the shared scroll area.

#### Bulk edits at Library size (F6)

A bulk tag or type edit reads the store once, not once per source.
`updateScientSourcesMetadata` takes the source-write lock and scans the
records once for the whole batch, and looks up the records an edited source
could duplicate by identifier and title key (`sourceMetadataMatchIndex` in
`duplicates.ts`), then runs `assessSourceMetadataDuplicate` on those only, so
each source gets the outcome `updateScientSourceMetadata` gives it alone. The
Undo receipt is written three times per edit (empty, every planned write,
every finished write) instead of twice per source; Undo writes it twice. Both
backends use the same path. What is left per source is two durable writes,
the record and its history revision, each with `fsync` (F_FULLFSYNC on macOS,
about 4 ms); running them concurrently gained 1.26x at best on an M5 Pro, so
they stay serial.

Add to project and Remove from this project send organize `change-pins`
requests of up to 2,000 changes (the route takes 20,000) and get one answer per change in
`pinChanges`, in order: `pinned`, `existing`, `unpinned`, `not-pinned`,
`not-found` or `refused`. `changeScientProjectPins` reads and writes
`pins.json` once and the route syncs the bibliography once; a refusal's
reason stays on the server, as a failed request's does.

Bulk Trash still sends one removal per source; the list is read again once
after the last instead of after each. One request for it would need a
one-request restore as well: Undo restores each source by its own request,
and each restore scans the store for a duplicate.

`pnpm run measure:bulk-edits` in `packages/scient-sources` times a bulk tag,
its Undo, and pinning and unpinning, on a synthetic store; `--part 100` sends
the edit in parts as the panel does and undoes them newest first.

#### Bulk edits above one request (F6b)

One bulk edit or collection change takes at most
`SCIENT_SOURCES_BULK_SOURCE_LIMIT` (500) sources, the cap the agent tool shares.
A larger selection in the bar is sent in parts by `apps/web` `bulkParts.ts`;
500 or fewer is still one request with the same toasts.

- **Tag, type and collection edits** go in parts of 100, one after another. A
  part took at most 2.4 s at 20,000 records on a quiet M5 Pro and its Undo
  1.3 s (the scale gate's numbers through the library route are below), so each stays under a third of
  the 15 s organize timeout at twice that on a loaded Mac. The bulk route's
  own client timeout is 120 s. Each part is its own bulk edit with its own
  receipt, so the store keeps the latest 250 receipts, enough for
  a 20,000-source edit and 50 others.
- **While it runs** a line under the bar reads "Changing 400 of 1,200 sources"
  with **Stop**, which takes effect once the part in flight is answered. Undo
  of a multi-part edit shows "Undoing … sources" the same way, without Stop.
  The naming dialog of New tag and New collection closes as the parts start,
  so Stop is never behind it; 500 or fewer keeps it open until answered.
  Narrower than one row of actions (a 30rem container), the actions take a
  line of their own so the count and Done selecting stay visible.
- **At the end** one toast gives the sum of `undo.sourceCount` over the parts
  and one Undo that undoes the parts newest first. The per-source problems of
  the answered parts (`bulkResultSummary`) are in that same toast, and Undo's
  failures and conflicts are summed with the one-request words. **Try again**
  after an Undo repeats only the parts with a failed entry or no answer. A
  repeated part that answers "already undone" was undone by the request whose
  answer was lost and is counted as undone. Any other part whose record is
  gone or was undone elsewhere is counted as not undone, with the server's
  reason.
- **A part that fails** ends the run: the toast says how many changed and how
  many other sources were not. **A part with no answer** (`isLostAnswerError`)
  ends it too and is counted as neither: the toast says its outcome is
  unknown. If the request reached the server its receipt exists there, but
  the client has no batch ID for it and no route lists receipts, so the one
  Undo does not cover it. The overview is read once at the end in every case,
  and the selection stays.
- **One at a time.** While a change in parts runs, another bulk edit, organize
  action or toast Undo is refused with "Another change is still running", and
  a refused toast stays open. The progress line and Stop show only in the
  project the run was started in.
- **New collection from a selection** over 500 sends `create-collection` with
  the first 500, then `add-to-collection` in parts of 500 (about 0.45 s each
  at 20,000 records). It has no Undo, as before; a run that does not finish
  says which sources were not added.

The other selection-sized requests: reading state and export take up to 20,000
IDs in one request and are refused above that, with an error and nothing
reported done; `change-pins` goes in requests of 2,000 changes (one request
of 19,000 took 36 s on a Windows runner, past the 15 s timeout; see the scale
gate below); Trash and its Undo go one source per request; Zotero send and refresh
from the panel name one source or none; Empty Trash names none; a systematic
review adds a selection in parts of 500.

#### Possible duplicates and merges (5f)

The Library panel's "More" menu offers **Possible duplicates** on a personal
Library (only when the overview has `scopes`). It opens a full-panel view, as
Systematic reviews does, with two sections: the possible pairs and **Merged**.

- **The read** is its own endpoint, `scientSources.duplicates`
  (`LibrarySourcesRoutes.ts` `libraryDuplicates`, engine
  `readScientLibraryDuplicates`). It lists the live records once, runs
  `assessScientLibraryDuplicates` with the stored distinct pairs and reports
  only `possibleDuplicates`. It never merges, never settles an interrupted
  merge and takes no lock; `mergeScientLibraryDuplicates` stays on the move's
  path only. Each pair carries both sides as overview rows plus
  `otherProjects` (other checkouts on this computer that use it, by their
  title in the server's project list or else their folder name; one pin
  resolution per checkout) and `keptByDefault`, the design's survivor rule. The default side comes first; a strong match that was
  not merged carries its `reason`. A project server refuses the read.
- **Pages.** The engine pages both lists before any route or tool cuts them:
  pairs in the assessment's order, merges newest first with the merge ID
  breaking ties. A page is at most 200 pairs and 100 merges for the screen
  (`pairOffset`, `mergeOffset`), with `pairsTotal` and `mergesTotal` counting
  all. Every answer carries `revision`, a hash of both whole lists; a request
  that names another revision gets both lists from offset 0 and
  `restarted: true`, so a list that changed between pages (a merge, an Undo,
  Not duplicates) is never skipped through. The screen's **Show more** asks
  for the next page under the revision it holds and appends it, or replaces
  the shown page on a restart ("The list changed, so it starts again from the
  top."). A change the view makes reads the first page again.
- **Every receipt, read-only.** With `merges: "all"` (the Merged tab's
  **All**; the agent's `allMerges: true`) the merge list holds every receipt,
  undone and no longer undoable ones too, each with `undo` (`available`,
  `undone`, `kept-source-gone`, `merged-source-gone`) and `merged` null once
  the trash was emptied; it pages, counts and restarts like the undoable list.
  Rows that cannot be undone say why and have no Undo. `damagedReceipts`
  (merge ID, legible source IDs) is sent whenever a receipt cannot be read,
  and the view says so above both lists.
- **Merges Undo can still reverse** come from `merges/*.json` with state
  `done` by Undo's own rule: the merged-away source is in the trash under that
  merge, or live again after an Undo that stopped halfway (Undo finishes it).
  All are checked before the list is cut, newest first, at most 100, with
  `mergesTotal` counting them all; this reads one trash entry per done merge.
  `requested` is false for the move's automatic merges. `keptSourceId` is the
  source the merge kept; `kept` is its row, or null when it was merged again
  or removed, and Undo then answers `survivor-missing`. `merged` is the
  merged-away source's summary and `differences` each work field the two
  differed in, kept or filled in, with the kept one's value before the merge
  and the other's as text (null for none), from the merge file's `conflicts`
  and `changes`. The file records identifiers and PDFs only as added, so those
  two fields come named, without values. A Merged row tells two copies apart: each side's authors,
  journal and identifiers, for one title "Their authors and volume differed.",
  and one line per field with both values, "Volume: none (kept), 12 (merged
  away)". The
  agent's duplicates list keeps `keptDifferent` only; its receipt by ID has the
  `differences` too.
- **Cost at 20,000 records** (M5 Pro, Node 26, load 2): the assessment alone
  46 ms, the whole read 57 ms warm and 1.2 s cold (the cold part is the
  record listing the overview pays too). With the group check and the merge
  files read for Undo exclusions (the scale library, 20,029 records, 71
  merges, 429 pairs; Node 24.19, load 8 to 10): the assessment 99 ms, the read
  123 ms warm and 1.1 s cold. The assessment is not on the overview path; the
  view asks when it opens, after each change it makes and for each Show more.
- **Not duplicates** is `mark-distinct` on organize and its Undo
  `clear-distinct` (engine `markScientLibrarySourcesDistinct` /
  `clearScientLibrarySourcesDistinct`, `distinct-pairs.json`). Both sources
  must be live in the Library, or `mark-distinct` answers `not-found` as merge
  does (route and agent tool; the engine itself does not check). A project
  server refuses both like pins and merges (`isLibraryOrganizeAction`).
- **The view's changes** (Merge with the chosen side as `survivorId`, Undo,
  Not duplicates and its Undo) all go through `useSourcesOrganize`'s
  `organize`, one request per pair, so they are refused while a change in
  parts runs and then change nothing: the pair and its choice stay. Each side
  of a pair is a radio "Keep this one" (the suggested side chosen first);
  **Merge** merges at once, with no confirmation, and the toast's Undo is the
  way back. Toast
  actions are wrapped in `whenFree`, which also refuses while any other request
  of the hook is in flight, so a merge's Undo from its toast and its Merged row
  cannot both be sent. A successful change reads the overview again, and moves
  the hook's `changes` count, which the view reads again on; a toast's action
  from a view closed since therefore still updates the view open now. A merged-away source
  leaves the selection; an open detail of it closes because its row left the
  overview. Reading overrides are keyed by source ID and dropped by the next
  overview, so one held for the merged-away source neither shows on the kept
  source nor returns after Undo.
- **The move's line** "… kept different values: Review." gets a **Review**
  button that opens the view at Merged; the phrase is
  `SCIENT_LIBRARY_MERGES_TO_REVIEW`, shared by the line and the button.
- **Agents**: `scient_sources_list` with `duplicates: true` (library mode)
  returns a page of 25 pairs (`offset`, answered `nextOffset`) and 10 undoable
  merges (`mergeOffset`, answered `duplicates.nextMergeOffset`), both totals
  and `duplicates.revision` to pass back (each merge's `survivorId` is
  `keptSourceId`). With `mergeId` it returns `mergeReceipt`: that merge as the
  Merged list shows it (`differences` with both values), also once undone or
  no longer undoable, and `undo` (`available`, `undone`, `kept-source-gone`,
  `merged-source-gone`; engine `readScientLibraryMergeReceipt`). It reads
  only; `undo-merge` checks again under the lock. `allMerges: true` lists
  every receipt, each merge carries `undo`, and `damagedReceipts` comes when
  one cannot be read. Project mode refuses both. `scient_sources_organize` takes `mark-distinct` and
  `clear-distinct` with two source IDs. The library tool list grew from
  112,563 to 112,832 bytes, then to 113,035 with paging and the receipt. `LIBRARY_ORGANIZE_ACTION_PARITY` maps every
  Library-only organize action to the tool's action(s), and its test checks
  the tool's schema names them.
- Not built: merging two sources the assessment did not pair.

#### The scale gate at 20,000 records (M3)

**The test library.** `pnpm run generate:scale-library` in
`packages/scient-sources` (`scripts/scaleLibrary.ts`) writes it from a seed
(default 20261112): 20,000 live version 2 records with 1,200 to 1,800
character abstracts (60% of articles also structured), up to 14 authors, DOIs
on most, PMIDs, arXiv IDs and ISBNs on some, none on about 10%, tags and
reading state; PDFs and extracted text for 5,000, highlights on 1,000; 300
collections, 240 of them nested; five saved searches; 60 same-DOI copies the
merge pass merges and 40 requested merges, leaving 400 possible pairs; three
registered checkouts pinning 5,000, 3,000 and 1,000 sources; and one review of
10,000 records with 2,000 screened, whose snapshot (37 MB) shards. `--move`
adds a version 1 project of 20,100 records (5,000 PDFs with text, 1,000
highlight files, 50 collections, a 10,000-record review, 100 DOI copies) to
move into an empty Library. The Library is 31,689 files and 311 MB. Record,
PDF, text, highlight and collection bytes depend only on the seed: the
records' digest was the same on all five machines. IDs and times the store
assigns itself are not.

**The measurement.** `pnpm run measure:sources-scale` in `apps/server`
(`scripts/measureSourcesScale.ts`) writes the library once, then runs each
measure in a fresh Node process through the Library route functions the HTTP
layer calls, with the store a project already in the Library resolves to.
The first call in the process is "first" (the OS file cache may be warm);
then five more give "warm". The list's wire cost is the contract schema's
encode on the server and parse and decode on the client. Each process
records its peak RSS and heap and its event-loop delay
(`monitorEventLoopDelay`, the 10 ms interval taken off). Bulk edits go in the
panel's parts of 100 and undo newest first; `change-pins` goes both as one
request and in the panel's requests of 2,000; the move runs with another
library writer taking the lock throughout, and `move-interrupt` kills the
move with SIGKILL halfway through its file copies, then resumes it in a new
process. `--heap-mib N` caps V8's heap. Raw JSON per round is in the Sources
roadmap's `gate/scale/` folder.

**Results** (median of three rounds; Node 26.12.1; a first call is in a
fresh process). Apple Silicon is the M5 Pro (18 cores, 48 GB, shared, load 4
to 5); the CI runners are GitHub-hosted: `macos-15` (virtual M1, 3 cores,
7 GB, load 10 to 24), `macos-15-intel` (Core i7-8700B, 4 cores, 14 GB, load
7 to 12), `windows-2025` and `ubuntu-24.04` (AMD EPYC 7763, 4 cores, 16 GB).
`change-pins` is from a second run after the read fix. Gate: the list under
1 s, a filter under 200 ms, a bulk tag of 1,000 under 3 s (read as progress at
once, about 11 ms per source), a part under 5 s.

| Measure                                                          | M5 Pro      | macos-15    | macos-15-intel | windows-2025 | ubuntu-24.04 |
| ---------------------------------------------------------------- | ----------- | ----------- | -------------- | ------------ | ------------ |
| Library list, first call (s)                                     | 1.03        | 3.06        | 6.62           | 3.53         | 2.23         |
| Library list, warm (s)                                           | 0.15        | 0.49        | 0.74           | 0.48         | 0.41         |
| … encode, parse and decode of 26.6 MB (s)                        | 0.23        | 0.73        | 1.47           | 0.67         | 0.75         |
| Slowest filter or sort (ms)                                      | 36          | 134         | 119            | 66           | 66           |
| Bulk tag of 1,000: first progress (s)                            | 1.62        | 2.45        | 3.43           | 3.89         | 2.30         |
| Bulk tag of 1,000: total (s)                                     | 12.2        | 14.3        | 25.0           | 18.2         | 10.5         |
| Its Undo through the route (s)                                   | 11.7        | 12.6        | 25.1           | 15.5         | 9.1          |
| Type change of 1,000: median part (s)                            | 2.42        | 4.05        | 5.53           | 4.69         | 3.37         |
| Duplicates read, first / warm (s)                                | 0.65 / 0.18 | 2.18 / 0.52 | 2.70 / 0.57    | 3.57 / 0.45  | 2.23 / 0.40  |
| Review of 10,000, open and screening, after the reviews list (s) | 0.21        | 0.76        | 0.66           | 0.52         | 0.51         |
| The move (min)                                                   | 5.4         | 4.7         | 8.8            | 3.5          | 2.2          |
| Move: longest time without progress (s)                          | 5.50        | 8.29        | 16.0           | 10.6         | 5.39         |
| Move: event-loop delay p99 / max (ms)                            | 1.6 / 99    | 13 / 370    | 5.2 / 544      | 24 / 346     | 4.2 / 318    |
| change-pins, 2,000 per request: slowest (s)                      | 0.73        | 2.44        | 5.84           | 4.59         | 2.33         |

**Changed by the scale gate:**

- The record index stats and reads 32 files at a time (above).
- A tag-only bulk Undo refreshes nothing, and each review snapshot is loaded
  once per refresh (Pins and project keys, above).
- `changeScientProjectPins` looks pins up by source ID, resolved ID and key
  instead of scanning them per change, and `pins.json` may be 64 MiB.
- `resolveLibrarySourceIds` reads records 32 at a time.
- The panel sends `change-pins` in requests of 2,000.
- The move's `verifying` count covers the records and files it backs up.
- The list sorts with one `Intl.Collator`.

**Memory.** With V8's heap capped at 1 GiB (`--heap-mib 1024`) every heavy
measure finished on all five machines, at the same speed on four (the Intel
runner's single capped round was slower, at load 7 to 12); the highest peak
RSS was 1.05 GB for the move, 0.27 GB of which is the modules the measuring
process loads before it starts.
Uncapped, the heap reaches 1.0 to 1.4 GB during a review open, a type
change or 19,000 pin changes (up to 1.66 GiB RSS) because collection waits
while memory is free. The proposed bound at
20,000 records: the Sources work runs within a 1 GiB heap and adds at most
1 GiB of RSS to the server.

**Still open:**

- The Library list's first call after the server starts read and decoded
  every record (0.7 to 1.0 s on the M5 Pro, 2.2 to 6.6 s on the runners); a
  Library of 3,000 records or more now builds its index at start (Derived
  record index, above). Warm, the server answers in 0.15 to 0.74 s, but the answer is 26.6 MB for
  20,000 rows (creators 6.8 MB, collection membership 4.2 MB, `origin`
  2.1 MB, diagnostics 1.5 MB), which costs another 0.23 s (M5 Pro) to 0.67 to
  1.47 s (runners) to encode, parse and decode.
- A bulk tag moves its progress line after the first part (1.6 to 3.9 s) and
  costs 10.5 to 25 ms per source. A type change's part costs 2.4 to 5.5 s at
  the median because each part refreshes this project's 10,000-record review
  snapshot and bibliography.
- The move takes 2.2 to 8.8 minutes for 20,000 sources; most of it is the
  durable record writes and the backups. Its longest silence is the start,
  reading the v1 store before the first count (up to 16 s on the Intel
  runner).
- One `change-pins` request of 19,000 still takes 8 to 32 s on the runners
  (it took 13 to 36 s before the read fix); the panel no longer sends one.

## Source truth and provenance

The persisted record has a first-class Scient source type and normalized
bibliographic fields. The original Zotero library ID, item key, item version,
and raw item type remain external provenance. Field provenance is recorded only
for values actually supplied by Zotero.

Abstracts use one provider-neutral representation: canonical plain text plus
optional titled sections derived only from explicit source markup, never
Zotero HTML, JATS XML, or provider presentation markup. The plain text remains
the searchable, editable, citation-compatible value; the sections preserve
structured-abstract meaning for presentation without guessing that a short
line is a heading. Every adapter, metadata edit, and final store write passes
through the same normalizer, so future source systems cannot accidentally
persist provider markup. Older records are normalized when read for
presentation without being silently rewritten; an explicit metadata edit
stores the canonical value in a new revision. A leading provider wrapper named
`Abstract` is discarded while its paragraphs are preserved, leaving only the
actual structured headings in the canonical document.
Provider HTML may place section bodies as bare text siblings after explicit
headings rather than inside paragraph elements. The boundary parser preserves
that text across inline markup and associates it with the preceding heading.
A legacy structured abstract containing headings but no body paragraphs is
treated as absent rather than displaying an invented heading-only summary.

Direct PDF intake uses an immutable per-upload candidate key while keeping the
content SHA-256 as the duplicate and storage identity. This prevents two
simultaneous reviews of the same bytes from overwriting each other's staged
metadata. It normalizes scalar and array-valued XMP fields independently, so a
malformed optional field cannot discard already readable metadata or prevent
first-page identifier extraction. It reads bounded document metadata and text
from at most the first two pages. Its identity evidence is the arXiv stamp on
page 1 (`arxivStamp` over page 1's vertical text only, `isVertical` on each
text item's matrix: `arXiv:<id>vN` followed by `[category]` or a date, the line
arXiv prints turned up the left margin; a stamp quoted in the body is
horizontal, a cited ID has neither; two different stamps name none; the
version is kept on the identifier, so two versions stay apart by the existing
arXiv-version rule, while the lookup asks arXiv for the deposit), else a
single unambiguous DOI (with its shorter spellings from `doiCandidates`) or an
explicitly labelled PMID. With a stamp, DOIs and PMIDs in the text are not
used. `withRegistryRecord` looks the evidence up through
`resolveSourceIdentifier`, the resolver every intake uses, and applies the
first record found with `applyResolvedSourceMetadata`; a DOI answer is taken
only when the registry's record names the DOI asked, and the registry's DOI
replaces the spelling read from text. The shared resolver keeps an unknown CSL
type's name as `customType`. `refreshExistingSourceCandidate` uses the
same path with the PDF's evidence first, then the record's own DOI, PMID and
arXiv ID, and takes the refresh's injected lookup, so a refresh and the check
that follows it agree. A file-name title (`SCIENT_SOURCE_FILE_NAME_TITLE`
provenance) counts as no title for identity (`scientLibraryIdentityFacts`) and
as a missing title in `sourceMetadataDiagnostics`. The embedded date counts as the
publication date only from XMP `prism:coverDate` or `prism:publicationDate`;
the document-info `CreationDate` and Dublin Core `dc:date` describe the file
and are ignored. Records imported before this keep their stored date.

After a Zotero or local-PDF adapter has built its candidate, a shared
provider-neutral enrichment seam may fill a missing abstract using only that
candidate's exact DOI or PMID. The bounded resolver prefers NCBI EFetch for a
PMID, then Crossref `/works/{doi}`, with Europe PMC as an exact-identifier
fallback. Resolvers run in authority order and stop after the first verified
match; one shared deadline bounds the whole optional enrichment step instead
of waiting for every service. An abstract already supplied by Zotero, DOI
metadata, or a researcher is never replaced. Retrieved abstracts retain their
service, exact identifier, source field, and retrieval time in field
provenance.

Registry lookups read the user's research keys from Accounts through
`researchKeys.ts`: the API-key row whose sites match the service (OpenAlex,
Semantic Scholar, NCBI, Google Books at `www.googleapis.com`, and the Unpaywall
email), skipping a row set to Off. Tools take the resolver through
`keyedIdentifierLookup` and the batch lookups (identifier add, cite, reference
check) through `keyedBatchLookup`, which pass the keys as `Redacted` values; the
Effect HTTP client gets them as `Redacted` URL parameters so spans show them
redacted. Work outside a tool call reads the keys again at each use through
`researchKeysReader`, captured when the Sources HTTP layer starts: the
Library's add, refresh and save-page routes, and the background category pass
(`readSourceCategoryKeysFrom`), whose OpenAlex topics request sends `api_key`.
Google Books gets the key as `key`; when Google refuses the key (400 or 403)
the request is repeated once without it. Paper downloads send the OpenAlex key
and ask Unpaywall only when OpenAlex has no free copy. The Library's registry
contact email goes to OpenAlex as `mailto` and to Unpaywall when no Unpaywall
email is saved.

All NCBI E-utilities requests share one serialized, interval-limited lane.
The lane remains owned until the active network request settles and releases
in `finally`, preventing overlapping requests and avoiding a dead lane after a
failure.

Every registry request goes through `metadataHttp.ts`, which sends the
versioned `METADATA_USER_AGENT`. The Library setting
`scientSources.registryContactEmail` (Settings ▸ Documents) is followed by
`RegistryContact.layer`; when it holds an address, requests to
`api.crossref.org` and `api.openalex.org` (including redirect hops, such as
doi.org to Crossref) carry it as the `mailto` parameter and in the
User-Agent. No other host receives it, and an empty or malformed value sends
nothing. Adapters that pass the address another way (Unpaywall's `email`)
read `registryContactEmail()`; none keeps its own setting.

All metadata responses are HTTPS-only, size-bounded, and schema-decoded, and
each request has an idle timer and one 30 s budget across its redirects (the
citation-style catalogue 2 minutes). Only the exact identifier leaves the project environment; the
PDF never does. Resolution failure is a normal offline fallback, not an import
failure. No visible-PDF abstract extraction, OCR, fuzzy bibliographic search,
or model inference is part of this slice because those paths need separate
identity and evidence safeguards before they can be trusted.

Generic embedded PDF Subject and Dublin Core description values may help locate
an exact DOI or PMID, but they are not treated as scholarly abstracts. Those
fields commonly contain citation strings or arbitrary publisher descriptions.
Scient stores an abstract only when an abstract-bearing source such as Zotero,
PubMed, Crossref, Europe PMC, or DOI metadata supplies one; absence is
preferable to presenting the wrong field as scientific content.

Researchers may correct canonical bibliographic metadata without changing the
source ID, project ID, external Zotero references, imported files, content
hashes, or import evidence. Each successful edit requires the revision the
researcher opened, increments the record revision exactly once, preserves the
previous record in immutable history, and atomically replaces the current
record. A normalized no-op does not create another revision and may safely
acknowledge a retry whose first response was lost. Changed fields receive
provenance naming their writer (`user`, or `agent` for edits through the
Sources toolkit); provenance for unchanged fields is preserved. Metadata, note
and attachment writes also record the writer as the record's `updatedBy`, and
an edit that changes identifiers drops the record's identifier verification.
The stable source-type enum remains deliberately small; records classified as
`other` may carry an optional researcher-defined label without widening the
transport or citation type systems for every new scholarly genre.

Metadata edits re-run exact-identifier and possible title/creator/year duplicate
checks against the other project records. Exact identifier conflicts cannot be
overridden. A possible metadata match requires an explicit per-save decision.
Concurrent edits are serialized by canonical project root within the owning
environment server; an edit based on an older revision returns the current
record as stale instead of overwriting it.

Each source may also carry one optional project-owned note. The note is stored
on the canonical record, not in Zotero or a UI-only sidecar, and follows the
same atomic revision/history rules as metadata. The details surface exposes an
anchored quick editor and one directly editable note below the reference; both
share one autosave state and retain the local draft when another writer changes
the note first. Notes are plain Markdown text with only lightweight bold and
italic controls in this slice. Their text direction is resolved by the browser
from the note itself, so Hebrew, Arabic, English, and mixed research notes do
not inherit an unrelated application direction.

Provider agents use the same canonical store through a bounded ten-tool
Sources MCP toolkit:

- `scient_sources_list` and `scient_sources_get` are bounded, read-only views;
- `scient_sources_note_update` and `scient_sources_update` use optimistic
  revision safety for notes and canonical metadata;
- `scient_sources_add` creates an idempotent source from supplied metadata or a
  project-relative PDF after checking its identifier (below);
- `scient_sources_attach_pdf` and `scient_sources_detach_pdf` change canonical
  attachments without exposing host paths; and
- `scient_sources_remove` moves a source to the trash through the same
  revisioned removal path as the UI, `scient_sources_list` with `inTrash`
  lists the trash, and `permanent` deletes a trashed source for good;
- `scient_sources_restore` puts a trashed source back; and
- `scient_sources_revert` makes a kept revision current again; and
- `scient_sources_check` checks a source's DOI or PMID with its registry again
  and records the verification and editorial status (below). With `refresh`
  it first does what **Refresh metadata** does, through the same
  `refreshAndCheckSourceMetadata` call credited to the agent: metadata from the
  saved identifier, or from the PDF when there is none, then the check,
  and it reports `changedFields`.
  `scient_sources_get` returns the kept revisions with who saved each and which
  fields changed.

Paper downloads reach the store through `paperIntake.ts`. By default, `scient_paper_get`
and each item in `scient_papers_queue` save the PDF in `papers/` and file it in the
Library. A `sourceId` targets an existing record. Set `addToLibrary: false` for a file
only, even with a `sourceId`. Without `sources:write`, Scient saves only the file
and tells the agent when it could not file a requested paper.
From a client connection, `accounts.papers.getForSource` and an
`accounts.papers.request` with any `source` or `library` paper need
`orchestration:operate` on top of `settings:write`, the same grant as the other
Library changes (`scientPaperRequestScopes`, shared by the client command check
and the server's RPC authorization); a request that only saves PDFs needs
`settings:write` alone.
Once the queue has saved the PDF, the intake attaches it to the source the
shared identity assessment takes the paper for (see the merge engine's intake
rule), rechecked under the store lock, at that source's current revision, or
creates a source through the same resolver as an agent add (`origin.intake: "paper"`, credited to
the agent, or to the user for their own queue). Its candidate holds only the
asked identifier. OpenAlex supplies fallback title and year. A complete
numeric page range for the same DOI can fill missing pages or extend a matching
first page if the titles agree. A registry article number takes precedence.
The range retains its OpenAlex provenance. The DOI in the PDF's own text
is ignored, since it can be a cited work. A not-found DOI adds nothing, and a possible
metadata match is reported for the agent to decide. Each downloaded attachment
records `retrieval`: the route (`open-access`, `publisher`, `university`,
`library`) and the version (`published`, `accepted`, `preprint`, or `unknown`
when the repository did not say). A copy already in `papers/` records none.

Before an agent add writes anything, the server checks the source's DOI at
doi.org (CSL-JSON), or failing that its PMID through PubMed esummary on the
shared NCBI request lane, within a 6.5-second deadline. If DOI metadata is
unavailable or an article lacks authors or a journal, the resolver can ask
Crossref directly within that budget. The returned DOI must match. Filling
gaps in a titled record also requires matching titles. Registry group names
are retained as literal authors and an article number can stand in for
missing pages. A reference check leaves a cited page range intact when the
registry only has an article number. Direct Crossref fields carry their
Works field names and origin. Metadata requests to Crossref share a serial
queue across DOI redirects, direct lookups and abstract enrichment.
A usable partial record survives the deadline. A different returned DOI
alone cannot establish an alias, so it never changes the source. A DOI that doi.org
itself reports as unregistered, or a PMID PubMed has no summary for, returns
`identifier-not-found`; a registered work whose title does not match the
title the agent supplied returns `identifier-mismatch` with the registry's title, first
three creators, year and container. Neither writes a record. A confirmed
identifier makes the registry's bibliographic fields authoritative, with `doi`
or `pubmed` field provenance carrying the identifier and retrieval time, and
stores verification `verified`. A CSL title is read as plain text: Crossref
passes on the inline markup (`<i>`, `<sub>`, MathML) and line breaks of the
deposited XML, and Library titles are plain text. An unreachable or unusable registry adds
supplied citation fields as given with `unchecked`; identifiers alone return
`unavailable` when no catalogue record is available. A source without a DOI, PMID, arXiv ID or ISBN
is `unverified`. An exact duplicate is reported without a lookup, and optional
abstract enrichment runs after the check. The same add path serves a person
adding by identifier (actor `user`), with the same refusals and states.

A found identifier also records `editorialStatus`: the retraction, withdrawal,
expression-of-concern and correction notices the registry reported, and the
most serious one as `state` (`none` when it reported none; absent when never
checked). For DOIs these come from the `updated-by` entries in the same
doi.org CSL-JSON response, which Crossref fills from publisher updates and
Retraction Watch; for PMIDs, from PubMed's `Retracted Publication` type.
Unrecognized or malformed entries are skipped without losing the metadata.

`checkSourceIdentifier` (the `scient_sources_check` tool, and the end of every
metadata refresh) re-resolves a source's identifier without touching its
metadata: found and matching the stored title is `verified` with fresh
editorial status; not found, or found with a different title, is `unverified`
with `problem` `not-found` or `mismatch` and no editorial status; an
unreachable registry keeps an earlier verdict for the same identifier and
otherwise records `unchecked`. A check that changes nothing but timestamps
writes no revision; otherwise it writes one credited to the actor. Editing a
source's identifiers clears both verification and editorial status, since
they vouched only for the old identifiers; reverting restores the ones saved
with the reverted identifiers.

arXiv IDs and ISBNs are registry schemes too, checked after DOI and PMID, each
in its own file registered in the resolver's scheme table
(`IDENTIFIER_SCHEMES`). An arXiv ID is looked up through the arXiv API
(`export.arxiv.org/api/query`, up to 50 IDs per `id_list` request, one request
every three seconds as arXiv asks); an ID missing from the feed does not exist.
Its record is a `preprint` with publisher `arXiv`, and the published version's
DOI from `arxiv:doi` joins its identifiers. Version suffixes (`v2`) are not
part of the identity. An old-style ID written with its subject class
(`math.DG/0211159`) is asked for without it (`math/0211159`): the API returns an
empty feed for the longer form. An ISBN must have a valid check digit and is stored as
ISBN-13. Open Library answers first (several ISBNs per request); an entry
without authors is not accepted, since the openly edited catalogue holds spam
listings under real ISBNs, and Google Books is asked instead, counting only a
volume that lists the same ISBN. A name Open Library lists twice (one person
under two author records) is kept once; its list can also include an edition's
translators, which the API does not mark. Not found needs both catalogues to say so;
otherwise the ISBN is unavailable. Field provenance names `arxiv`,
`open-library` or `google-books`. None of these requests carries the contact
email.

`resolveSourceIdentifierBatch` resolves many identifiers, each as its own work,
grouping them per registry: arXiv and Open Library answer many per request, DOI
and PMID lookups run four at a time so none waits out its deadline in the NCBI
lane, and each request has the 6.5-second deadline. At the deadline an ISBN
group keeps the books already found and starts no more Google Books requests;
only the ISBNs still waiting are unavailable. `SourceIdentifierAdd.ts`
uses it for adds by identifier: `scient_sources_add` with `identifierList` (up
to 50 entries in any common spelling, outcome `batch` with one result per
entry) and the user's **Add by identifier** (`POST
/api/scient/sources/identifiers/add`). Text is read by `detectSourceIdentifier`
and `parseSourceIdentifierList` in `packages/scient-sources`; a comma or
semicolon splits a list even without a space when a DOI, link or scheme prefix
follows it, and otherwise stays part of an old DOI. An identifier
already in the Library (a work-level identifier, or the ISBN of an existing
book) is reported as a duplicate without a lookup. Only a found identifier is
added, verified and credited to its actor; not found, unavailable and
unrecognized entries add nothing, since an entry has no other metadata to keep.

Agents with `sources:read` in a verified project get a short `## Scient Library`
awareness block naming the list, search, add and bibliography tools and asking
them to start literature work there before web search; `scient_sources_list`
returns the Library's size as `total`.

Connector results reach the Library as identifiers, not copied metadata. The
resolver also takes an OpenAlex work ID (`openalex`, `W…`) and a Semantic
Scholar paper ID (`s2`, a 40-character paper ID or `CorpusId:N`), tried after
every registry scheme. `ConnectorIdentifierLookup.ts` reads the catalogue entry
(OpenAlex at 10 requests a second, Semantic Scholar at one), follows its DOI,
then PMID, then arXiv ID through the ordinary scheme lookups, and keeps the
catalogue ID among the record's identifiers (both Semantic Scholar IDs, paper ID
and `CorpusId`, when it gives them). A registry that does not have the
identifier the catalogue names refuses the work like any other add
(`identifier-not-found`, naming that identifier in `named`). A registry that
cannot be reached returns unavailable with the catalogue's record, which the
agent add keeps as unchecked with the registry identifiers. A work no registry
names is the catalogue's own record (`catalogueOnly`, `openalex` or
`semantic-scholar` provenance) and is added unverified. A catalogue that does
not know the ID returns not found. OpenAlex and Semantic Scholar IDs are
work-level identifiers in exact duplicate matching.

Agent-added sources are not held for approval. Trust comes from that check,
from attribution (origin actor, field provenance, `updatedBy` and revision
history, all shown in the Sources panel) and from ordinary edit and removal.
New records always store origin review `none`; older records that still say
`pending` decode unchanged, and nothing gates on the value.

The toolkit is project-scoped, writes Zotero only through
`scient_sources_zotero_send`, and does not create a
second agent-owned notes or source format. Read and write capabilities are
separate, mutating tool descriptions require an explicit user request, and
normal agent tool authorization remains the approval boundary rather than a
separate Sources permission UI. Providers that receive Scient's MCP session
always receive `sources:read` and `sources:write`; these baseline capabilities
are independent of optional preview-browser control. The capability checks
remain the server authorization boundary, and exact project/worktree
resolution remains server-owned.

Refresh uses the stored identifier first. The PDF is a fallback for records
without a supported identifier, since a DOI printed in a paper may be a citation.
The metadata update and verification share an answer only within one refresh
and only for the same canonical identifier. A mismatch leaves the metadata
intact for the check to report. The revision guard still applies. Fields
with a direct user or agent edit keep their value, including a deliberate
removal. For ambiguous user or agent input, the retained revisions distinguish
initial values from subsequent edits. If the initial revision has expired,
Scient preserves ambiguous values. The type and its custom label stay
together, as do a date and its year.

Source removal uses the same canonical-root write lane as imports and metadata
edits. It requires the revision the researcher reviewed and is idempotent when
a successful response is lost. Removal saves the current revision to history,
writes the whole record to `trash/<source-id>.json` with who removed it and
when, and only then deletes the live record, so a crash leaves the source
listed rather than lost. Restore writes the trashed record back as a new
revision credited to the restorer; it refuses when a live record with the same
ID exists (`exists`) or another live source has the same identifier
(`duplicate`). Importing a trashed source again supersedes its trash entry: the
record is the candidate, as for any import (so a Zotero sync base matches it),
but it keeps the trashed record's PDFs, reading state and citation key, and its
note when the candidate has none; the trashed revision stays in history. A trash
entry the import cannot read, or whose deletion began, is never replaced: the
import takes the alternate ID.

Neither removal nor detaching a PDF deletes PDF files. Permanent deletion
(one trashed source, or the whole trash) deletes the sources' revision history,
then content-addressed PDFs that no live or remaining trashed record refers to,
and the trash entries last. In the Library the tombstone is written first and
marks the deletion as begun: such a trash entry is not listed or restorable,
and every later deletion finishes it, so an interrupted one leaves no history
or PDF behind for good. A project store has no tombstone; its trash entries go
before PDF collection. Deleting one trashed source considers only the PDFs
that source and its history named; emptying the whole trash considers every
PDF. Both keep any PDF another source's kept revision still names, and delete
no file at all while any record, trash entry or kept revision cannot be read,
since it might refer to it. Deleting one
trashed source takes the revision the caller saw and compares it under the
same write lock that deletes, returning `stale` when the source was restored,
edited or removed again in between. Emptying the whole trash takes the
listing's `revision` (a digest of each person-removed entry's ID, revision and
removal time) and answers `changed`, deleting nothing, when the Trash under the
lock is no longer that listing; a request without it is refused the same way.

Revert copies an earlier revision's content into a new revision credited to
the actor, keeping the source's identity, `importedAt`, origin, citation key,
reading state, note and current attachments: a restore brings back details only. It returns
`stale`, `not-found` (revision not kept), `unchanged` or `duplicate` (the
reverted identifiers belong to another live source) without writing. Each
source keeps its first revision and the most recent ones, 50 including the
current record; older revisions are pruned after each write. Every write, each
My note autosave included, is a new revision, so `expectedRevision` always
names the record a caller saw. One My note editing session (ten minutes at
most) is one kept version: its earlier saves are not kept, and the record's
`noteOnlySince` names the first of them, so a reader of the revisions in
between (bulk-edit Undo) knows they changed only the note.

Listing reads every record file independently. A `.json` entry that is not a
regular file (a symlink, for example) is never followed. It, and a file that is
not valid JSON, does not decode, belongs to another project or does not match
its file name, is skipped and reported in the overview's `unreadableRecords`
with its project-relative path; the UI shows one quiet line naming the files.
The trash listing reports its own entries the same way. Reading a single source
by ID still fails for that source alone. The store never writes such a record
itself: an import or a new revision with a type outside `ScientSourceType` is
refused ("The source type “…” is not one Scient knows, so the source was not
saved."). Every real caller already decodes the type (agent tools, routes,
importers; a pin's snapshot maps an unknown type to `other`); only an untyped
script could send one.

The UI moves a source to the trash straight from the row's secondary-click
menu or the details page and offers Undo in the confirmation toast; **Trash** in
the Library header's overflow menu (`SourcesHeaderMenu`) opens a popover that
restores or empties it. The row's secondary-click
menu uses the existing host context-menu bridge.

Metadata completeness is derived from the record rather than persisted as a
possibly stale quality label. Missing title or creator produces a warning;
missing year or persistent identifier remains visible informational evidence.

Reference rendering uses the same stored record regardless of import origin.
The initial offline catalog contains Vancouver and APA 7. Creator roles remain
distinct when converted to CSL, corporate authors remain literal names, and
unknown fields are omitted rather than invented. The current schema is enough
for common journal articles; richer book, thesis, conference, and report
references require deliberate canonical fields rather than adapter-specific
extensions. The renderer stores only the project's selected style as a
versioned local preference; the source record and formatted reference remain
project-owned truth and derived output respectively.

Duplicate assessment is ordered from strongest to weakest:

1. exact external origin;
2. normalized work-level identifier (DOI, PMID, PMCID, or arXiv);
3. identical PDF SHA-256;
4. possible normalized title/lead-creator/year match; and
5. new source.

Possible metadata matches are never silently merged. They require a per-item
`allowPossibleMetadataMatch` decision persisted in the import operation. The
store permits that decision only for the weak metadata-match classification;
same-origin, identifier, and PDF-content matches remain non-overridable.
ISSN, ISBN, and unknown schemes are deliberately excluded from automatic work
identity. Completed operation items retain their duplicate disposition so the
web surface can report imported, already-present, and review-required counts
without deriving semantics from presentation text. Operations written before
that additive field remain readable.

When a project already contains PDFs, preflight validates and hashes the
selected local Zotero PDF before presenting the decision. Import revalidates
and hashes while copying, so the review and durable write use the same content
identity without trusting a stale path.

### Weekly notice check

A paper retracted after it was added is found without anyone asking. At the
end of each periodic pass (`LibraryMovePass.ts`), `runLibraryNoticeWatch`
(`LibraryNoticeWatch.ts`) runs when the Library exists, no restore is waiting
to be finished, it holds a source with a DOI or PMID, and the last successful
check is a week old or there was none.

**One public file, matched here.** It fetches Crossref's copy of the
Retraction Watch database
(`gitlab.com/crossref/retraction-watch-data`, `retraction_watch.csv`, about
70 MB, replaced each working day) with the kept `ETag`, and matches it against
the Library on this computer, so no service learns which works the Library
holds; the request carries no contact email. Asking the registry for every
source each week was rejected for that reason and for its cost (one request a
source). The request is conditional only while the Library's DOIs and PMIDs are
the ones the last whole read matched (`covered`, a hash of their sorted keys
from `scientLibraryNoticeCoverage`): an unchanged file says nothing about a
paper added or restored since, so any other set asks for the whole file. A
`304` to a conditional request records the check and nothing else. The answer is read as it
arrives (`retractionWatchReader` in `libraryNoticeWatch.ts`) and only the rows
of the Library's papers are kept, by DOI or PMID of the original paper; nothing
is stored on disk. The file's kinds are Retraction, Expression of concern and
Correction; a reinstated paper has only a Reinstatement row, which is no
notice but is kept as the paper's reinstatement. Retractions are comprehensive there; corrections and expressions of
concern are not, and the publisher's own notices are not in the file at all:
those are still learned when a source is added or refreshed.

**Whole or not at all.** The file counts only when its first row names the
columns used and every row is as wide as the first. No connection, an error
status, a cut download or a changed layout throws: nothing is written, the
check is not recorded, the pass logs a warning and the next pass tries again.
This is what keeps a cut file from being read as withdrawn notices.

**What changes on a source** (`recordScientLibraryNoticeCheck`), compared by
kind, not by notice, because the registry often reports the same retraction as
the publisher's with another date:

- A kind the file has and the source has no notice of is added, in the shape
  the registry gives the same row (`kind`, the notice's DOI, its date, `source:
  "retraction-watch"`), so a later refresh that finds it changes nothing.
- A kind the file has and the source already shows (from the publisher, say)
  is not written to the source, but the check records it as its own (an
  `added` entry, already `dismissed`, since the person sees nothing new), so a
  registry that later stops reporting it does not take it off.
- A `retraction-watch` retraction is taken off only when the file lists the
  paper as reinstated and no longer as retracted. A paper missing from the file
  is not evidence: reading it as one could show a retracted paper as sound
  (the registry and the file do not always agree). Notices of the publisher or
  PubMed are never touched.
- A source the file says nothing about is not written, also one never checked.
  A source whose identifiers were not among those asked for (added or edited
  while the file was read) waits for the next check.

The status is built by `editorialStatusFromNotices` and written by
`recordScientSourceCheck` with the source's verification unchanged, so each
change is a revision in the source's history, credited to the user like the
pass's other writes; a source edited meanwhile answers `stale` and is matched
the next week: the check then records no `covered`, so that request is not
conditional. The Trash is not checked.

**Told once.** `notice-watch.json` in the Library holds the time of the last
successful check, the file's `ETag` and the papers its read matched
(`covered`), and one entry per source and kind for
what the check did there (`added` or `withdrawn`, when, `dismissed`, and for
`added` the file's notices of that kind). The
overview carries the entries not yet dismissed, for sources still held, as
`noticeChanges`, whatever the scope; the panel shows them as one line with
**Show** (the list narrowed to those sources) and **Dismiss** (the organize
action `dismiss-notice-changes`). A registry check of a Library source keeps,
for each kind whose entry says `added` and that the registry did not report,
the source's `retraction-watch` notices of that kind, or the entry's own
notices when the source has none (`withScientLibraryWatchNotices`): only the
file's reinstatement takes one off, and it also ends a kind the check kept
without writing it. The check writes its sources and the state file in one
hold of the Library lock, and the registry check reads the entries under the
lock its write takes, so a refresh between the two never drops a notice. A notice the check puts back after it was taken
off otherwise corrects the source and is not listed again, since its entry
already says `added`. Entries of sources no
longer in the Library are dropped at the next check that reads the file. A
state file that cannot be read counts as none: the check runs again.

Agents get no new input: a source's status is in the list, and its notices and
the revision that recorded them are in its detail. Dismissing is the person's
own and has no agent action. If Scient stops between the sources' writes and
the state file's, the next pass checks again; the sources already changed are
then found unchanged and are not listed.

## Citation keys

Each record carries an optional `citationKey`, the key documents cite it by
(`[@key]`, `\cite{key}`). The rules live in
`packages/scient-sources/src/citationKeys.ts` and are applied by the store when
a record is created, under the same write lock as duplicate assessment:

- A key the importer brings (Zotero, Better BibTeX, a `.bib` entry) is kept;
  characters Pandoc or BibTeX cannot read are dropped. Importers set
  `citationKey` on the candidate and never generate keys themselves.
- Otherwise the key is generated from the lead author's family name, the year
  and the first significant title word in ASCII (`smith2020deep`).
- Keys are unique per project, compared case-insensitively as BibTeX does; a
  clash adds `a`, `b`, … `z`, `aa`.
- A key never changes on its own. Editable metadata without `citationKey`
  keeps the current key; a different value is a deliberate rename, validated
  for syntax and uniqueness and credited to the actor like any other field.

Records written before keys existed decode unchanged and have no key until one
is assigned.

## Managed bibliography

`apps/server/src/scient/sources/ManagedBibliography.ts` is the only writer of
the project's `references.bib` and `references.json` (CSL-JSON, `id` = citation
key), rendered by `@scientfactory/scient-citations/bibliography` and sorted by
key. Entries come from the same writers as Library export (`formatBibtex`,
`cslJsonItem` in `@scientfactory/scient-sources/bibliography`; notes and
abstracts stay out through `includeNotes: false, includeAbstracts: false`), so
a managed file holds an export's entry minus the abstract. Abstracts are left
out because they multiply the file size and turn every registry refresh into a
large diff, and nothing that builds a document reads them; explicit export
keeps them. The first sync after this change rewrote each file once: the file
still matched the written copy, so it was replaced quietly (no `edited`, no
`kept-` copy). Word export and reference formatting use the same CSL-JSON writer.
Under the project backend, `onScientSourceRecordsChanged` coalesces settled
record writes into a bibliography sync. Under the Library backend, mutation
routes refresh the current project's pin snapshots and reviews, then sync its
bibliography; imports sync when their operation settles. Other projects catch
up on their next write. A failed refresh does not undo a committed Library
change and is retried by the next project write, including restoring a source.
A sync first gives keyless legacy records a key (oldest first).

Scient keeps a copy of what it last wrote in `.scient/sources/bibliography/`.
A project file that differs from that copy was edited by hand and is kept
(`edited`, with the keys added, changed or removed); a file Scient never wrote
is `unmanaged` and is never written over. Only an explicit `replaceEdited` from
the user or an agent restores the Library version. The project file is written
before the copy, so an interrupted write is adopted on the next sync instead
of reported as an edit. Nothing is written for a project without a Library.

Project files are published with `publishScientProjectFile`
(`@scientfactory/scient-sources/project-files`): a new file is linked in
without replacing one created meanwhile, and an existing file is moved aside
and checked against what the sync read; a save that landed in between goes back
in place (or is kept beside the file as `<name>.kept-<id>`) and the file reports
as `edited`. If writing fails after the move, the moved-aside text goes back in
place, or stays as `<name>.kept-<id>` and the error
(`ScientProjectFilePublicationError.recoveryPath`) names it; it is deleted only
once another copy is in place. Where hard links are missing (EPERM, ENOTSUP,
and EISDIR from Windows on FAT and exFAT) the file is created exclusively and
written; a write that fails part way moves the file to a private name and
removes it only if it is the one it created (checked by file identity), so a
partial copy never takes the managed name and another writer's file at that
name goes back in place (or is kept beside it). A sync reports
every `references.{bib,json}.kept-<id>` and leftover hidden `.replaced` file
at the project root in the file's `kept` list, whether the write failed in this
sync or an earlier one, automatic or explicit, until the person deletes it; a
failed write reports the file `edited` without changes. The Library's notice
and the `scient_sources_bibliography` result show the list. Windows coverage:
`ManagedBibliography.test.ts` and `projectFilePublication.test.ts` run in CI's
Overleaf Windows job. The copies folder is reached only through real folders
(`assertScientProjectDirectory`); a link anywhere on that path makes both files
`unmanaged`.

`importEdited` sends an edited file through the ordinary reference-file import
(`importBibliographyFile`). Only when the edit added entries and every added
key is then in the Library, with nothing changed or removed, is the file
written again; otherwise it stays edited for the person to decide.

## Recent changes

`listScientLibraryRecentChanges` (`libraryChanges.ts`, route `recentChanges`,
read scope) lists what the Library still records and can act on: bulk edits,
merges, finished imports and the Trash, newest first, each with the fields the
panel needs for one sentence and one action. It writes nothing and keeps no
log of its own, so it is not a history: a restored source leaves the Trash and
the list. The panel (`RecentChanges.tsx`, words in `recentChangeLabels.ts`)
runs the existing commands: bulk Undo request by request through
`useSourcesOrganize.undoBulkEdit`, `undo-merge`, restore, and the list view
narrowed to an import's sources.

- **Bulk edits** come from `listScientSourcesBulkEdits`. A selection larger
  than one request is sent in parts of 100, one receipt each; the panel gives
  every request of one edit the same `partOf` and its `partNumber`, stored in
  the receipt, and the list groups by actor and `partOf`. Receipts without
  `partOf` list one per request. The newest 250 receipts are kept, so an old
  edit can lose its first requests: a group whose lowest number is above 1 is
  listed as `partsMissing`. Each part carries whether it is undone, and the
  panel sends Undo only for those that are not.
- **What an Undo left.** An entry Undo leaves as it was gets `kept` in the
  same receipt write that marks it done, and the list counts those, so a
  finished Undo with conflicts is not listed as plainly undone; the mark is
  written with the restore intention, before the source, so a retry after a
  stop still has it. Undo leaves a tag whose presence on the source changed
  after the bulk edit, and a type that changed after it, even when it changed
  back (`readScientSourceRecordsAfter` reads only the source's revisions in
  between; when one is gone, or the entry has no revision, the edit's tags and
  type on that source are all left). Collection membership has no per-member
  history and is undone by value. A request of a named edit keeps its receipt
  even when it changed nothing, so its number still counts.
- **Merges** are found through `aliases.json` (one file) and only the listed
  merges' receipts are read; a pair merged, undone and merged again is listed
  once, by its latest merge.
- **Imports** are the receipts in `receipts/` that added a source, with the
  operation's actor and intake. A row carries counts only; the sources of one
  import are asked for when they are shown (`sourcesOfImport`), resolved
  through the aliases and limited to records that exist.
- **The Trash** is `readScientSourcesRemovedByPerson`; sources an alias
  forwards are merges' copies and their entries are not read.

Measured on a quiet Mac with 20,000 records, 5,000 merges, 250 bulk receipts
of 100 sources and 200 imports of 500: about 90 ms for the first page and a
9 KB answer. Reading every merge receipt and Trash entry instead took 0.4 to
1.0 s, and sending each import's IDs made the answer almost 1 MB.

Agents read the same list with `scient_sources_list` and `recentChanges: true`
(Library mode), and act on a row with the tools they already have: a bulk
edit's parts are undone newest first with `scient_sources_bulk_update` and
each `batchId`, a merge with `undo-merge`, a Trash entry with
`scient_sources_restore`. The input added 165 bytes to the tool list
(121,112 measured); no model eval covers it yet, because the tool-use eval
does not load the Sources tools.

## Library backup

`backUpScientLibrary` (`libraryBackup.ts`) copies the Library's folder into
`<destination>/Scient Library backup <date time>/library/`, with `backup.json`
(format version, backup ID, the Library's ID, counts, every file with size and
SHA-256, each reason something was left out with its file count, the entries
that are not files, and the number of unfinished moves) and a README. It holds
every checkout's move lock (answering `busy` when a move holds one) for the
whole copy, and the Library's write lock only for a final pass: the first pass
copies every file without it, noting each file's identity, size and times
before reading it; the final pass lists the files again under the lock and
copies again only what is new, changed or was changed within the store's
two-second racy window, and drops copies of files that are gone. Every Library
write replaces a file by rename, so an unchanged identity means unchanged bytes,
and the result is the Library at the moment of the final pass (a source deleted
for good meanwhile is not in it, nor are its collected PDFs). Inside the Library lock it
takes the move lock of any checkout that began moving since (or answers
`busy`), settles interrupted merges, and counts the moves that stopped part
way (`countScientLibraryUnfinishedMoves`: a journal in `copying`, `prepared`
or `restoring`, or one that cannot be read). Such a Library is copied as it
is: the move's remaining sources are still in the project's folder, and the
manifest, the README and the end message say so. Every regular file is kept,
also ones this version does not know, except, by exact place or name: `text/`
(rebuilt from PDFs), `staging/` (working files of unfinished imports),
`library.lock` and each `migrations/<id>/move.lock`, and files with one of
Scient's two temporary names (`….tmp-<uuid>`, `….<uuid>.tmp`) outside
`migrations/`, where a move's sealed evidence is kept byte for byte. A kept
file whose name only resembles those stays. Links and other entries that are
not files are never copied and are listed. Package receipts are written under
the Library lock for the same reason. Each copy is hashed against what was
read, the folder is created exclusively under a hidden `.partial` name and
renamed once the manifest is written, and a failure removes what this backup
created. A backup holds a lock file beside its partial folder from before the
folder exists until it is renamed; the next backup into that folder removes
partial folders whose lock it can take, and unlocked ones (older versions) over
a day old. The callbacks must only report.
`checkScientLibraryBackup` reads a folder against its manifest: files changed,
gone, or not listed.

The server runs one backup at a time in the background (`LibraryBackupRuns.ts`,
organize `back-up-library` with an absolute `inFolder`) and keeps how the last
one ended until the next starts or the server stops; `backupStatus` (read
scope) reports none, running with files done and total, done with the folder
and counts, or failed with the reason. The panel (`LibraryBackup.tsx`) offers
the menu item where this computer's folder dialog can choose the folder, asks
the status each second while one runs (whether or not the last read
succeeded), and announces the end once in each window that started the backup
or saw it running, also after a switch to another project. Library writes wait on the lock meanwhile (30 s, then
`ScientLibraryBusyError`). Agents start it with organize `back-up-library`
and read it with list `libraryCopies` (`readLibraryCopies`, which
`backupStatus` serves too); their call admits the Library alone as a write
does (no unfinished restore, merges settled) and moves no project in.

## Library restore

A restore never changes a live Library. `prepareScientLibraryRestore`
(`libraryRestore.ts`) reads `backup.json` (a later format is `unsupported`),
refuses with `unsafe-paths` and the first offending name a list that would
leave the Library, collide when case or Unicode form is ignored, use a name
Windows cannot create, name something a backup leaves out, or lack
`library.json`; refuses a payload that holds anything unlisted; then copies
every file into `<library>.restoring-<restoreId>/` beside the Library,
hashing the bytes as they pass and flushing each file. A file that is gone or
differs ends it as `damaged` with that file's name and removes the copy. It
adds the restore to the copy's `restores.json` (restore ID, backup ID, who,
counts, when), and last writes the intent `<library>.restore.json`. A second
request that succeeds replaces a waiting copy, which is removed only once the
new copy is whole; one that fails at any point leaves it waiting. A replaced
copy that cannot be removed then (a file held open) stays until the sweep after
the next start; the new intent stands either way.
`cancelScientLibraryRestore` drops it. All three hold
`<library>.restore.lock`. Once a start has moved a folder for a restore (its
copy is no longer where it waited, or the Library it replaces stands aside),
the restore has begun: Cancel answers `begun`, a new request `unfinished`, and
the status carries `begun` so the panel says to restart and offers no Cancel.
Only the next start ends it, so a Library is never left swapped in without
the "moved back" decisions being carried over. Anything that fails after the
Library stepped aside and before the incoming folder is in its place (the
rename, or writing a kept Library's line) puts the Library back, so a start
never leaves no Library together with a restore that cannot be cancelled.
Cancel names the waiting restore the window showed (`restoreId` in the status
and in the request); if another one waits by then, it answers `another` and
drops nothing.

**Putting a kept Library back** (`prepareScientLibraryPutBack`; the
`libraryRestore` endpoint's `put-back`; "Put it back" on a restore's line in
Recent changes) is the same swap without a copy. It accepts only a folder
that this Library's `restores.json` names as a Library a restore replaced,
beside the Library, and writes only the intent, with `putBack` naming that
folder. The start then moves the Library aside and renames the kept folder
into its place; just before the rename it adds its line to the kept folder's
own `restores.json` (`putBack: true`; `backupCreatedAt` holds when that
Library was set aside, `backupId` is empty). Cancel removes the intent and
never touches the folder: a kept Library is never Scient's to delete, and
every place that removes a waiting copy checks for `putBack` first. The
Library that steps aside is kept like any other, so a put-back can be put
back. Records of kept folders are carried over only while their folder
exists.

A record of a kept Library is not proof that a folder is one: a backup takes
`restores.json` to other computers. `keptIsThere` accepts a kept folder only
beside this Library, under the name a restore gives (`<library>.replaced-…`),
holding a Library manifest, and, where the record has it, the same
`libraryId` the replaced Library had. The listing, "Add its sources" and "Put
it back" all go through it.

`finishScientLibraryRestore` puts the copy in place and is called once, at the
server's start, right after the server owns its data folder
(`finishLibraryRestoreAtStart` in `server.ts`, before any layer is built): no
request, background job, cache or second server exists then, so nothing has to
be drained. With nothing of a restore beside the Library it returns without
taking a lock. Otherwise, by what is on disk:

| Intent | Copy | Library                                         | Then                                                                                                                             |
| ------ | ---- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| none   | –    | –                                               | remove copies nothing waits for, and replaced Libraries that are unused                                                          |
| yes    | yes  | present                                         | write `replaced` into the intent, rename the Library to `<library>.replaced-<restoreId>`, rename the copy to the Library, commit |
| yes    | yes  | absent                                          | rename the copy to the Library, commit                                                                                           |
| yes    | no   | present, its `restores.json` names this restore | already swapped: commit                                                                                                          |
| yes    | no   | otherwise                                       | the copy is gone: put the Library this restore moved aside back, remove the intent, `failed`                                     |

Commit first writes, into the restored Library's own `restores.json`, when the
restore finished and, if the replaced Library is not unused, its folder and
source count, together with the replaced Library's own records of Libraries
that earlier restores kept (a backup made before those restores does not know
them, and without this a second restore would leave the first kept folder
unlisted and refused by a join); then removes the intent; then removes the replaced Library only
if it is unused (`scientLibraryUnused`: absent, or holding only
`library.json`, `instances.json`, what a backup leaves out, and folders of
those; anything else, also something unknown or a link outside `text/` and
`staging/`, means it is kept). A kept one is never removed by Scient. Because
the record is written before the intent goes, a start killed at any later
point still leaves it; "Recent changes" lists each restore from that file
(kind `restore`, no action) with the kept folder while it exists.

Between the two renames there is no Library. A rename that fails (a file held
open on Windows) leaves the intent; if the first failed nothing moved, and if
the second failed the Library is put back. If putting it back fails too, or a
start is killed between the renames, the Library stays aside under the name
the intent records, and `ensureScientLibrary` refuses to make a new Library
there (`ScientLibraryRestoreUnfinishedError`: "Restart Scient to finish it"),
so no empty Library can shadow the real one; the next start finishes one way
or the other. A copy that merely waits does not block anything. Every step
can be repeated; the tests stop the finish after each step and run it again.

The replaced Library is kept rather than refused because a new computer's
Library is never empty for long: resolving a project's pins with write access
rebuilds its sources there from the project's saved details (`resolvedBy:
hydrated`). After the restore the project's pins name the restored records
directly, and the rebuilt copies stay in the kept folder. Two limits follow
from restoring an older state under newer projects, both left for the join of
two Libraries (F2b): a source pinned after the backup is rebuilt in the
restored Library from the project's saved details, without its PDF, note or
versions (they are in the kept folder); and a deliberate link made after the
backup is not in the restored Library's map, so if the record's details no
longer match the project's saved ones the pin is rebuilt as a second record.

The server (`LibraryRestoreRuns.ts`) runs one preparation at a time, reports
`preparing`, `ready` (from the intent file, with the last start's problem if
it could not finish, and with a later request that was refused while this
copy still waits), and for the rest of its run how the last restore ended.
The `libraryRestore` endpoint (operate scope) takes `prepare` and `cancel`
and, unlike `organize`, resolves no store: it never creates the Library or
moves the open project into it. `backupStatus` answers both the backup and
the restore. The panel shows the waiting copy with Cancel, says once per
window how a restore ended, asks again until the first answer comes, and
drops an answer that arrives for a project it has left. Scient does not restart itself. Agents
prepare, put back and cancel with organize `restore-library`,
`put-back-library` and `cancel-restore` through the same
`changeLibraryRestore`; an agent's cancel must name the `restoreId` it read,
and a newer restore answers `another-restore` and keeps waiting.

A "Move back into this project" chosen after the backup was made is recorded
only in the Library the restore replaces. Commit carries it over first
(`carryScientLibraryMoveBacks` in `libraryMove.ts`): for each checkout the
replaced Library records as `moved-back`, whose project is still at its folder
with the same project ID and still has its own store, the restored Library
gets that journal (under its own instance ID for the checkout, registering one
if needed) and the saved result its status line reads; a journal it replaces
is kept as `journal.before-<restoreId>.json`. This runs before the first move
pass, so the project is not moved in again. Only `moved-back` is carried: it
is the one state no code path leaves, so nothing executable is transplanted.
If carrying fails, or a start is killed after the swap, the Library records
the restore without an end time while the intent still waits; until the next
start finishes it, `runScientLibraryMove` refuses to move any project in
(`scientLibraryRestoreUnfinished`), so a project still keeps its own store.
The server's store selection does the same: in that state a project that has
its own store reads and writes it, and a write to the Library is refused with
"Restart Scient to finish it".
Where the Library that knew the decision is gone (another computer, a lost
disk), the restored Library's older journal stands and the project moves in
again at its next change.

## Library join ("Add from another Library")

`joinScientLibrary` (`libraryJoin.ts`) changes no source that exists in the
Library. It accepts only inputs nothing can be writing
(`openScientLibraryJoinSource`): a backup folder, checked against its manifest
first, or the folder this Library's own `restores.json` records as the Library
a restore moved aside. A folder that merely has such a name, or a running
Scient's Library, is refused.

`compareScientLibraries` (reads only) sorts every live source of the other
Library with `standingOf`:

- **fresh**, to be added: nothing here could be it. No live record, alias,
  Trash entry or tombstone under its ID; none under the project source a
  rebuilt copy stands for (`hydratedFromProjectSourceId`), whichever side
  rebuilt it, both included; and the intake rule
  (`readScientSourceIntakeAssessor`) answers `new` and names no candidate
  (it answers `new` with candidates when several sources here could be it).
- **different**, recorded and left: `same-id` (both hold it; details, tags,
  note, read and star, PDFs or highlights differ), `merged-here`,
  `rebuilt-there` / `rebuilt-here`, `same-paper` (one strong intake match),
  `possibly-same` (a metadata match, or several candidates, then none is
  named). What each difference lists is under "The differences" below.
- **removed here** (Trash or deleted for good): not added, counted.
- identical, and live here but removed there: counted.

A join holds `<library>.join.lock` for its whole life (so does an Undo), so
one runs per Library. It writes `joins/<joinId>/join.json` (the other
Library, counts, the differences), finds or makes the collections of the other
Library that hold a fresh source (`placeScientSourceCollections`: by ID, then
by name under the same parent; one that cannot be made is recorded with the
reason) and records that map, then works
in parts of 100. A part file naming the sources and each one's fingerprint (a
hash of the whole record) is written before the part is applied under the
Library's lock.

Under that lock the join first compares a mark of the Library (the names in
`records/`, `trash/` and `deleted/` apart from its own additions, each
record's modification time and size, and the alias file) with the mark from
before the comparison. If another writer added, removed, merged or edited a
source since, the Library is read again and each source of the part is judged
against it, ignoring what this join itself added (the other Library keeps
those apart, so they must not make each other "not new"). An edit counts
because it can make a source here the same paper as one about to arrive. The
join's own additions are in the mark as it left them, so an edit of one of
those is seen too, and an arrival whose details were changed here since no
longer counts as kept apart. The mark is one stat of every record per part
(about 65 ms for 20,000 records on the development Mac). Then each source is
added, in an order that survives a kill at any point: for each PDF that is not
here, its highlights file and then the PDF (checked by hash, flushed); a PDF
already here keeps this Library's highlights, and the source is recorded as
differing if the other's differ; its earlier versions, and the PDFs only they
name while the other Library still has them; its Zotero base (only one that
decodes and names the source), which keeps a Zotero PDF removed there from
coming back on Refresh (one that does not decode was no base there either: the
source comes without it and refreshes as one never synced, as it would have
there); the "keep apart" decisions; last the record. Files are created from the other Library's own bytes by renaming a
flushed temporary file into place, only where no file has the name; the lock,
which every writer of those files holds, makes that exclusive. The "keep
apart" decisions are the other Library's as its own rule reads them ("not
duplicates" pairs and merges it undid, each followed through its later merges
to the two sources live there), written before the record exists, so no
automatic merge ever sees the source without them. After the record the source
is put in its collections; one it cannot be put in is recorded by name with
the reason and said in the result. No duplicate pass runs: a possible
duplicate was not added in the first place.

Why no ledger of earlier joins is needed: the only thing a join creates is a
source under its own ID. Whatever is done to it afterwards (edit, merge,
Trash, deletion) leaves evidence under that ID, so the next join does not see
it as new. A join that stopped leaves its part file `pending`; before any
later join adds anything, and before an Undo, it is settled: what of that
part is here in any form is what it added, and where the other Library's
folder can still be read those sources are kept apart and put in their
collections.

`undoScientLibraryJoin` moves an added source to the Trash only if, under one
hold of the Library's lock: its fingerprint is still the one recorded; no
project uses it (no map in `projects/` names it, and no `pins.json` of a
project folder the Library knows names it; a project is registered with the
Library by its first pin, before the pin is written); it is in no collection
the join did not put it in; and the highlights file of each of its PDFs is as
it was when the source arrived (for a part settled after a stop that state is
not known, and any highlights file keeps the source). Anything else leaves it
and counts it. A collection the join made is deleted once nothing here is in
it, nothing is under it and its name and parent are still those it was made
with (`madeAs` in the join's header, also on a bulk edit's created collection). In the Trash the sources are "removed here", so a
later join skips them. Not seen by Undo: a systematic review that screened
the source (the review keeps its own copy), and a pin written in the same
instant as the Undo (the source then goes to the Trash; the project still
cites it from its saved details, and Restore brings it back).

Measured (`reviews/sources-improve-20261115/scale/README.md`): 20,000 sources
here, 2,000 new and 500 shared in the other: 17 s to compare (the intake rule
looks at every live record for each candidate), 30 s in all, 0.7 s to run
again, 20 s to undo.

Server: organize actions `add-from-library` and `undo-join` (the organize
route resolves the store with write access, so starting a join can first move
the open project into the Library, as any change does); `backupStatus` also
answers the join (running with a count, done with what it added and what it
left, failed with the reason and how many had arrived). "Recent changes"
lists each join (kind `join`, with Undo) and offers **Add its sources** on a
restore whose replaced Library is kept. Agents have neither action yet
(recorded with the backup's gap).

**The differences.** A difference lists what the other Library's source has
that the one here lacks (tags, a note not contained in this one, read or star,
PDFs, highlights), plus `details` where the two are the same record or paper
and their bibliographic fields differ. What only this Library has is not a
difference. Each is recorded with the other's title and, for `possibly-same`,
every candidate here. `readScientLibraryJoinDifferences` (the `recentChanges`
endpoint with `differencesOfJoin`, a page of 50 recorded differences at a
time) reads both sides as they are now: the other Library's record from the
folder the join read, in place, and where it stands in this Library now
(`standingOf` against the Library as read once per page), not where it stood
when it was recorded. So a paper merged or edited here since is shown against
the paper it now belongs to; one that nothing here resembles any more is
`not-here`; one removed here since is left out, as is a row that no longer
differs. The folder must still be the same snapshot (the backup's ID, or the
Library this Library's `restores.json` names); otherwise `available` is false
and rows carry only what was recorded. A backup is not hashed whole again for
this (the join did that): each record read from it must match the checksum in
the backup's own list, or the row is shown as recorded, without the other
version. What an action copies is checked the same way: `addSource` reads the
record, every earlier version and every highlights file through `checkedBytes`
before it writes anything, PDFs are hashed as they are copied, and "Add
separately" first compares the backup's files of collections and decisions
with the list (`decisionsAsListed`). A file that is not the one the backup
lists ends the action as `unavailable` with nothing of the paper added. Only
what is shown, never copied, is read unchecked: whether highlights differ and
whether a PDF's file is in the folder. A session without the operate scope is served neither Library's
personal note, as for a source's detail.

`takeFromScientLibraryJoin` (organize action `take-from-library`) takes one
thing: `note` (this note, a line saying where the rest is from, the other
note; refused beyond the note limit; never when the other note is empty or
already contained), `pdf` (one attachment by hash, through
`attachScientSourcePdf`, without its highlights), or `add-separately` (the
whole paper as a join adds one, kept apart from every candidate before its
record exists). The request carries what the row showed: both fingerprints (a
hash of the whole record, so read and star count too), the relation, and the
candidates. Under the Library's lock the standing is worked out again and
must equal all of it, also for `add-separately`, whose candidates are the
papers it is kept apart from; the request's `operationId` must have no file
under `joins/<joinId>/taken/`; and a PDF's bytes are hashed and must be the
attachment the row named, so a file replaced at its path is refused. Then it
uses the
ordinary store function with the revision it read. Otherwise it answers
`changed`, `unavailable`, `too-long` or `already` and writes nothing. No
action copies details, tags, or read and star; none marks the Libraries as
equal. Not built: joining highlights of one PDF, taking several things at
once, applying a removal made in the other Library, carrying merges made
there. Why existing sources are never changed by the join itself (a repeatable
join of them needs what a sync engine needs) is in
`reviews/sources-improve-20261115/DECISIONS.md`.

## Citing

Documents cite by key. In Markdown, typing `[@` opens a list of Library
sources (`prosemirror/libraryCitation.ts`, ranked by
`sources/libraryCitations.ts`) and inserts the existing Pandoc `citation`
node; the LaTeX citation dialog appends Library sources after the document's
own `.bib` entries. Typing inside a LaTeX citation command offers sources in
every LaTeX field: `useLatexCitationSuggestions` gives the completion context
(`latexCommandCompletion.ts`) a `citations` function. The document's own
`\bibitem` keys come first; then one ranked list of the entries of its linked
`.bib` files (the first 24, read when the editor opens and again when a
citation is typed and the last read is five seconds old; a finished read
refreshes the open list through `refreshLatexCompletions`) and the project's
Library sources. The citation commands are a named set; a multicite's every
key list is completed; the text searched and replaced is the whole item after
the last comma, and a key list never reaches across a blank line. A Library source offered to a whole document that does not link
the managed `references.bib` carries a note the menu shows once under the
list. The Source editor reads the paths from the open file only, so a file
included by another gets Library sources without that note.

A deliberate key rename goes through `updateScientSource`. It finds every
Markdown and LaTeX document first (any depth; hidden, tool and build folders
skipped; links never followed), then commits the key and rewrites only what the
parsers call a citation (`citationKeyRename.ts`): Markdown prose spans from
`markdownProseTextSpans`, so code, math, links, URLs and HTML keep their text,
and LaTeX `\cite`-family commands found by unified-latex, so comments and
verbatim text keep theirs. Each document is published like the managed files,
so a save made during the rename is never overwritten. `citationKeyRenamedIn`
lists the files changed and `citationKeyRenameSkipped` every document the
rename could not process (a link, too large, unreadable, kept changing, or
beyond 20,000 documents), with why. Nothing else changes a key, so a key a
document uses stays frozen.

`scient_sources_cite` (`LibraryCitation.ts`) runs the shared reference check
(`checkReferences` with a Library `sourceIds` target) on the sources about to
be cited and reports identifier, retraction, notice, published-version and
registry-detail findings next to the citation it returns; it never withholds
the citation.

Markdown Word export passes a CSL style to Pandoc: the document's `csl:`
front matter (a bundled `apa` or `vancouver`, or a project `.csl` file), else
the project's citation style, else the request's `citationStyle` from
Settings, else Pandoc's default. A project style that cannot be read becomes a
`resource-unresolved` warning naming it and the style used instead. Library
sources are the lowest-precedence references (`fallbackCitations`), after the
document's front matter and named bibliographies. Export only reads records.

### From a citation to its source, page or passage

`citationLocators.ts` (`@scientfactory/scient-sources`) reads a citation's
items: `pandocCitationItems` for the text inside a Markdown group, split on
`;`, each key with what follows it as its locator; `latexCitationItems` for a
`\cite`-family key list and its notes, where the postnote belongs to the whole
list and is given to a key only when there is one. `citationLocatorPage` reads
a locator's first page as a printed page label (`"4"`, `"xii"`), never as a PDF
page index.

`openCitation` (`apps/web/src/scient/sources/citationNavigation.ts`, decisions
in `citationNavigationModel.ts`) resolves items to the project's Library
candidates (exact key, then case-insensitive; unknown keys ignored, and none
known returns false so the editor keeps its default). Several known sources go
through `contextMenu.show` and nothing opens without a choice. One source opens
as far as the citation says: a `quote` (the text a Markdown block quote holds
before the citation that ends it) is matched against the source's live
highlights after `quoteProse`-style cleanup and revealed from the highlight's
anchor when exactly one matches, narrowed by page when several do; otherwise a
page label goes to `requestPdfPageReveal`, which the reader claims like a
passage reveal and resolves through `getPageLabels()` (exact, then
case-insensitive; a PDF without labels uses the page number; a repeated label
shows the first and says so); otherwise the details open through
`librarySourceRequest.ts`. Page jumps use the source's first PDF attachment
(`LibraryCitationCandidate.pdf`). A newer click cancels a pending one.

Markdown builds the request in `prosemirror/citationOpenRequest.ts` (the raw
group, the click point, and the quote when the citation ends a block-quote
paragraph). LaTeX builds it in `latex/latexCitationOpen.ts`, wired by
`useLatexCitationOpener.ts` into the Source editor (Command/Control-click
inside a `\cite`-family command; the key under the click alone when it lands
on one, every key otherwise; biblatex multicites give each key its own note)
and into the Visual editor's citation objects (the key's own button when
citations are numbered; a plain click when the editor is read-only). The text
between typographic quotes just before the command is the `quote`. A citation
split across lines in Source is not recognised.

Quote in my document resolves the key with `resolveQuoteCitation`
(`apps/web/src/scient/annotations/quoteCitation.ts`): the source the PDF was
opened from wins, and gives no key when it has none; without an origin, one
keyed source sharing the PDF is used and several are offered as a choice. The
quoted pages are written as the PDF's page labels when every quoted page has
one (`quotePageLabels`), else as PDF page numbers. The highlight list reads the
labels by opening the PDF once per content hash, giving up after 1.5 s
(`pdfQuotePageLabels.ts`).

### Where a source is used

`listSourceUses` (`apps/server/src/scient/sources/SourceUses.ts`) answers
"Used in this project" (`sourceUses`, read scope) and `scient_sources_get`'s
`uses` input. The source's keys are every project pin resolving to it, so a
merged source counts all its keys, compared without regard to case. Documents
come from `scanCitationKeyRenameDocuments` (Markdown and LaTeX, any depth,
same skips and caps as a key rename); a file that contains none of the keys is
not parsed. `citationOccurrences.ts` reads in-text citations with offsets and
locators: Markdown prose only (`markdownProseTextSpans`), bracketed groups via
`pandocCitationItems` and in-text `@key [p. 4]`; LaTeX `\cite`-family commands
found by unified-latex (`latexCiteOffsets`, shared with the rename), with up to
two notes and biblatex multicites. `\nocite` is bibliography membership, so it
is reported in `listed`, never as an occurrence.

One resolver decides which work a key names in a document, for both this list
and citation opening (`sourceCitationKeys`, `POST
/api/scient/sources/citation-keys`, read scope): `library`, `unconfirmed`,
`other-work` or `not-library`. A document that names no bibliography cites the
project's keys. Every bibliography it does name is read, the managed
`references.bib` / `references.json` included, since they can be edited,
missing or unreadable; with its `\bibitem`s, an entry defining the key is
compared with the source by DOI, PMID or arXiv ID: the same work is confirmed
(`through: bibliography`), nothing to compare is unconfirmed, and another work
goes to `elsewhere` and is not counted. Identifiers decide; when neither side
has one, normalized titles (and years, when both give one) do, so a hand-edited
managed entry for another work is caught. A key the named bibliographies do not
define is unconfirmed. In `documentCitationContext.ts`, a LaTeX root is a `.tex`
file with `\documentclass` (not `subfiles`); its parts come through `\input`,
`\include`, `\subfile`, `\import`, `\subimport` and their `*from` forms, paths
resolved as LaTeX does (from the root's folder, an `\import` folder, or the
including file for `\subfile`). Every part uses the whole document's
bibliographies, its own first; a part included by several roots that disagree
about a key makes it unconfirmed, and a part no root includes is read alone.
The endpoint reads documents as saved on disk. Any skipped document or
unreadable bibliography makes `complete` false, and the UI then never says "not
cited". A CSL-JSON file named in `\bibliography{}` is not read (the parser adds
`.bib`).
LaTeX citation arguments are read with `%` comments masked to spaces, so a
comment between a command and its arguments hides nothing; the key rename uses
the same masking. The panel reads the result when a source opens, when the
Library version changes and when the window regains focus; only the newest
read is applied.

### Citation styles

A project has at most one CSL style, owned by
`apps/server/src/scient/sources/CitationStyles.ts`. It lives in
`.scient/citations/` (never `.scient/sources`): `style.json` names the style
(`formatVersion`, `id`, `title`, `parent`, `updatedAt`, `updatedBy`) and
`styles/<id>.csl` holds the style file, plus its independent parent for a
dependent style. Files are written with `publishScientProjectFile`, parent
first and `style.json` last, so a reader never sees a setting whose files are
not there yet. `readProjectCitationStyle` returns `none`, `ready` with the XML
both engines render, or `unavailable` with a message naming the missing or
broken file; callers report `unavailable` and never substitute another style
silently.

A style is usable when `readCslStyle` accepts it, on save and on every read:
one CSL root, the identity in that root's `info`, every element closed in
order, and every macro a layout names defined. citeproc-js reports neither
fault itself: it renders markup that Pandoc rejects, and prints nothing for an
undefined macro. The check reads the text, so it covers branches for every
source type, and it does not print a sample, because a valid style may print
nothing for some types. It is one pass that reads the text as XML does:
comments skipped, CDATA kept as text, attributes in either quote with spaces
around `=` and character references decoded. A macro name therefore matches
its definition however each is written, and `renderableCslStyle` writes the
dependent style's locale at the root that pass found.

The web keeps one copy of the project's style per project
(`useProjectCitationStyle`). It reads the style when a reference or the picker
opens, on the live-refresh schedule the Library list uses, and when the pointer
or keyboard focus reaches an open reference, so a style an agent or another
window set is the one copied. A read that fails with nothing loaded shows a
notice naming the style shown instead.

Neither engine resolves a dependent style's parent here: citeproc-js has no
network, and Pandoc runs with `--sandbox`. `renderableCslStyle`
(`packages/scient-citations/src/cslStyle.ts`) gives both the parent's layout
with the dependent's `default-locale`, as CSL processors apply dependent
styles. Locales: Pandoc ships every CSL locale; citeproc-js gets
`@citation-js/plugin-csl`'s five plus the bundled `en-GB` (the default of
Nature, BMJ and The Lancet), and any other locale renders in `en-US`, as
citeproc processors do.

The catalogue is the Zotero Style Repository index
(`https://www.zotero.org/styles-files/styles.json`, about 3 MB, the same
styles as the CSL repository's release branch) and its style files
(`https://www.zotero.org/styles/<id>`). The server fetches them with the
Sources user agent and raised size and time limits, caches the index in
`<stateDir>/scient/citation-styles/v1/styles.json` for seven days, shares one
download among concurrent searches and waits a minute after a failure. A search
that cannot reach the catalogue uses the last saved index, else only the
bundled styles, and says so (`catalogueMessage`). Search and ranking are pure
(`searchCslCatalog` in `packages/scient-citations/src/catalog.ts`): an exact
name first, then bundled styles, then names starting with the query, with
independent styles before dependent ones.

The twenty bundled styles and the `en-GB` locale are byte-for-byte copies from
pinned commits of the CSL styles and locales repositories
(`packages/scient-citations/src/bundledStyles.json` and `bundledLocales.json`,
written by `pnpm run styles:bundle` in that package). They are CC BY-SA 3.0;
the attribution the repositories ask for is `packages/scient-citations/CSL-NOTICE`,
listed in `third-party-licenses.config.json`. The styles load only on the
server (`@scientfactory/scient-citations/catalog`); the web receives the one
style it renders from the `citationStyles` endpoint. `pnpm run
styles:live-check` in that package is the opt-in live check against the real
catalogue; no test touches the network.

HTTP: `scientSources.citationStyles` (read; the project's style and search
results) and `scientSources.citationStyleSet` (Library write; a failed download
or unknown ID comes back as `error` beside the unchanged style). Agents:
`scient_sources_list` with `citationStyles` searches, and
`scient_sources_bibliography` with `citationStyle` sets or clears (null) the
style and always reports it. The web keeps the copied-reference choice it used
before (`scient:sources:reference-style:<projectId>:v1`) only for projects
without a style.

## Annotations

Highlights and notes on project PDFs live in `.scient/annotations/v1/`, one
`<sha256>.json` per PDF, owned by `apps/server/src/scient/annotations/`
(`annotationStore.ts` for the file and its pure command logic,
`ScientAnnotations.ts` for the service the HTTP routes and the
`scient_annotations_*` tools share). Keying by the PDF's bytes means a Source
attachment and the same file elsewhere in the project share annotations, and a
changed file starts clean rather than showing marks on the wrong text. The file
records the project paths where the PDF was annotated as hints only; a file
whose hints are not portable project-relative paths, or whose recorded hash or
size differs from its name or the PDF, is treated as unreadable. The store
checks every folder from the canonical project root down and refuses
symlinked ones (`assertScientProjectDirectory` in
`packages/scient-sources/src/projectFiles.ts`, shared with the full-text store).

An annotation stores the reader's `PdfTarget` text selector and extractor, or a
region selector (one page's geometry and a `rect` in that page's PDF user
space, inside its view box), never its document identity, so stored records
hold no absolute paths. A region needs no text, so it holds before, after and
without recognition; zoom and the reader's rotation never change it. Its
quote is empty, and agents read its `region` box instead. It needs a
highlight or a note. Every change names the revision it was made on; a stale
change returns the current record. Removal is a tombstone that restore undoes,
and the last ten revisions of each annotation are kept so `revert` can bring
an earlier note back as a new revision. Each record credits `createdBy` and
`updatedBy` (`user` or `agent`). A file that does not decode is never written
over and is reported, not hidden, in listings; every write decodes the file it
is about to publish with the reader's own schema and size limit first, so no
writer can leave a file that hides the PDF's other annotations. Writes are
serialized per PDF inside the server process, like the Sources store. On the
library backend, highlights on library PDFs live in the library (see
"Highlights, the two notes and reading status").

A highlight may carry `color` (`#rrggbb`) and `underline`, kept from the
reader it was made in (a Zotero import); the reader paints one Custom
Highlight for each colour and kind in use, and no control changes them. A
file's optional `unplaced` list holds another reader's highlights and
comments that could not be placed on a page (`ScientUnplacedAnnotation`:
kind, page, quote, comment, colour, revision, tombstone); `remove` and
`restore` work on them by revision, the source's annotations result lists the
live ones by page, and the details panel shows them under the PDF's
highlights. `addImportedAnnotations` adds another reader's highlights once: an
ID the file has, placed or not, live or removed, is never written again. The
move into the Library and back (`mergeAnnotationFiles`, `annotationsCovered`)
and a project package (`joinAnnotationFiles`) join `unplaced` by ID, the
higher revision winning (`joinUnplaced`).

A Source PDF's attachment preview names it to the reader by its project
locator `.scient/sources/<attachment path>` on both backends; after the move
the signed URL is rooted in the Library, and the annotation service resolves
that locator to the Library's bytes, so the reader's path lookup finds the
highlights the move carried into the Library.

The reader paints text annotations per rendered page with the CSS Custom
Highlight API, and regions as elements placed in fractions of their page, put
back whenever pdf.js clears the page element (zoom, rotation, recycling).
The Reader attaches annotations to the presented file revision. Structural edits
publish before the new page order appears. While publication or loading is in
progress, annotation actions wait for the matching document. The quote is searched on its page with its stored context, then alone, and
shown only when it occurs once; stored offsets alone never decide between
repeats. A create names the PDF path and is refused
(`material-changed`) when the file's bytes are no longer the ones the reader
loaded. An agent's quote is anchored server-side against the Sources full text
when it is complete, otherwise against a fresh pdf.js extraction in the same
text-layer profile, after folding case, whitespace, compatibility characters
and line-end hyphens; repeats are reported as ambiguous with their pages.

"Quote in my document" inserts into the Markdown or LaTeX editor of the same
project that was focused last in the window, using the PDF's Source citation
key (`[@key, p. N]`, `\cite[p.~N]{key}`), and copies Markdown when no editor
can take it. Page numbers are PDF page indices, not printed page labels. A
passage that crosses a page break keeps a line break there, so words stay apart
and a word split by a hyphen rejoins. The passage is inserted as literal text:
the Markdown serializer escapes `$`, and the copied Markdown is written by the
same serializer, so math or `[@…]` in the PDF text never becomes syntax.

## Reference check

`apps/server/src/scient/references/` checks a document or the Library against
the shared identifier resolver; the MCP tools (`scient_references_check`,
`scient_references_resolve`) and the `scientReferences` HTTP group call the
same two functions.

- Parsing is pure and lives in `packages/scient-sources`:
  `referenceDocuments.ts` reads citations, named bibliography files, bibitems,
  typed numbered lists and identifiers; `bibtex.ts` is the positional BibTeX
  reader the LaTeX editor also uses.
- A document check reads the file, the `.bib` or CSL-JSON files it names
  (relative to it, through the project-file guard in `projectFiles.ts`, which
  refuses paths in or linked into `.scient`), and the Library records whose
  `citationKey` matches an otherwise unlisted citation.
- A `.docx` is read by `WordFile.ts` on the server (the zip and XML readers
  the server already has, no pandoc): the main part named by the package, its
  footnotes, endnotes, styles and custom properties, each XML part at most
  32 MB uncompressed, pictures never. An archive of more than 10,000 members is
  refused as too large before any is read (a Word file holds a few dozen parts
  and one per picture), and only the XML parts are kept from the listing. It
  returns plain data (paragraphs in
  order, field codes, content-control tags, and whether the file has tracked
  changes or comments); `wordReferences.ts` in the package interprets it.
  Fields are tracked by their begin, separate and end marks across runs and
  paragraphs, so a code Word split and a bibliography spanning paragraphs read
  whole; everything inside a tracked deletion (`w:del`: text, fields, content
  controls, bookmarks), moved-away text and a text box's fallback copy are
  skipped, while the result still says the file has tracked changes. Comments, headers and footers are not read.
- Citations a reference manager inserted are read from their data: Zotero's
  `ADDIN ZOTERO_ITEM CSL_CITATION` field (or, in bookmark mode, the code kept
  in the custom properties `<bookmark>_1`, `_2`… of each `ZOTERO_BREF_`
  bookmark in the body), Mendeley Desktop's `ADDIN CSL_CITATION` field,
  Mendeley Cite's content control tagged `MENDELEY_CITATION_v3_<base64>`, and
  EndNote's `ADDIN EN.CITE` record in the code or, base64, in the field's
  `w:fldData` (the nested `EN.CITE.DATA` is the same data and is skipped).
  Each distinct work is one reference with the details the document holds.
  Works are told apart by the manager's own ID (Zotero's and Mendeley
  Desktop's address, Mendeley Cite's item ID, EndNote's database and record
  number); a work without one by its DOI, else by all its details, never by
  title and year alone (Mendeley Desktop's `ITEM-n` is the citation's
  numbering and is left out). A work is linked to the one Library record its
  Zotero item (by every address the citation lists for it, so a synced address
  after a local one counts) and its DOI or PMID point to: the item by library and key
  together (a zotero.org user library is the bare user ID in both, a group
  `groups/<id>`; Zotero on this computer reports a synced user's ID too and
  `0` before sync, while an unsynced document names its library
  `users/local/<key>`, a key Scient does not keep, so such items are linked by
  DOI or PMID only). A work several records answer to, or whose DOI or PMID a
  record it points to contradicts, is linked to none and named in a note;
  Zotero's `ZOTERO_BIBL` code gives the works left out of the list
  (`omitted`) and the count added without a citation (`uncited`). Without such
  citations the text is read against the list under the last reference
  heading, numbers or author and year. Both feed the same bookkeeping as a
  Markdown document (`citationBookkeeping`); Word findings carry no location
  and no fix.
- On a moved project both adapters resolve the Sources backend in read mode
  (`referenceCheckSources` in `ReferenceStores.ts`): a Library check reads the
  personal Library (none yet reads as empty; nothing is created or moved), and
  a document's unlisted keys are matched against the works this project cites
  under its own keys, snapshot-only pins included. Resolve resolves it in
  write mode, so a Library fix updates the Library record at the check's
  revision (`updateScientSourceMetadata`, credited to the actor) and refreshes
  the project's pins and bibliography. `.bib` fixes and ignores stay in the
  project.
- Identifiers go to `resolveSourceIdentifierBatch` in batches; lookups not
  started within 90 seconds count as unavailable and the report says it is
  incomplete. Retractions and corrections come from Crossref `updated-by`,
  published versions from Crossref `relation` or an arXiv record's DOI, both
  carried on `ResolvedSourceMetadata`.
- `referenceComparison.ts` holds the comparisons (different work, registry
  status, field differences). A single-source check before citing reuses them.
- A finding's `fix` is self-contained: a `.bib` fix names its entry by key,
  carries the field's current text and is refused as stale when the file no
  longer has it; inserted fields keep the file's line endings. An entry whose
  key repeats in the file gets no fix, and a fix for such a key is refused, since
  no stable name tells the entries apart. A Library fix carries the expected revision and goes through
  `updateScientSource`, credited to the actor; fixes from one check to the same
  source are applied together as one revision. Fixes exist only for registry
  values; identifiers, retractions and published versions are left to the
  author.
- Ignored findings are kept in `.scient/reference-check/ignored.json`, outside
  the Sources store; a linked `.scient` or `reference-check` folder is never
  read or written through. A finding ID hashes the checked file, the reference, the
  kind and the registry value, so a changed record is reported again.

## Collections, saved searches and bulk edit

`packages/scient-sources/src/collections.ts` owns
`.scient/sources/collections.json`; `organize.ts` holds its schemas and the
one filter model (text, tags, collection, type, PDF, study design, topic) that the panel list,
saved searches and `scient_sources_list` all compile through
`compileScientSourceFilter`, so a search means the same thing to a person and
an agent.

- Collections are stored apart from records and never rewrite them. Members
  are source IDs; a removed source keeps its membership and is only hidden, so
  restoring it from the trash restores its collections too. Reads project
  members onto the sources that exist.
- A collection may have a `parentCollectionId`, and that one a parent of its
  own, to `SCIENT_SOURCE_COLLECTION_DEPTH_LIMIT` (10) levels. The stored
  pointers are the tree. Creating or moving a collection is refused
  (`too-deep`) when the tree would get deeper or the collection would end up
  inside itself; levels are counted on the stored chain, deleted collections
  included, so a restore never makes it deeper. Filtering by a collection
  includes everything under it.
- Deleting a collection or saved search marks it deleted (the latest 50 are
  kept) so it can be restored. A deleted collection keeps its pointer and the
  ones under it keep theirs: readers show a collection under the nearest one
  above it that is not deleted, so the ones under a deleted collection show
  one level up and rejoin it when it is restored; nothing is rewritten. A
  restore is never refused. When a deleted collection is dropped for good,
  the ones under it are pointed at its parent.
- Creating a name that exists under the same parent returns that collection
  (the oldest, when two share the name) and adds the given sources, so a
  repeated agent request is harmless; rename and move refuse a name a sibling
  has. Two siblings share a name only when they arrived as two.
- `placeScientSourceCollections` is how a tree kept elsewhere arrives (Zotero,
  another Library, a project package). It takes the whole outside tree and
  the collections wanted, and in one locked change finds or makes each with
  the ones above it: the live collection with the outside collection's ID, or
  one that remembers it (`outsideIds`); else a live one with its name under the
  same parent that no other outside collection has taken; else a new one with
  that ID. A collection found by name remembers the outside ID, so a rename or
  a move here does not lose it. The whole tree is
  matched on every call in one order, so which same-named sibling has a
  collection made by hand does not depend on what was wanted. A collection
  the person deleted here is left out, or with `remake` made again as a new
  collection with a new ID beside it that remembers the outside ID, so the
  deleted one keeps its members and can still be restored. An outside
  collection under a deleted one that is not made again is made under it. One
  that cannot be made (500 collections, ten levels, a 200-character name)
  comes back with the reason.
- Every change goes through `organizeScientSources` (one action union shared by
  the `organize` HTTP endpoint and `scient_sources_organize`) under one write
  lock, credited with `updatedBy`.
- A collections file that cannot be decoded is reported as an `issue` on the
  overview and hides collections, but never breaks the source list; writes
  refuse instead of overwriting it.
- `bulkUpdateScientSources` applies tag (case-insensitive, existing spelling
  kept) and type changes as ordinary metadata revisions, one per source with
  one retry on a stale revision, then membership changes. Each source is
  reported; one failure does not stop the rest. The revisions go through
  `updateScientSourcesMetadata`: one lock and one scan of the store for the
  batch, duplicates looked up by identifier and title key
  (`sourceMetadataMatchIndex`), each source with the outcome
  `updateScientSourceMetadata` would give it alone. Bulk removal is the trash
  removal per source, with one Undo for the batch in the panel.
- A bulk edit keeps a receipt in
  `.scient/sources/bulk-edits/<batch-id>.json` (latest 250 kept): each updated
  source's type, custom type and tags before and after with the revision it
  replaced, and each collection's exact added and removed members with the
  `updatedAt` it wrote. The receipt is published before anything changes, so
  an unsafe or unwritable folder stops the edit first. Every source revision
  is then written ahead as a `pending` entry in one receipt write (a
  collection's inside its write lock) and all are refused if that fails; once
  made, the entries are finished in one more write. If finishing fails, the
  entries stay pending, the first changed source carries the message, the
  collection changes are not made and are reported as failed, and the result
  still carries Undo. A receipt with nothing in it is removed.
- The result's `undo.batchId` passed back as `{ undoBatchId }` (HTTP and
  `scient_sources_bulk_update`) reverses it, credited to the actor: a type is
  restored only while it still has the bulk value, tags and memberships are
  reversed as the recorded additions and removals (restoring the original
  order when the tags are untouched), and anything left as it is comes back in
  `conflicts`. A pending entry is checked first: still at the recorded
  revision (or an older `updatedAt`) means it never landed and is skipped;
  changed to something else is a conflict. Each restore is written ahead as
  `restoring` with the revision it replaces (the `updatedAt` it writes), the
  sources' restores together in one receipt write; on a retry, a source past
  that revision with the restored values (a collection at that `updatedAt`) is
  done, anything newer is a conflict and kept. Each entry gets `undoneAt` when
  done, the sources' in one write; failed entries stay open, so the same batch
  can be undone again and only what is left is tried. If a receipt write fails
  during Undo, the rest is reported as failed. The receipt itself is marked undone
  when no entry is left.
- `{ themes: [{ name, parent?, sourceIds }] }` is the same bulk edit for
  sorting sources into collections: each named collection (and its parent, at
  the top level) is found by name or created, then filled. A collection it
  creates is written ahead as a `created` receipt entry; Undo, working newest
  first, empties it and then deletes it, or keeps it and reports a conflict
  when sources or subcollections were added since.

## Study design and topics

`apps/server/src/scient/sources/SourceCategories.ts` looks them up and
`packages/scient-sources/src/categoriesStore.ts` keeps them in
`.scient/sources/categories.json`, keyed by source ID and apart from records,
so a lookup never makes a revision, a bulk-edit conflict or a history entry.
Each entry records the identifiers it was looked up by (`basis`); once a
source's DOI, PMID, arXiv ID or OpenAlex ID changes, the entry no longer
applies and the source is looked up again. A damaged file is treated as empty
and replaced, since it is derived data.

- Study design: PubMed efetch XML for the source's PMID, or for the PMID that
  esearch (`"<doi>"[aid]`, 20 DOIs per request) finds for its DOI, matched back
  by the article's own `ArticleIdList` DOI (never a reference's). Publication
  types decide first (meta-analysis, systematic review, randomized trial, case
  report, review), then the design MeSH headings (case-control, then cohort,
  prospective, retrospective or longitudinal studies), else `other`. The raw
  publication types and design headings are kept. Requests share the NCBI
  lane.
- Topics: arXiv's primary and cross-list categories, read from the same feed
  the resolver already fetched when a source is added by arXiv ID (seeded in
  memory, so no extra call), else one id_list request per 50; and the top
  three OpenAlex topics with scores from one `works?filter=doi:…|…` request
  per 50 sources (PMID or OpenAlex ID when there is no DOI), with the contact
  email as `mailto` through `metadataHttp`.
- A background pass (`scheduleSourceCategorization`, one per project at a
  time) runs when the overview is read, after an add, and after a metadata
  refresh, which forgets the source's entry first. It saves each chunk of 50,
  so a pass that stops resumes where it left off. A registry that cannot be
  reached sets `retryAfter` (6 hours) on what it left unanswered; what was
  answered is kept. Passes run only on a server built with the registry
  contact layer, so tests make no requests. They use no Accounts keys.
- Clients get a `categories` summary (study design, topic names) on each
  overview record; agents get the same on `scient_sources_list`, the full
  entry on `scient_sources_get`, and counts (with how many are still being
  looked up) on `scient_sources_collections`.

## Systematic reviews

`packages/scient-sources/src/systematicReview.ts` holds the review schema, the
action union shared by the `systematicReviewChange` HTTP endpoint and
`scient_sources_systematic_review_update`, and pure functions for the PRISMA
2020 counts, possible duplicate pairs and the Mermaid diagram;
`systematicReviewStore.ts` reads and writes one file per review under one write
lock.

- Review records are Library source IDs: each logged search's `sourceIds`
  plus `otherSourceIds`. Nothing is copied out of the Library, and a review
  never changes a record.
- Counts follow from the file, never from stored totals. Identified records
  are each search's reported `resultCount` (or its records when none was
  given). Overlap between searches, which the Library has already merged on
  import, plus records marked as duplicates are "duplicates removed"; results
  never brought in and records no longer in the Library are "removed for other
  reasons". Identified minus removed always equals the records reaching
  screening; `screened` counts only settled include or exclude decisions, and
  maybe or undecided records are reported as pending.
- Retrieval is its own append-only log (`retrieval`, optional so older files
  decode): every report included at title and abstract is sought, and its
  outcome is the latest `record-retrieval` entry (`sought`, `not-retrieved`,
  `retrieved`). Without one, a full-text decision means retrieved, except a
  full-text exclusion with the reason "Full text not available" (the older
  default), which means not retrieved; no decision means retrieval pending.
  The store keeps the two logs consistent: a full-text decision on a report
  recorded as sought or not retrieved also records it as retrieved, and
  recording sought or not retrieved reopens its full-text decision. Reports
  assessed, excluded and included count only retrieved reports.
- Screening is an append-only log; the latest entry per source and stage is
  the decision in force, so changes stay auditable; `clear-decision` appends a
  `cleared` entry that reopens the record without erasing its history. Full-text decisions apply only to records included at
  title and abstract. Every entry records `decidedBy`.
- Repeats are harmless for agents: creating a title in use returns that
  review, and logging the same database, query and date replaces that search.
- Possible duplicates are pairs with the same normalized title (12 characters
  or more), ordered by when each entered the review; decided pairs are left
  out. A review file that cannot be decoded, or whose `reviewId` differs from
  its file name, is reported in the list's `issues`, not fatal; reading or
  changing it by ID fails instead. Writes go to the file that was read and
  validated, never to an ID taken from its contents, and a new review is
  created exclusively. Every directory from the project root to `reviews/` is
  checked for symlinks before any read or write (`assertScientProjectDirectory`).
  Deleting is a soft delete that `restore-review` undoes.
- The built-in `systematic-review` skill tells agents how to use these tools
  and that agent screening is not independent dual screening.

## Reference files

`packages/scient-sources/src/bibliography/` reads and writes BibTeX/BibLaTeX,
RIS, CSL-JSON and EndNote XML as pure functions with no new dependency (a
small XML reader handles EndNote). Every parser yields format-neutral entries
that keep the citation key (normalized by `citationKeys.ts`), the entry's note
(written to the record's `note`: the project note on a project store, the
personal note on the library, since imports pin without a pin note) and, per
entry, the source fields that have no Scient field (`notKept`).
Entries that cannot be parsed are skipped with their line, so one damaged
entry does not lose the file. `planBibliographyImport` turns a parse into
candidates: it drops empty entries, repeats within the file (same content or
same work-level identifier) and entries already in the Library, and only then
takes the first `SCIENT_SOURCE_IMPORT_ITEM_LIMIT` new ones. An entry counts as
already imported when a record has the source ID the store derives from its
deterministic source key (`scientSourceIdFor`), whatever its metadata, and the
store reports such a repeat as a `same-origin` duplicate. Importing the same
file again therefore continues a large file instead of re-processing the first
batch. The BibTeX reader bounds `@string` expansion (256 Ki characters per
value, 16 Mi per file) and reports entries past it as unreadable; LaTeX
decoding and XML traversal do not recurse on plain nesting. Field provenance is `file` with `sourceField` `<format>:<field>`.

The server adapter (`BibliographyFileAdapter.ts`) bounds a file to 32 MB,
falls back to Windows-1252 when a file is not valid UTF-8, stages the batch as
one JSON file under `.scient/sources/staging/files/<operationId>.json` with its
report, and starts an ordinary durable operation (`adapter`/`intake` `file`).
Advancing reads candidates from that stage; the stage is removed when the
operation settles without failures or is cancelled, and kept for retry while
failed items remain. File imports record verification `unchecked` with their
DOI or PMID, or `unverified` without one: the identifiers are the file's, not
the registry's. Agents import a project-relative file with
`scient_sources_import_file`, which runs the same operation to completion;
files inside `.scient/sources` are refused. Adapter error messages are written
for people, while filesystem errors (which can carry host paths) are replaced
before they reach a model.

Linked files (BibTeX `file` in JabRef, Zotero and Mendeley syntax, RIS
`L1`/`L4`, EndNote `pdf-urls` including `internal-pdf://` under the library's
`.Data/PDF` folder, and `file:` URLs) are resolved when the batch is staged.
A PDF is attached only when its real path is inside the project (outside
`.scient`) or inside the reference file's folder; relative paths start from
that folder, else the project. Agents pass the project file's folder; the
upload route uses `sourcePath` only when the client is on the server's computer
and the named file holds exactly the uploaded bytes, so a client cannot name an
arbitrary folder. A filesystem root is never used as the folder. Up to
`SCIENT_SOURCE_LINKED_PDF_LIMIT` real paths per entry are staged; advancing
uses a path only if it still resolves to itself, passes the first through the
ordinary PDF intake (hash, validation, PDF duplicate check) and attaches the
rest with `attachScientSourcePdf`. Every other link is reported in `notKept`
under its field with a `reason`; the report's `linkedPdfCount` and the agent
result's `pdfsAttached` count what was attached.

Export (`exportBibliography`) writes the Library or a selection under each
record's citation key; a record without one gets a free key from the same
rules for that file only. Project notes are excluded unless requested.
`exportBibliographyFile` reads the written file back and returns `notKept`:
identifiers, the source type, each further detail (`more`, by its plain name;
two dates agree when they cite the same, so a time of day left off is no
loss and a range cut to its first year is), a creator the file does not name
("Some creators") and one it names under another role ("Creator roles"),
compared by the words of the name. An abbreviation equal to the container's
title is carried by the title. A report's own number is written as the
format's number and its issue always as the issue, which is how the readers
take them. The CSL-JSON reader reads every name variable Zotero's roles are
cited under (`NAME_ROLES`, from `ZOTERO_ROLE_CSL`), so a director written
comes back a director. arXiv IDs go to RIS
`AN` and EndNote `accession-num` as `arXiv:<id>`, PMCIDs to RIS `C2` and
EndNote `custom2`, and preprints to `M3`/`work-type` `Preprint`.
`scient_sources_export` writes a project file atomically and replaces an
existing file only with `overwrite`. It refuses paths outside the project,
`.scient/` and the managed `references.bib`/`references.json`, checked on the
requested path and again on the destination after resolving its folder's
symlinks, ignoring case on macOS and Windows.

## Zotero boundary

One reader (`ZoteroLibraryReader.ts`) works over two transports. The local
transport (`ZoteroLocalAdapter.ts`) uses Zotero's read-only local API v3 at the
fixed loopback endpoint `127.0.0.1:23119`, plus Better BibTeX's local JSON-RPC
`item.citationkey` for keys an item does not carry itself. The web transport
(`ZoteroWebAdapter.ts`) reads and writes the key owner's personal library, or a
group library, at `api.zotero.org`. Neither scans Zotero's database or accepts arbitrary hosts.
Responses are size-bounded and decoded through explicit schemas. Besides the
socket's idle timer, each request has one wall-clock budget from before it
connects through every redirect to its last byte (`withRequestDeadline` in
`nodeHttpResponse.ts`): 60 s for zotero.org, 10 minutes for a zotero.org file,
30 s for Zotero on this computer. Past it the request and the file stream are
aborted, the temporary copy is removed and the item fails, ready to retry;
mapping lives in `ZoteroItems.ts`.

The zotero.org key comes from Accounts (`ZoteroAccountKey.ts`): the newest
API-key account whose site is zotero.org or whose variable is `ZOTERO_API_KEY`.
Off always stops its use. For agents, the global agent switch and the account's
project scope apply and Ask counts as allowed, as for connector bindings: the
saved key is the user's approval. Each use is recorded in Accounts activity
without the value. The key is read on the server, sent only to
`api.zotero.org` (file redirects drop it), and never appears in tool output.
Key checks (`/keys/current`) are cached for five minutes by key digest; writes
check again.

Without a requested connection, the status check prefers Zotero on this
computer and falls back to zotero.org when a key works; the chosen connection
travels with browse, preflight and import requests, and a zotero.org import is
recorded with the `zotero-web` operation adapter so resumed steps read the same
library. Local item keys and zotero.org keys name the same items in the user's
personal library (local library ID `0` and the zotero.org user ID are the same
library).

### Group libraries

Groups are listed from `/api/users/0/groups` locally (Zotero answers
`{ data: [...] }` with the groups it syncs) and from `/users/<id>/groups` on
zotero.org, keeping those the key's `access.groups` (`all` or the group ID)
lets it read. A group reads from `/api/groups/<groupId>` or `/groups/<groupId>`;
the local API takes the zotero.org group ID and resolves Zotero's internal
library ID itself. The status endpoint carries `groups` when ready, and browse,
collections, preflight and both import requests take an optional `groupId`; the
import operation stores it (`zoteroGroupId`) so resumed steps read the same
group. A group item is linked with `libraryId` `groups/<groupId>` (My Library
keeps the bare user ID) and gets source key `zotero-group-<groupId>-<itemKey>`,
so a group item and a My Library item with the same key are two records and
same-origin duplicate checks compare library and key. Refresh opens one
transport per library found in the sources' links. Better BibTeX names group
items `<libraryID>:<itemKey>` with Zotero's internal library ID, which the local
API never shows; it is taken from `user.groups` when exactly one library there
has the group's name, otherwise group citation keys come only from the item.
Group files on zotero.org follow the key's group read access (keys have no
separate group file switch).

Connection states distinguish ready, access disabled (or a refused key),
incompatible API, malformed response, and unreachable. The local API alone
cannot honestly prove whether an unreachable Zotero installation is absent or
merely not running, so the product does not invent that distinction.

Library pagination advances by the number of raw Zotero items received, even
when notes, annotations and attachments are filtered from the Scient view.
Import re-fetches each selected item with all its children immediately before
storing it. Child notes (HTML) become the source note as Markdown
(`ZoteroNoteMarkdown.ts`, a pure converter over `parse5`): headings, links,
lists, quotes, tables, code, bold, italic and strikethrough; an embedded
citation and Zotero's math as their text; text escaped so a typed `*` or `#`
stays a character; images left out and counted. Several notes are one note,
each under a `##` heading that is its first line, ordered by that line as
Zotero's own list is. A note holds 100,000 characters: blocks are added while
they fit and the rest is left out and listed (`note-cut`). The notes as
Zotero wrote them go into the source's Zotero file (`notes`, by item key,
without the bytes of embedded images): every note's sha256, and its HTML while
the notes fit 1,000,000 characters and the 2 MiB serialized sync-file limit by
whole notes; a note past either limit keeps only its digest and is listed
(`note-cut` named `original`) on import and refresh. A backup, a restore and
a join carry them; a project package does not, and neither does a note given
to a source that was already here.
Every stored or linked PDF is copied (the first with
the record, the rest attached), and a PDF Zotero cannot provide is skipped
rather than failing the item. zotero.org PDFs are streamed to a temporary file
that is removed after import. Identifiers Zotero keeps in Extra (PMID, PMCID,
arXiv, DOI for types without a DOI field) and the citation key (Zotero's field,
then Better BibTeX's `Citation Key:` line, then Better BibTeX's JSON-RPC) are
read; S2's key rules keep it.

**Highlights and comments.** Zotero keeps them as annotation items under a
file. zotero.org counts them on the file (`meta.numChildren`) and lists them
as its children, so one request is made for each file that has some. Zotero
on this computer counts none and lists only notes and files as children; a
search by the reference's key (`/items?itemKey=<key>&itemType=annotation`)
reaches its files' annotations, one request for each reference that has a
file. `readZoteroItemWithChildren` adds them to the children, and
`zoteroItemMaterial` reads them (`annotations`: kind, page from
`annotationPosition`, text, comment, colour). For each PDF copied, the
import places them on the record's PDF (`bringZoteroAnnotations` and the pure
`placeZoteroAnnotations`, `ZoteroAnnotations.ts`): a highlight or underline
whose text `anchorPdfQuote` finds once on its page becomes a highlight
(`ann_zotero_user_<id>_<key>` or `ann_zotero_group_<id>_<key>`, from the
library of the source's Zotero link: a key is unique only in its library, and
the link keeps the library as it was at import, so Zotero here signing in to
sync, which turns its `0` into the user ID, does not bring each highlight
twice; by the user, at Zotero's date, the comment as its note, colour and
underline kept). One found more than once there is not placed:
Zotero's sort index counts characters in its own reading of the page, which
nothing ties to Scient's. Everything else is kept in the PDF's `unplaced`
list, whole: a comment longer than a highlight's note (8,000 characters)
goes there too, and one whose quote or comment is longer than that list
holds (100,000 characters) is not brought and is counted as `highlights`
named `too-long`. The source's Zotero file keeps which PDF
here each Zotero file with highlights is (`pdfs`, attachment key to sha256,
hashed before the import lets the copy go), so a refresh brings new ones onto
the same PDF; a PDF not in it (imported before, or without highlights then)
is learnt at the refresh that finds some on it, by reading that file from
Zotero once more and hashing it.
Highlights are written last, after the Zotero file, so a failure leaves the
rest saved: "not brought" counts them as `highlights` named `later`, and a
refresh retries.
A refresh that adds some lists `highlights` among its `changedFields`, and
its item's `notBrought` says, as an import's does, how many it added without
placing (`unplaced`), how many are on a Zotero file with no PDF here
(`no-file`: a PDF removed here is not attached again for them) and how many
were too long to keep (`too-long`); the refresh dialog lists them under "Not
brought from Zotero" (`notBroughtBySource`, shared with the import summary),
and the agent's refresh result lists such a source even when nothing changed.

Zotero collections are intake scopes when browsing, and arrive as a tree. A
Zotero collection's ID here is a hash of its Zotero library and key
(`zoteroCollectionId`; the library as the collection reports it,
`zoteroLibraryId`: `groups/<id>`, or the user ID, which Zotero on this
computer gives only when it is signed in to sync and otherwise reports as
`0`), so every import, part and restart finds the same collection with no
stored map, and two accounts' collections stay apart. When a scoped import
begins, the scope's collections are placed (`makeZoteroScopeCollections`: the
chosen collection, its subcollections when included, the ones above them;
empty ones too) without remaking what the person deleted here. Each imported
item then joins the collection of every Zotero collection it is in, with
`remake`, so a deleted one comes back only for a reference filed in it. A
collection problem
never fails the import: what could not be made or filled is a `collection`
entry of "not brought" (`unmade` on the operation, `unfiled` on the item, or
`unread` when Zotero did not list its collections). A refresh reads details,
notes and PDFs and never refiles.

**Every bibliographic field has a place.** A record's `more` is a small map
from a CSL variable to text (`sourceMore.ts`: the closed list of names, each
text or a date, with the word a person sees; at most 40 entries of 2,000
characters, `extra` 10,000; an entry that does not fit is left out whole and
listed, never cut). `zoteroSchema.ts` is Scient's own statement of the facts
Zotero publishes for apps at `api.zotero.org/schema`: a type's own name for a
general field (`caseName` is a title), where each general field goes (one of
the record's own fields, or a `more` variable), the CSL variable of each
creator role, each type's primary role, and each type's CSL type.
`pnpm check:zotero-schema` in `packages/scient-sources` compares it with
Zotero's current schema. `zoteroBibliographic` (`ZoteroItems.ts`) applies it:
general names first, the first field to want a place gets it, a line of
Extra that names a field fills it when the item has none, and whatever has no
place of its own (a field Zotero has no CSL name for, a field whose place
was taken, any other line of Extra) is kept as a line under `more.extra`.
`zoteroExtraLines` is the one reader of Extra, for the import and for Send.
A line that names a creator role (`editor: Family || Given`) adds that
creator; an identifier or citation-key line leaves Extra only when the
record took that very value; a talk's or a recording's `place` is its
`event-place`, on import and on Send.
`cslJsonItem` writes every `more` entry but `extra` as its CSL variable (a
date or a range of two by its parts, "circa 1850" and "Spring 2020" with
CSL's `circa` and `season`, an unknown month or day `00` left out, any other
text whole as a literal; the source's own date is read by the same
`cslDateFromText`, and falls back to its beginning or its year),
every creator under its role's variable (a film's director stays its
director; only a primary role CSL has no variable for, a program's
programmer, is the author), and the CSL type of a
Zotero type name kept in `customType`; a typed field always wins over a
`more` entry of the same variable. `software`, `presentation` and
`manuscript` are source types.

`more` is part of the editable metadata. Omitted, an edit keeps it (so a
caller that does not know it changes nothing); given, it replaces the whole
map, and an empty map removes the part. Validation refuses a name outside
the list and text too long, so an edit never drops an entry. Each entry has
its own provenance line (`more.<name>`: who last set or cleared it), which
is what a refresh will compare. A revision lists the change as `more`; a
revert restores it. The editor's "More details" shows a row per entry by its
label and adds one from the list; the details view lists them; an agent
reads `more` in a source's detail and may pass it in `scient_sources_update`
(the tool's wording is unchanged; its evals are owed with H6).

Refresh merges `more` entry by entry (`mergeMore` in `ZoteroRefreshPlan.ts`)
with the same three-way rule as a field: Zotero's change is taken unless that
entry was set or cleared here (its `more.<name>` provenance), in which case
it is kept and reported as one conflict on `more` naming the entries; what
Zotero did not change is never taken, also under "Use Zotero's"; an entry
Zotero lacks never clears one here. A base written before `more` existed has
none, so every entry of Zotero's counts as changed and comes in. Only the
entries taken become Zotero's in the provenance.

Send asks zotero.org what the item type accepts (`itemTemplate`:
`/items/new` and `/itemTypeCreatorTypes`, once per type and library object)
and `zoteroDataFromRecord` writes each general field under the type's own
name for it (`fieldFor`: a case's title is `caseName`), each `more` entry to
the type's field for its variable, and one the type has no field for as a
line `variable: value` in Extra, which Zotero reads as that field. Lines kept
under `more.extra` go back as they are, except one that names a field the
type has. A creator role the type lacks becomes its primary role. When
zotero.org does not answer, the earlier short list of fields per type is
used and every `more` entry travels in Extra. For an existing item the fields
are the ones Zotero sent for it (`fieldNames`).

Two sources with the same title, lead creator and year whose `edition`
numbers or `version` texts differ are not a possible match
(`sourceEditionsDiffer`), at intake and in the Library's duplicate finder;
only where both name one. The join's "details differ" includes `more`, one
row per entry.

Reference files carry `more` both ways. `BibliographyEntryBuilder.setMore`
keeps the first value for a name and reports a second one, or one too long,
as not kept. Each reader has a table from its own field to the variable:
BibTeX and BibLaTeX (`edition`, `address` or `location`, `series`,
`pagetotal`, `volumes`, `shorttitle`, `shortjournal`, `venue`, `eventdate`,
`urldate`, `origdate`, `version`, `chapter`, a thesis's or report's `type`,
an `eventtitle` that is not the container), RIS (`ET`, `CY`, `T3`, `NV`,
`ST`, `M1`, `M3`, `SE`, `CN`, `Y2`), EndNote XML (`edition`, `pub-location`,
`num-vols`, `work-type`, `section`, `call-num`, `access-date`, the third and
short titles) and CSL-JSON (every variable of the list). A report's `number`
is its own number, not an issue; a book's `number` beside a `series` is its
number in the series. The writers emit the same fields, so a book and a
report come back from every format with what they had
(`bibliography.test.ts`). `software`, slides and `manuscript` entries are
read as those types.

**What was not brought.** `decodeZoteroRawItem` lists every non-empty text
field Zotero sent (`fields`) before the item's schema drops the ones Sources
does not read. `zoteroFieldDispositions` gives each one of three places:
brought into the record, not brought, or not content (Zotero's bookkeeping,
and fields read elsewhere). `zoteroItemMaterial` turns the second into entries
(`notBrought`, each a `ScientSourceNotBrought`: a kind, a name,
a count) and adds what else an
item holds that does not come: related
items, automatic tags (brought as ordinary tags), files that are not PDFs,
link attachments, PDFs past the tenth, images in notes, notes that are cut,
and the highlights on files that are not copied (`highlights`, name
`no-file`). The import adds PDFs Zotero could not hand over, with their
highlights (`no-file`), and the highlights it kept without a place on the
page (`unplaced`), and stores the entries on the operation's item; a scoped
import also counts the notes and files in the scope that belong to no
reference (each once, also when filed in two collections) and stores them
on the operation, or says that Zotero could not be asked
(`alone-uncounted`), never zero. `summarizeNotBrought` adds one line for the
references a Zotero import skipped because the same work was already here
under another origin, by its identifier or its PDF (`already-here`): nothing
of Zotero's copy was taken, except that a certain match (one source) whose
source here has no note receives Zotero's notes as its note
(`addNoteToSourceAlreadyHere`). A possible match is not in that line; the
summary asks the person to review those.
`summarizeNotBrought`
and `notBroughtName` (`packages/scient-sources/src/notBrought.ts`) add them up
and name them for the panel's summary and for the agent's import result alike.
The finished operation's file stays on disk, so the list outlives the summary:
an import's line in Recent changes carries how many kinds it has, and
`recentChanges` with `notBroughtOfImport` (`listScientLibraryImportNotBrought`)
returns it with the sources each line concerns that are in the Library now.
`ZoteroFidelity.test.ts` holds the rule on 42 real references of every Zotero
item type (a recorded public library, bibliographic details only): every field
and every child is brought, listed, or bookkeeping, and the list of what is
not brought is a snapshot that later work may only shorten.

**A scope larger than one operation** is imported as a run of parts
(`beginZoteroScopedImport`, `beginZoteroRunPart`). The first part's operation
ID is the run's ID; part N is `<runId>-N` (`readSourceImportParts`), so the
parts on disk are the record of the run and no list of keys is frozen in a
file. Each part lists the scope again by its keys alone
(`listZoteroScopeItemKeysWith`: Zotero answers `format=keys` whole, so a
listing is two requests for each collection path whatever the size: all but
files, less the notes that stand alone), leaves out items that already have a
source here from that Zotero library and items an earlier part handled
(anything but pending), takes the first 500 of the rest and writes `run` on
the operation (run ID, part number, how many remain, the scope). The next
part is begun with the run's ID alone (`continueZoteroImportRun`): the scope,
the Zotero library, the connection and the project it pins into are read
from the first part's record, not asked again. Asked while a part runs, it
returns that part; asked when nothing is left (what remained left the scope
in Zotero), it records that on the last part (`endSourceImportRun`) and
returns it, with no error. Stopping a part adds what it never reached to
`run.remaining`, and a later part takes those items. The panel begins the
next part when one completes with something remaining (`runZoteroScope`),
also for a part that was under way when Scient closed (`resumeImport`), shows
the parts as one import (`wholeRun`; the finished parts of the run on screen
are kept in the hook, so a stopped part stays shown with them), and after a
stop offers "Import the rest". The request to go on is its own shape of
`ZoteroScopedImportRequest`: `{ root, continueRun, retryFailed? }`, passed
through the client layer whole. `retryFailed` ("Try failed items again" in a
run) makes the next part take the references earlier parts failed on; a
reference a later part took again counts once, as that part left it
(`wholeSourceImport`, `wholeRun`). After a restart the panel's summary counts
from the part it resumed; the record counts all of it. An agent's import
returns `remaining` and `runId` and goes on when called with that `runId`
alone; when a person stopped the part it returns no `runId`, so it does not
go on by itself; a part of a run lists only the references that need a look.
Each receipt of a part carries `runId`; `listScientSourceImports` and
`readScientSourceImport` add a run's parts up, so Recent changes shows one
import under the run's ID, with its sources, its failures and its "not
brought" list over all parts, and `remaining` when its last part is not
running and something is still to come: the line then offers "Import the
rest". A scope of 500
or fewer is one operation as before, already-imported items included as
skips. Scope discovery is capped at 100,000 references and fails with a
request to choose a smaller scope above that bound. Send takes at most 500
sources at a time and says so instead of leaving the rest out.

**Refresh** (`refreshZoteroSources`) reads named sources again as asked.
Without names it reads every source that came from Zotero, of `among` when a
project's sources are meant (its other sources are not reported as failures),
in ID order; with `after` it reads the batch of 200 that follows that source
(null: from the first) and returns `total` and `next`, so a source added or
removed between batches moves no other. The panel asks batch after batch and
shows how far it is; closing the dialog stops asking and keeps what was
read. In a project the route gives the project's pins as `among`; with
`allLibrary` (the panel shows the whole Library) it gives none, and every
Zotero source of the Library is read. Without `after` (an agent) more than
500 is refused with a sentence. Collection and whole-library actions skip the separate preflight
screen; each item is still validated, duplicate-assessed and committed by the
normal importer, and exact or possible matches are skipped. A zotero.org
preflight does not hash PDFs (that would download every file); identifier,
origin and metadata duplicate checks still run.

### Refresh and Send to Zotero

`ZoteroSync.ts` keeps, per source, what Zotero held at the last import,
refresh or send in `.scient/sources/sync/zotero/<sourceId>.json`, apart from
the record. Refresh (`ZoteroRefreshPlan.ts`) is a three-way merge against it:
a field Zotero changed is taken unless it was edited here (field provenance
`user` or `agent`), in which case the value here is kept and reported as a
conflict. A conflict keeps its old merge base, so it is reported again until
the user takes Zotero's value (`useZotero`) or keeps theirs (`keepLocal`).
Empty Zotero values never clear a field; tags merge as additions and removals;
new PDFs (by attachment key) are
attached; the record's Zotero item version is updated; an item gone from Zotero
is reported and left alone. The note is written against the note the merge
read, so an edit elsewhere in the source does not refuse it; when the note
changed here meanwhile the source is reported stale and no base is written.
Without a sync file (sources imported before this
existed), every difference counts as a Zotero change. The citation key is never
changed by a refresh.

From Zotero 10, the local API counts versions in its own database, unrelated to
zotero.org's, and names the database in `Zotero-Server-ID`. Earlier Zotero
reports zotero.org's versions and sends no such header. The link and the base
keep the ID as `zoteroServerId`, and versions are ordered only within one
database. Each database may also lag behind the others until Zotero syncs, so
the base's `versionsRead` holds the item's version when last read or written in
each. A copy still at that version, or not dated later (`dateModified`), with
other details than Scient last read, looks older (`looksOlder`): Refresh leaves
the source as it is, reports it as stale with `olderCopy` and asks to sync
Zotero. An equal date in a database read before is a change when its version
moved, since Zotero does not date every change (a renamed tag). Dates come from
different computers' clocks and can mislead, so the person may take that copy
(**Use Zotero's copy**, `olderCopy` in the request, for named sources only, and
not offered to agents); the
usual merge then applies, and edits made here are kept.

The note has its own rule, because the text here is a conversion of Zotero's
HTML. The base holds `note`, the text Scient last wrote from Zotero, and
`notes`, the digest of each of Zotero's notes. The note is untouched when it
equals `base.note` (with no base: when it is empty or equals the plain text an
earlier import would have made, `legacyNote`). Zotero changed when its notes'
digests differ from `base.notes` (whether or not their HTML was kept) and its
Markdown from `base.note`; for a base without `notes`,
when `legacyNote` differs from `base.note`. An untouched note takes Zotero's
Markdown, which is also how an earlier import's plain text becomes Markdown;
an edited one is kept, and reported only when Zotero changed. An open clash
keeps its base, and with no base stores `note: null`, never the note here,
which would read as untouched at the next refresh and be replaced.

Send to Zotero (`ZoteroWrite.ts`) is one way and needs the zotero.org key with
write access. A source without a Zotero item is created with a write token
derived from its project, ID and revision (a retry creates nothing new), with
the source note as a child note, and the source is linked to the new item. A
linked source is patched with only the fields that differ, using the item's
own field set and `If-Unmodified-Since-Version`; if the item changed in Zotero
since Scient last read it, nothing is sent and the user is asked to refresh.
What Scient last read is the link's `zoteroDigest`, a digest of the item's
details, not its version, and it is read again just before the write in case a
refresh moved it. A link saved before digests were kept may hold a version of
any database, so the user is asked to refresh once first; a second library's
link, which Refresh does not read, still goes by its version. A clash of details
that Refresh reported marks the link (`zoteroClash`), and nothing of the source
is sent, to any library, until it is settled, or the item is gone from Zotero.
Restoring an earlier revision keeps the current links, so neither the mark nor
the digest goes back with the details. A Send leaves the item's
own `citationKey` field and the types of its tags as they are, and sends the
unchanged entries of a list as Zotero holds them (`asZoteroHolds`).
The base then moves only by what the Send wrote: to Zotero's item as read back
when it is still at the version the write left it at (else the earlier base
stays and the link keeps that version, so Zotero's change is seen by the next
Send and brought by Refresh), keeping the earlier base's notes for an item that
was only patched. A Send to an existing item whose base is another item's (a
source linked to two libraries) stores `note: null` without `notes`, so Refresh
treats that item's notes as new; only a created item's notes, which the Send
wrote, become the base. The link is written against the record as it is then, so an
edit made during the Send keeps both.
Empty values here are never sent. Extra keeps its unmanaged lines and carries
the citation key and identifiers without a Zotero field.

With `pdfs` (the panel's **Include PDF**, off when the panel opens and held in
`useZoteroSync`; the agent's `pdfs` input) each PDF of a source whose item was
created, updated or found unchanged is sent by `sendPdfs` after the item's
attachments are read once. One `sendPdfs` runs at a time for each Zotero item
in the server process (`oneSendPerItem`, keyed by library and item key): two
overlapping Sends would both read no attachment and each make one. A Send from
another computer is not kept out. A stored attachment with the PDF's MD5 means Zotero
has it (`in-zotero`). A `linked_file` attachment with the same file name (its
`filename`, or the last part of its `path`) is not uploaded over: Zotero keeps
only a path for it, so the name is all there is to compare. A personal library
whose key lacks the `files` permission is not asked. Otherwise the documented
upload runs (`ZoteroWebLibrary.uploadFile`): an `imported_file` attachment is
created under the item (a fresh write token each time, since Zotero refuses a
token used within 12 hours and a refused attachment is made again on retry);
`POST /items/<key>/file` with MD5, name, size and modification time and
`If-None-Match: *` authorises it (`exists` ends it: Zotero holds the bytes);
the bytes are streamed from disk between Zotero's `prefix` and `suffix` to the
storage address it names, which never receives the API key
(`ZoteroWebHttp.upload`); `upload=<uploadKey>` registers it. On 403 or 413 the
attachment this send made is deleted again (`If-Unmodified-Since-Version`), so
Zotero shows no empty attachment; any other stop leaves an attachment without a
file, which the next send finds (`imported_file`, same name, no MD5) and fills
instead of making another. No local record of phases is kept. Each PDF's result
(`sent`, `in-zotero`, or `not-sent` with the reason) is in the item's `pdfs`;
the details are sent either way. Highlights are not sent. Whether a person
stores files with WebDAV is not visible to the API; uploads always go to
Zotero's own storage.

Without a `groupId` sends go to My Library. With one, the key is checked again
and the group must be writable: the key's group `write` and the group's
`libraryEditing` (`members`, or `admins` with the user as owner or admin);
otherwise the send is refused before any write. A source linked to a different
library than the target is created anew there and relinked; Zotero's own items
are never moved.

Agent tools `scient_sources_zotero_browse`, `_import`, `_refresh` and `_send`
give agents the same power (browse returns `groups`; browse, import and send
take `library`, a group ID, defaulting to My Library); their messages pass through only Zotero's own
explanations, never local paths.

## Operations and recovery

An import operation records its adapter and a bounded selection of unique
adapter source keys. Zotero uses its library/item identity; direct PDFs use an
immutable upload identity and retain their content hash separately. The
coordinator advances one pending item at a time. Each record/PDF unit is
durable before its operation item is marked imported. Replaying an operation or
item is safe because exact origins and content are assessed again. Within one
operation, the store reuses a record snapshot only while the records directory
fingerprint remains unchanged. Another source import, edit, or removal
invalidates that snapshot before the next item, avoiding repeated full-ledger
scans without making an in-memory cache authoritative.
Coordinator lane keys and store paths both use the canonical project root, so
filesystem aliases cannot create parallel lanes for the same operation.

The UI may stop after the current item. Completed work remains in the project;
pending items remain explicitly unprocessed in the cancellation receipt. An
operation left running with no pending items is finalized during the next
overview inspection. Recovery finalization re-reads and settles the operation
under the same operation lock used by progress updates and cancellation.
Long-running operations use a compact progress surface while leaving the
project ledger visible and usable.

The web continuation driver is independent of the mounted Sources panel. Once
an operation begins, navigating away only detaches presentation updates; the
same durable server operation continues to advance. A renderer-level registry
deduplicates continuation attempts when Sources is reopened while that work is
still active. If the renderer, app, or connection stops, no state is invented:
the persisted running operation is shown on the next overview and can be
resumed from its next pending item.

Only one import operation may be running for a project in an environment
server. Concurrent begin requests are serialized, same-ID replay remains
idempotent, and a new operation is accepted after completion or cancellation.
`operations/active` names the operation last made running (a new import or
running failed items again), written under the `active-operation` lock before
that operation; it is active only while it reads back as `running`, and a
damaged operation file (which no step can continue) never blocks the Library or a
new import. The pointer is a hint: only one marked `alone` (nothing else was
running when it was written) lets a settled import mean "none running" without
reading past operations. Any other pointer (none, an older version's, or one
written beside other running imports a pre-pointer store left) leads to a scan
once its import settles; admission and Retry write the pointer again, and reads
reuse a scan until the folder changes.
The current store assumes the normal application ownership model of one
environment server writing a project at a time. The filesystem remains durable,
and the normal single-server write paths invalidate cached snapshots. True
multi-process writers would require an explicit cross-process locking protocol
rather than a larger in-process map.

## Full text

Full text is derived data keyed by PDF `sha256`, never part of a record, so
several sources sharing one PDF share one text file and no record revision
changes when text is extracted. `packages/scient-sources` owns the stored
shape and pure search (`/full-text`) and its filesystem store
(`/full-text-store`); the server owns extraction (`SourceFullText.ts`).

- Each page is stored in the reader's text profile
  (`PDF_TEXT_PROFILE`: raw pdf.js item strings, a newline after `hasEOL`
  items) with its view box, rotation and user unit, so stored offsets and
  reader quotes describe the same text. A test pins the two profile names
  together.
- A background pass starts when the Library loads or a full-text tool runs. It
  parses one PDF at a time across all projects and yields between pages, since
  pdf.js shares the server's event loop. Library-wide search never waits for it
  and reports `pending`; reading one source's text or checking a quote against
  one source extracts that PDF on demand through the same lane.
- An unreadable PDF is recorded as `failed` and retried only after the pdf.js
  version changes. A text file that does not decode is treated as missing and
  extracted again. Text whose PDF file is gone from `files/` is pruned; text of
  a trashed source stays while its PDF does.
- Writes are atomic and every directory below the project root is checked one
  segment at a time, so a symlinked `text/` folder cannot redirect them.
- Extraction reads the PDF through `readScientSourceAttachmentPdf` (store):
  the canonical path must be the attachment's own path inside the project (no
  symlinked file or folder), and the bytes are read once and must have the
  attachment's size and `sha256` before pdf.js sees them. Any other PDF
  (annotations of a project file) goes through `readScientSourcePdfBytes`
  with its expected hash.

Reading one source's text (`scient_sources_read_text`) returns whole pages from
`fromPage` up to `maxCharacters` (default 12,000, at most 30,000) and the
`nextPage` to continue from. A page is never cut: one longer than the budget
comes back whole and alone. The sizes keep one result small enough for the
providers to pass inline instead of saving it to a file; none of the providers'
inline limits is stated in this repository or `.repos/`, so these are the
planned defaults rather than measured values. The tool is strict: an unknown
parameter (`page`, `pages`, `offset`) is refused with the accepted names, because
Effect's MCP server otherwise drops unknown keys and the agent reads page 1.

Search is a pure-JS scan of cached, folded page text rather than SQLite FTS5:
the text is project data in project files, while the server's SQLite holds app
state, and a second persistent index could drift from the files. Folding
lowercases, strips accents and punctuation and joins line-end hyphenation.
Terms score by rarity across PDFs and repetition inside a 360-character window,
quoted phrases are required, and terms of four or more characters also match as
prefixes. Ranking picks the window; the range sent to the reader is the
tightest occurrence inside it: the query's terms in order as a contiguous
phrase when the window holds one, otherwise the shortest run covering every
matched term. The passage shown keeps the window as context. The reader
verifies a stored selector exactly when the live page's text hash, geometry,
quote and context agree, whichever PDF.js version stored it (the server and
the reader pin different versions); otherwise it relocates by text or refuses,
and its notice does not claim the page changed. The cache is keyed by hash, since stored text never changes for a
hash, and bounded by entries and by cost: characters plus a fixed charge per
page and per entry. Text with no characters (a scan) is cached without pages.
A Library filter is sent as `sourceIds` and applied before ranking and the
result limit.

Quote checking matches verbatim first, then after folding spacing, ligatures,
quote marks, dashes, and line-end and intra-word hyphens on both sides. A
quote may span consecutive pages that have text; an empty page (unread, cut by
the size limit or blank) or a gap in page numbers ends the run, so text on
either side is never joined. Pages are joined by a line break that is not
stored, so a match across pages is `normalized`, never `exact`. It returns the
stored text with its page offsets and context, and calls a repeated quote
ambiguous instead of choosing one.
OpenAlex full text is not used: its content downloads need a key and are paid
per file.

### Answering from the Library

The Library awareness block (`buildScientLibraryAwareness` in
`apps/server/src/provider/ScientAwareness.ts`, sent with `sources:read` in a
verified project) carries four standing rules for literature questions: answer
from the papers' full text (`scient_sources_search`,
`scient_sources_read_text`), not memory; give the paper and page for each
claim; check quotes with `scient_sources_quote_check`; say when the Library
does not answer, and say when the web was then used. They are the rules the N7
evaluation measured (`reviews/sources-roadmap-20261110/ask-my-library` in the
workspace): with them, 19 of 19 paper questions got a correct page per claim
against 4 of 19 without, and the quote checker ran in 26 of 30 runs against 0.
Every driver composition builds its text through `buildScientAwareness`, so no
provider carries its own copy. At the time of the evaluation, the instructions added
299 bytes with canonical tool names and more when the provider prefixed them.

For reference checks, the turn's active skill catalog now routes to `references`.
The earlier count-only pilot loaded the skill in 0 of 3 runs without a name in
the Library block and 3 of 3 with it
(`reviews/sources-roadmap-20261110/support-check/followup-1` in the workspace).
The turn note now lists active skills or explains how to find them. Naming the
skill in session text can send the agent to a disabled skill. Test both enabled
and disabled catalogs when changing this route.

The `references` skill keeps a check-only request out of the project:
`scient_paper_get` saves a PDF and a queue file there, so the skill forbids it
for a check and reports a paper without a Library PDF as not read. It also asks
for every page as "PDF page N" (or "printed page N"). Before this, one of the
three plain check-only runs fetched four papers into the project and no reply
labelled its pages; after it, six runs fetched nothing, the project stayed
unchanged, and the last three labelled every page
(`reviews/sources-roadmap-20261110/support-check/followup-2` in the workspace).
The rule is about fetching, not about writing nothing: reading a Library PDF
whose text is not cached yet still writes that cache, and the runs started with
the caches built. The page is the 1-based position in the file, which is what
`scient_sources_read_text` returns; a viewer set to show a PDF's own page
labels can show a different number.
The skill text lives in both `built-ins/references/SKILL.md` and its embedded
copy in `BuiltInSkillSources.ts`; a test keeps them identical.

The Library's **Ask the Library** button (`AskLibraryButton`, beside the scope toggle) puts the same rules, as the tested
sentence (`ASK_LIBRARY_PROMPT` in `apps/web/src/scient/sources/askLibrary.ts`),
at the start of the open thread's draft through the composer handle's
`insertTextAtStart`. It never sends, keeps the draft that was there, and does
nothing to a draft that already starts with the sentence. Agents need no
equivalent: for them the rules are standing.

### Comparing sources

The built-in `compare-sources` skill (`built-ins/compare-sources/SKILL.md`,
embedded in `BuiltInSkillSources.ts` and listed in the Library plugin) is
experimental. It adds no tool: it compares named sources with the read, search,
quote-check and cite tools and writes a new project Markdown document. Each
cell is reported, derived (with its working) or interpretation; an empty cell
is `Not reported`, `Could not assess` or `Not checked`. A citation's page is a
printed page seen on that page, with the PDF page beside it, matching the page
rule of the `references` skill and `citationLocatorPage`. It edits a user's
document only when asked, and only the passage asked for.

The bulk bar's **Compare** (2+ selected) puts the request built by
`compareSourcesRequest` (`apps/web/src/scient/sources/compareSources.ts`) at
the start of the draft, like Ask the Library: it names each source by title and
citation key or source ID, at most 12, and never sends. A draft that already
starts with a compare request is left alone. There is no evaluation of the
skill's output yet; it is labelled experimental in the document it writes.

The attachment-preview endpoint returns the attachment's content-addressed
hash and size; the Sources PDF reader carries them as the descriptor's
`material`, so quotes from Library PDFs record proven bytes. A Library search
hit opens through the reader's quote reveal: the panel files the hit, and the
PDF preview turns it into a target with its own document identity once the
authorized preview names the file. Server and web pdf.js versions can differ,
but an extractor version difference alone does not force relocation: the
reader accepts an exact target when its live page hash, geometry, quote,
offsets and context agree. Otherwise it searches by text and reports that
fallback without claiming the PDF changed.

## Saving browser pages

`SourceWebPage.ts` saves a page through the same identifier-checked add path
as agent adds and downloaded papers (`origin.intake: "web"`). Identifiers come
from Highwire Press, Dublin Core and PRISM tags, then from DOI, PubMed and
arXiv addresses (`packages/scient-sources/src/webPage.ts`). A valid identifier
proves the work exists, not that the page is that work, so the page's
bibliographic title (`citation_title`, `dc.title`; the tab title only when
neither exists) must agree with the registry's title, or, for an identifier
already in the Library, with that source's title. Otherwise, or without any
title, the page is saved as a `web` source with no identifiers. A `web` source
is the same source as another with the same address (only an identifier-less
one when the page stated identifiers). The selection is appended to the note
once, headed by the page's address. On desktop, a fixed script reads the
tab's title, selection and meta tags; the address comes from the tab itself.
A PDF tab is fetched again through the tab's session (two-minute limit); the
response must have a PDF media type and `%PDF-` bytes, and its body is read
within 100 MB and cancelled once over, before it goes to the Library's normal
PDF import.

## Interface and agent parity

Agents can do everything a person can in the Library. The table in
`apps/server/src/mcp/toolkits/sources/libraryParity.ts` gives every Library
change command (`SCIENT_SOURCES_HTTP_COMMANDS`) and every read endpoint of the
`scientSources`, `scientPdf` annotation and `scientReferences` groups the agent
tool that does the same thing, with the tool input that selects it when the
tool does more. The only exemptions are one step of an interactive flow that a
single tool call covers (`flow-step`), a browser upload whose tool takes a
project path instead (`upload`), and an endpoint that serves pixels or files
for display (`display`); each names its tool or reason. "Not built yet" is not
an exemption: such a command is a `gap` with its reason. The Library-only
organize actions have their own table: each names the tool's actions that do
the same, or is `exempt` or a `gap` with its reason. One gap stands: an agent cannot take
a note, a PDF or a whole paper from another Library's differences
(`take-from-library`), because the list tool does not read a join's
differences.

Adding a Library command or read endpoint fails typecheck until the table has
its entry. Each named tool must be registered by a Library toolkit and listed
in the `scient.sources` plugin (`BuiltInPlugins.ts`), a tool named for a change
command must require `sources:write`, and a named input must be in the tool's
input schema. Add the
tool, or the input on an existing tool, in the same change as the button.

## Deliberate exclusions

The current implementation does not provide automatic two-way Zotero sync,
uploading PDFs to Zotero, automatic merging of possible duplicates,
evidence grading, OCR of scanned PDFs, fuzzy metadata search, mobile Library
UI, or a separate Studio route. Zotero group libraries, linked PDFs from
reference-file imports, deliberate source merges and multi-source
bibliographies are implemented in the sections above. LaTeX bibliography
styles remain the document's own choice.
Later source systems should add adapters into the same domain and store rather
than add provider-shaped fields to the host application.

## Rules the stores keep

Whatever happened before (any order of actions, a killed process, a full disk),
a Library and its projects keep these rules. `src/testing/libraryRules.ts` in
`@scientfactory/scient-sources` checks them against an expected state kept
apart from the stores (`libraryModel.ts`).

1. Published files decode, belong to this Library or project, and are plain
   files inside their roots.
2. Project keys are unique and cite the right work, through a live record or
   the saved copy; aliases end and never pick another work.
3. PDFs of live and trashed sources keep their exact bytes.
4. Recovery and hydration never bring back a source deleted for good.
5. A merge keeps both sources' evidence; an eligible Undo brings the merged
   source back and keeps later edits.
6. Notes are current, and earlier project notes are in the kept versions.
7. An interrupted action leaves every source and key as before it or as after
   it; once the next process has recovered, the whole Library is one or the
   other; doing the action again finishes it.

Limits, by design: an import keeps the items it finished; importing a deleted
paper again on purpose brings it back; a merge's Undo keeps newer edits and
ends when the merged paper, or the merged copy by name, is deleted for good
(emptying the Trash does not end it); history is bounded (50 revisions per
source, 20 project note versions and the first).

**What a write guarantees.** JSON and PDF files are written to a temporary
file, flushed, then published by a rename or an exclusive link, so a killed
process leaves each published file whole: as it was, or as written. The
containing directory is not flushed: after a power cut a journaling file system
may drop the last seconds of changes, never tear a file. Temporary files of a
killed write (`*.tmp-<uuid>`) are ignored by every reader; nothing removes
them, and a crash leaves at most one per interrupted write.

**How the rules are tested.**

- `libraryRules.random.test.ts`: seeded random sequences of adds, edits, notes,
  Trash, restore, delete for good, project keys and notes, refreshes, merges
  and Undos on a Library with three projects, checked after every step. The
  default run is 6 seeds of 40 steps; the hunt to make after changing a store:
  `LIBRARY_RULES_SEEDS=300 LIBRARY_RULES_STEPS=150`.
- `libraryRules.crash.test.ts` and `libraryRules.crashMerge.test.ts` (one
  harness, `libraryCrash.ts`, split so the smoke check runs as two files side by
  side): each action is stopped at its file changes in a
  child process (`libraryWorker.ts`) by a real SIGKILL, plainly or with half of
  a file written, or by a disk that is full from that change on
  (`fileFaults.ts` instruments `node:fs/promises`, including the handles `open`
  returns). A fresh process checks rule 7 before and after recovery, repeats
  the action and checks again; the action also runs once on a volume that
  refuses hard links. The default run is a smoke check sized for CI, where
  these process-and-flush tests run about eight times slower than on a
  developer's Mac: four actions (add with a PDF, delete for good, merge, Undo),
  killed at two changes each, plus the run without hard links.
  `LIBRARY_CRASH_SWEEP=full` on `libraryRules.crash.test.ts` runs every change of all fourteen actions with
  half-written files, a full disk and a killed recovery; it is the run to make
  after changing a store's write order (about two minutes on a Mac).
- `libraryRules.cases.test.ts`: the short sequences those runs found, kept as
  regressions.

The long forms (`LIBRARY_RULES_SEEDS=300 LIBRARY_RULES_STEPS=150` and
`LIBRARY_CRASH_SWEEP=full`) run on main in
`.github/workflows/scient-library-deep-tests.yml`: every night on Linux, every
Monday on macOS and Windows, and on all three when started by hand. They run on
no pull request and are no required check. On Windows only the random hunt
runs: a process that kills itself there is not reported as killed by a signal,
which is how the crash test knows its worker stopped where it should. GitHub
reports a failed run to the person who added the workflow or last changed its
schedule. Each failure names its seed or its part of the sweep, with the
command that runs that one again on a developer's computer.

This is bounded coverage of process death on one machine's file system, not a
proof of every schedule and not a power-cut test.

## Verification boundary

Package regressions cover schema diagnostics, duplicate strength, project
identity, idempotency, PDF integrity, cross-platform path safety, resumable
progress, and cancellation receipts. Adapter regressions cover normalized
metadata, abstract markup removal, and field provenance, including a JSON
round-trip through the public Zotero library response contract. Coordinator
coverage proves legacy abstract normalization and attachment
preview resolution without a persisted chat thread. Right-panel and General
Chat policy tests cover the only inherited UI-state seam. Citation regressions
prove the canonical CSL mapping and exact Vancouver and APA 7 output for a
journal article, and a dependent style rendering through its parent. Visual and interactive acceptance remains a manual user gate
in an isolated Scient (Dev) candidate.
