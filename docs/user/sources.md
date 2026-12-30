# Library and PDF import

The Library is your managed collection of scientific references, one for all
your projects. Use it for papers, books, datasets, protocols, guidelines, and
other works that you want to identify, review, cite, or make available to the AI
as research evidence. Each source has structured bibliographic metadata and can
include an imported PDF. Each project keeps the list of sources it uses.

A source is different from an ordinary project file. Notes, tables, code,
manuscripts, and PDFs can exist anywhere in the project as working material;
they do not automatically become bibliographic sources. A web page opened in
the Browser or information mentioned in chat is also not added automatically.
Import or create a source when you want it to become part of your explicit
reference library.

## Open the Library

Open a project, then choose **Library** from the right-panel add menu. Keep the
Library beside the conversation or expand it when you need more room. If the
folder needs [project setup](projects.md#optional-scient-project-setup), choose
**Set up Scient project** to use the Library in that folder.

To browse My Library without a project, choose **Library** in the sidebar's
[icon rail](thread-sidebar.md#icon-rail). It starts a thread without a project, sets up that
thread's folder as a Scient project the first time, and opens My Library over the whole window.
Choose **Restore panel size** to see the thread beside it.

Each computer has its own Library. When a project runs on another computer,
the Library shown is that computer's, and the line under the title names it
("On lab-server").

Use **This project / My Library** above the list to choose what to browse.
The choice stays available in an empty project and when you can only read.
An empty project says **No sources in this project**; **Import sources** at
the top adds PDFs, a reference file or sources from Zotero. When My Library has
sources, **Choose from Library** lets you add them to this project. Collections
in **Filter** only narrow that scope. Rows show authors, year and a dot for
unread papers; what a paper's details lack shows in its details, not on the
row. Hover a row or card for when it was added; a paper that arrived after this
window first showed the Library and that no view here has shown yet, for example
one an agent added while you were away or looking at the other scope, says
**Just added** for ten minutes. In **My Library**, the hover also
says **In this project** when linked here. Open its details for provenance and verification.

Source details and imported PDFs are stored in your personal Library on the
computer that runs the project, in the Scient data folder (`scient/library/`
under `~/.scient-next/userdata/` for the installed app). The project keeps the
list of sources it uses, with their citation keys and project notes, in
`.scient/library/pins.json`, so it travels with the project and with git. A
copy of each source's citation details is kept there too (type, title, authors
with their roles, full date, journal or book, publisher, volume, issue, pages,
URL, language and tags), so a collaborator, or a computer without your Library,
builds the same bibliography. When that computer's Library has the paper with
fewer details, the project's details fill the gaps; a detail someone removed on
purpose by editing the paper stays removed.

**What a project folder holds.** Its citation list, project notes and their earlier versions
(`.scient/library/note-history/`), systematic reviews with a copy of each named
source (`.scient/library/reviews/`), the managed bibliography files, and, after
a move, a sealed copy of the sources from before it. Scient also keeps an empty
lock file there, `.scient/library/pins.lock`, so two Scient windows or servers
using the folder never save its citation list at the same moment; when
`.scient/library/.gitignore` does not exist it writes one with the single line
`/pins.lock`, so git leaves out that lock and nothing else. An ignore file that
is already there is never changed. PDFs added later, their
highlights, personal notes and collections are in your Library, not in the
folder. To give someone, or another computer, the project as it is now, save a
[project package](#project-packages).

### The header and the ⋯ menu

Beside the title are your university (see [Connect your university](#connect-your-university)),
**Import sources**, **Activity** while something runs or needs you, and **⋯**
(**More Library actions**). **Ask the Library**, beside **This project / My
Library**, starts a question about your papers in the chat
([Ask the Library](#ask-the-library)).

**Import sources** holds every way in: **Import PDF files**, **Import a reference
file**, **Import from Zotero**, **Add by identifier** and **Import a package**.
Its spinner shows only an import of yours, or a Zotero check, while it runs;
switching between This project and My Library does not change it.

**⋯** holds the Library's tools, in groups:

- Research: **Check references**, **Systematic reviews**, **Possible duplicates**
  (on your personal Library), **Get _N_ missing PDFs** when some are missing, and
  **Refresh from Zotero** when sources came from Zotero.
- Output: **Citation style…** and **Export**, which writes references to a file and
  ends with **Save a project package…** for the whole project.
- Records: **Recent changes**, and **Trash** with its count when it holds papers.
- **Backup and recovery**: **Back up My Library…**, **Restore from a backup…**,
  **Add from another Library…**, then **Recover sources from before the move**
  (only in a project that keeps a copy from before its move) and **Keep this
  project's sources in its folder** where they apply.

### Connect your university

On a university network, papers behind a paywall come with no setup. From
anywhere else, choose **Connect your university** beside the Library's title,
find your university and sign in once. Once connected, its crest stands there
instead: open it to see whether Scient can get papers through it now. When its
sign-in has lapsed, it says **Sign in**. The same is in **Settings → Accounts &
secrets**; see [Accounts](accounts.md).

If a paper needs a sign-in, Scient keeps looking for other papers. You and
the agent can use each PDF as soon as it arrives. Finish the sign-in once
for the papers that need it. You can leave the downloads running while you
work on something else.

If Scient restarts during a download, it checks what was saved and
continues unfinished requests. It checks your access again. If a sign-in
was interrupted, it checks whether you got in before asking for help.
Open **Activity** to see which papers still need you. For a request from
**Message Yourself**, you can also [finish a sign-in from your phone](whatsapp.md#finish-a-sign-in-from-your-phone).

### Results and Activity

When an action you started finishes, its result appears once, just above the
list, in at most two lines, with **Details** and **Dismiss**: for an import, how
many references came in and were added to this project first, then anything
that did not come and why. It stays while you open papers and come back, until
you dismiss it, start another action, or switch project. On a paper's own page
it waits under **Activity**, so the page's buttons are only that paper's. A new result replaces
the previous one; nothing stacks above the list.

**Activity** in the header, with a count, gathers what is still running and
what needs you: imports and papers being fetched with their progress, papers
waiting for a sign-in, a backup, restore or move, sources Scient could not read,
an edited bibliography file, and changed editorial notices. Open it to see them
in one list, each with its own actions (cancel, retry, choose); closing it
changes nothing. Something that needs a choice stays there until you make it.

### This project and My Library

The Library panel starts with this project's sources. Choose **My Library**
above the list to browse papers from every project; the choice shows at once,
with a spinner until the list arrives, and an import started meanwhile goes to
the list still shown. Use
**Add to project** to bring a paper from your Library into this project, and
**Remove from this project** to take it out; the paper stays in your Library
and in other projects. Importing or adding by identifier while **My Library** is shown
adds the papers to your Library only; the import's result, and the message
after adding by identifier, offer **Add to project**. In **My Library**, select
papers and choose **Add to project** in the selection bar to add those not yet in
this project; on a paper that is not in this project, its **⋯** menu lists **Add to
project** first.

Hover **This project** to see which project it is. With no project open (a chat
under **No project**), the Library shows **My Library** only and offers nothing
to add to a project.

A paper this project cites that is in the Trash says "Not in this Library":
the project keeps its citation details, so it can still be cited, but it has no
PDF here and nothing to move to the Trash. Removing it from the project asks
first, because it cannot be added back from this computer. A paper the project
cites that this computer's Library has never had, for example one a
collaborator added, is copied into your Library from those citation details,
without a PDF or abstract, the next time this project changes the Library.

### Keep separate reading lists in a project

In **Library**, open **More Library actions → Libraries… → New sublibrary**.
Give it a name and choose its parent. For example, a Medicine project can have
Cardiology and Neurology libraries, with a seminar inside Cardiology.

Select the library name in the header to switch lists. A parent shows each paper
once, including papers in its sublibraries. Turn off **Include sublibraries** to
see only papers filed directly there. Turn on **Group by library** to see the
same paper under each list that uses it. Select a group heading to collapse it.
**My Library** still shows the whole collection on this computer.

You can open another project’s Library in the same environment and file papers
there. The conversation stays in its original project.

### Projects inside a project

When a project’s folder is inside another project’s, the outer project’s Library
lists it under its sublibraries and includes its papers. For example, a Research
project shows the papers of the MD thesis project in `research/thesis`. Select
the inner project to open its own Library. Each project keeps its own citation
keys, notes, reviews and bibliography, and the inner project shows only its own
papers. **Include sublibraries** and **Group by library** apply to these projects
too. A project whose papers are still in its own folder is named in a message
and left out until they move to My Library.

### What agents can reach

From any project, or a folder that is not set up as one, an agent can read all
of **My Library**: it sees how many
papers this project has and how many the whole Library has, and searches every
PDF. It can also read and change another project’s Library when it names that
project, with the same access it has here. For example, ask it to add three
papers to your MD thesis from a conversation in Research. Its result names the
project it changed. Files it exports go in that project’s folder. To undo a
paper it added, open that project’s Library and choose **Remove from this
project**, or ask the agent to take it out.

Drag papers onto a library or choose **Add to libraries…** in a paper’s menu.
You can select several destinations. The PDF and personal note stay shared.
Each library keeps its own citation keys, project notes and reviews. **Undo**
removes only new memberships that have not changed. **Move instead…** removes
the original membership after adding the paper to its destination. If the
paper might still be cited, add it to both lists. Scient skips hidden folders
when checking for citations. If a LaTeX document includes a file that Scient
cannot check, the move stops and tells you which file to check.

A sublibrary can stand alone or use an existing folder inside the project.
Enter a path such as `courses/cardiology` and select **Manage bibliography in
this folder** to keep references there. Each bibliography uses only papers
filed directly in that library. Browsing all sublibraries leaves the parent
bibliography alone. A linked folder without its own bibliography uses the
nearest enclosing managed bibliography. A document that names a different
bibliography keeps using it, even after you link its folder. If you edit a
managed bibliography by hand, import the new entries from its library.
Document and export paths start at the project folder. The citation style
applies to the whole project. Changing the linked folder leaves existing files
in place.

Use the pencil beside a library to rename it, change its parent, or link a
folder. **Convert to project…** turns a linked library without children into
a separate project and keeps its papers, notes and reviews. If a chat agent
converts the library, open the returned folder with **Add project**.

**Export** uses the selected or visible papers. **Save a project package** saves
one library with its PDFs, notes and reviews. Save each sublibrary separately.
Moving a paper carries its current note and keeps its citation key when available.
Earlier versions of the note stay in the original library.

### Order, headings and cards

Sort the list with the sort button beside the filter button. The order also
gives the list its headings:

- **Last added** (the first choice): newest first, under **Today**, **This
  week**, **This month** and **Earlier**.
- **Publication year**: newest year first, a heading per year, papers with no
  year last.
- **Journal**: journals and proceedings A to Z, a heading for each, then **No
  journal or proceedings**.
- **Title** and **Author**: no headings.

Type, reading state, tags and collections are filters, not orders. **Show as
cards** shows the papers as cards in one flow, at most a comfortable width
however wide the panel is; a heading is shown once, where its papers start, and
a thin line runs on over the rows that follow. Each card keeps its journal and
year, and shows as much of the title as fits in whole lines; hover the card for
the full title and journal. **Show as a list**
goes back. Each row and card starts with the publisher's icon (BMJ, Elsevier,
Springer and so on, named on hover), worked out from the paper's DOI, publisher or
link. A few journals with their own icon, such as The Lancet, Cell and Nature,
show it instead. When no publisher is known the row shows an icon for its type
(article, book, conference paper and so on). Cards also show the journal's
current cover when its publisher offers one (Elsevier, Wiley, Springer Nature,
Science, PNAS, NEJM and some others); preprints have none. Covers are saved for
offline use and kept visible while they are refreshed.
In list view, the blue **Unread** dot sits with the actions on the right,
immediately before **Open PDF** when a PDF is available.

### Two notes

Each paper has a **Note for this project**, for why you cite it here, kept with
the project, and **My note**, which follows the paper into every project and is
not saved in any project folder. An agent allowed to change things reads and
writes My note too, so it adds to your note rather than replacing it; a Read
only connection does not see it. An export, yours or an agent's, carries only
the note for this project. A paper that is not in this project has only My note.

A note is Markdown. When you read it, headings, lists, links, quotes, tables
and code are shown as such; when you edit it, you see and type the Markdown
itself (`# Heading`, `- item`, `[text](https://example.org)`), with bold and italic shown
as you type. An edit changes only what you typed. Each note's explanation sits
under its box, so the two boxes line up.

A note saves as you type, without a "Saved" line; a line appears under it only
when a save fails, and the next edit tries again. Notes save against the note
you read. Changing metadata or attaching a PDF does
not block a note save, including a save still finishing after you leave the editor.
A note for this project is never overwritten by a change made elsewhere. If
another window, another Scient on this computer or an agent changed it after
you started typing, the note shows **Saved elsewhere** with that text next to
yours: choose **Keep mine** or **Use saved**. Keep mine saves once against the
note shown under Saved elsewhere. If it changed again, both texts stay visible
for another choice; Scient does not keep retrying the refused save. **Earlier versions** next to the
heading lists the first note the project kept (however it was written) and the
last 20 versions, with who saved each and when (typing in one sitting counts as
one version); choosing one restores it as a new change, never in place of the
version before it. The versions travel with the project. After two papers this
project cites were merged, the merged paper keeps both citation keys and each
key keeps its own note: **Note for** above the note picks the key whose note
and earlier versions you see and restore. Two copies of the
folder synced by Dropbox or git are not coordinated: if both change a note, the
sync tool decides. Scient keeps the other text only if it still sees it in the
project's files the next time it saves the note.

### Reading and stars

Unread papers have a small dot before the title. Mark a paper read or unread,
or star it, in its details, from its row, or for many at once with **Mark**
after selecting them. Opening a paper does not mark it read. **Unread** and
**Starred** in the filter menu show only those papers.

### Moving a project's sources into your Library

A project made with an older version of Scient kept its own sources in
`.scient/sources/`. The first time you change the Library in such a project,
Scient moves its sources and PDFs into your personal Library, and the project
keeps the list of papers it uses. Scient also moves projects in the background
a few minutes after it starts. Until then the Library shows "The Library is
waiting to move out of this project." While the move runs, the Library shows a
line with its progress. A change you make during a large move may ask you to
try again when it has finished. When the move is done, a short line confirms
that the project's earlier sources are kept in the project. **Show locations**
expands the Library and archive paths, merge results and the limit on older
bulk-edit Undo history. **Review**, when shown there, opens the merges that
kept different values. Dismiss the line when you have read it. If a PDF from
the project was still open, the expanded details also say how many files will
be removed from the project later. If the move fails, the line
says why. **Try again** runs the move again; Scient also tries with the next
change to the Library and on its next background pass. If the project's `.scient` folder is tracked in git, commit the
change: the project's live sources then no longer hold PDFs, though the copy
from before the move (below) still does until you delete it.

If you put a paper in the Trash during an interrupted move, resuming keeps it
there and finishes copying its PDFs, full text and highlights. **Restore** brings
them back with the paper. A paper deleted for good stays deleted.

**The copy from before the move.** Before the move deletes anything from
`.scient/sources`, it saves a sealed copy of the project's sources, with their
earlier revisions, the trash, collections, reviews, the exact PDFs and their
highlights, including highlights on papers excluded from this Library because
they were deleted for good, in
`.scient/library/retained-before-library/<move>/`, with a `README.md` and a
`manifest.json` listing every file and its checksum. Scient never reads it on
its own. Choose **⋯** > **Backup and recovery** > **Recover sources from before the move**,
or ask an agent, to bring it back into the project, on this computer or any
other; the next change then moves it
into that computer's Library. Scient checks every file and path in the copy
first and refuses one that was changed or names a place outside it. A restore
that stops partway finishes the next time it is asked for, or before the next
move. If it cannot finish because the copy has changed or is gone, the next
move waits and its line says why: put the copy back and restore again, or ask
an agent to abandon the unfinished restore, after which the move takes in what
was already put back. A restore puts each highlight file back only where no
file is, by a method that cannot replace one; on a drive that does not support
it (some network and older removable drives), the restore stops there and says
so, keeping its progress: run it again from a folder on a drive that does, or
abandon it. Restoring joins the old sources to what the project has now: current citation keys
and notes stay as they are, nothing is rolled back. The copy costs disk space (the PDFs are stored
twice) and, if the folder is tracked in git, adds to the repository unless you
leave it out. Scient adds no ignore rule and never deletes it; deleting the
folder yourself is safe once you no longer need it. It shows the project as it
was at the move, not later changes: for those, save a project package.

**Recovery.** **⋯** > **Backup and recovery** holds **Recover sources from before
the move** and **Keep this project's sources in its folder**. Recovering brings an
old copy back; to make a portable copy of the project as it is now, use **⋯** >
**Export** > **Save a project package…** instead. Recovering the pre-move copy
joins current notes and pins rather than rolling them back; it works from a
copied project without the original computer.

**Moving back.** Choose **Keep this project's sources in its folder** under
**⋯** > **Backup and recovery**. The sources and their PDFs are copied
back into the project's folder. This project's notes and its reviews come back
too. The papers also stay in your personal Library, because other projects may
use them. For a large Library this can take a while; the Library shows its
progress. After a move back the project keeps its own Library, and Scient does
not move it again on its own.

**A review with another version.** If a copy of the project (for example one
pulled from git) changed a systematic review differently, the review shows
"This review has another version from a copy of this project." Choose **Show
versions** on that line to see both versions side by side: who changed each one last, when one was
deleted, and their searches, records and decisions. Under them Scient says what differs, counts first: the
decisions that differ, and the decisions, searches and records only one version
has. If one version deleted the review, or the title, the question, the
exclusion reasons, the records marked as duplicates or the full-text retrieval
records differ, it names them. Below the
choices, each difference is listed with both versions' side: for a record the
two decided differently, each decision with its reason, its date, whether an
agent made it, and its note; for a search, its details and how many records
each version has for it. What the two versions agree on is left out. A long
list shows 100 differences at a time, the decisions that differ first; **Show
more** brings the next. Looking changes nothing. An agent can read the same
list.

Choose **Keep this version**, **Use the other**, or
**Combine**. Combine keeps the searches and sources of both versions and
reopens any source the two decided differently, so you can decide it again. Two
records that the versions judged differently as duplicates (one kept each, or
one called them different papers) both stay in screening until you decide, and
so do three or more whose duplicate choices together would leave none of them
(one version keeps B over A and C over B, the other A over C). The
version you do not keep is stored aside, not deleted. After Combine, a short
report on the review lists what is left to decide until you dismiss it.

### Possible duplicates

When the same paper reaches your Library twice, for example from two projects,
Scient merges the copies on its own only when it is sure. If one merge in a
group fails, copies that were joined to the group only through that one wait
for the next pass. They must share a
DOI, PubMed, PMC, arXiv, OpenAlex or Semantic Scholar ID, the same Zotero
item, or the same PDF, and also have the same title (ignoring case, spacing
and punctuation) and the same known type. Every copy in a merge must be joined
to another this way and agree with all the others. Copies whose identifiers
disagree are never merged on their own, and neither is a copy that matches two
others that disagree with each other, nor two copies joined only through a
third that disagrees with both.

When you add a paper, import from Zotero or a reference file, add a PDF, or an
agent adds one, Scient checks it against the copies already in your Library.
Here, what the new paper does not say counts neither way. It is taken for a
copy that shares its identifier, Zotero item or PDF (for a book, its ISBN)
unless something it does say disagrees: another title, another known type (a
chapter is not its book, an article is not a dataset), another arXiv version,
or another identifier. A paper added again the same way gets the same check,
so a registry that has since corrected its title gives a new copy. When it
says too little to tell two copies that disagree with each other apart (a bare
DOI that two copies with different titles carry), Scient does not pick one. If
it disagrees, matches more than one copy, or the copy is one whose merge with it
you undid or whose merge details cannot be read, it is added as its own copy
and the pair is listed below with the reason, so a wrong DOI on one paper never
makes another paper stand in for it. The preview before a Zotero or PDF import
gives the same answer the import will.

Scient lists a pair for you to decide instead when:

- they share an identifier, a Zotero item or a PDF, but the titles or types
  differ, one has no title or no known type, one is a preprint and the other
  the published paper, they are different arXiv versions, other identifiers
  differ, or you undid their merge. The pair says why, for example "Same
  identifier, but the titles differ." or "Same PDF, but the titles differ."
  Chapters of one book that carry the book's PDF are not listed for sharing it,
  and neither is a chapter with its book.
- they have the same title, first author and year.
- they share an ISBN or ISSN and have the same title, or both are whole books
  with the same ISBN, and no identifiers disagree. Chapters of one book and
  articles of one journal are not listed just for sharing it.
- one is a preprint and the other a published paper with the same title and
  first author, and no identifiers disagree, even when their years differ.

Open them with **Possible duplicates** in the **⋯** menu. Each pair
shows both copies side by side, with what differs between them stressed.
Choose **Keep this one** on the copy to keep and **Merge**; Scient suggests
which to keep. Where the two have different values, the kept copy's value
stays. Projects that use either copy keep citing it. **Not duplicates** takes
the pair off the list for good. Both have **Undo**. A long list shows part at
a time; **Show more** at its end shows the next part. If the list changed in
the meantime, it starts again from the top, so nothing is skipped.

The **Merged** tab lists merges you can still undo under **Can undo**,
including those Scient made when a project moved into your Library, with the
details that differed. **All** lists every merge, also those you undid and
those that can no longer be undone, with the reason. **Undo** brings the other
copy back; changes you made to the kept copy after the merge stay, and Scient
says which. Scient never merges those two again on its own, not even when
another project moves in or when Undo stopped halfway; the pair is listed
again, and you can still merge them or mark them as not duplicates. A project
that cites the copy you brought back cites that paper again, never the kept
one, also after you remove the copy: the project then cites it from its own
saved citation details. Those saved details become exactly that paper's
again. If they said anything else while the two were merged (for example an
abstract a systematic review imported), the earlier details are kept, once,
in the project folder under `.scient/library/displaced/`. The paper's details
show them under **Earlier values kept after merge Undo**: for each citation key
or review that held them, each value before and now, side by side, each with a
copy button. Values a key or review held that has since been removed are shown
too, marked as no longer in this project, and so are values kept for a paper
now in Trash. Only citation details a key or review keeps are shown, never your
personal note. Nothing is put back on its own: copy what you need. A project package does not include them and says how many it
left in the project. If Scient stopped in the middle of a merge or an Undo,
it finishes it the next time it opens your Library. After a
project moves into your Library, its summary line offers **Review** when some
merges kept different values.

Scient keeps the details of every merge for good, because they hold these
Undo decisions. If one of them cannot be read (for example a damaged file
from a sync), the screen says so, and Scient merges none of the copies it
names on its own until the file is repaired. If not even their names can be
read, it merges nothing on its own.

**A project's paper and your Library copy.** When a project copied from
someone else names a paper, as a citation or as a source in one of its reviews,
and your Library has a copy that disagrees with it, for example the same DOI on
a paper with another title, or more than one copy that matches, Scient does not
link them on its own. The project shows the paper as the project recorded it,
without your copy's PDF. Its details show **Library copy**: which copies Scient
compared it with and why it did not link them. A review's source opens its
details from the review, and it does not become a citation. Choose **Link to
this Library copy** when it is the same paper: the project then uses that copy
and its PDF, and keeps the paper's citation key, its note for this project and
its place in reviews. **Undo** in the confirmation goes back: the project shows
the paper as it recorded it again, also when your copy's details were written
over the project's in the meantime, and Scient does not link that copy again on
its own until you link it yourself or choose **Ask again**. Choose **Keep
separate** when it is not: Scient never links the paper to those copies on its
own, even if their details change later to agree, until you choose **Ask
again** or link it yourself. If those copies change so that they no longer
match at all, the paper still shows as kept separate, with **Ask again**, and
Scient does not add a copy of its own for it to your Library until you ask
again. Undoing a link brings back a **Keep separate** you
had chosen before it.

## Import from Zotero

1. Open Zotero on the same computer as the selected Scient environment, or
   save a Zotero API key in **Accounts** (see below).
2. In the **Library**, choose **Import sources → Import from Zotero**.
3. Select **My Library**, one of your Zotero groups, or a specific collection.
   A collection shows, and imports, its references and those in its
   subcollections.
4. Select individual references, import the selected collection, or import the
   complete library. **Import all** and **Import collection** always take the
   whole library or collection, and the number they show counts all of it, not
   only what a search shows. A collection or library of any size can be imported: more
   than 500 references come in parts of 500, one after the other, and the
   summary counts them as one import and says how many are still to come. If
   Scient closes in the middle, the import goes on when you open the Library
   again. If you stop it, **Import the rest** goes on from where it was, now
   or later from the import's line in **Recent changes**, which lists the
   whole import as one and says how many references are still to come.
   **Try again** takes the failures of every part. Nothing is
   imported twice. After Scient was closed in the middle, the summary counts
   from where the import went on; the line in Recent changes counts all of it.
   A retry completes remaining PDFs and import steps for a source that this
   import already added, without replacing metadata or notes edited since then.
   Retrying Zotero intake also reapplies its original collection filing; it can
   therefore put a source back into a collection you manually removed it from
   after the partial import. Highlights you deleted stay deleted.

Scient copies each reference's metadata, tags, notes and every PDF attachment
into your Library, and adds the references to this project unless **My Library**
is shown. A reference's notes become its **My note**, as Markdown you can go on
editing: headings, links, lists, quotes, tables, code, bold and italic are
kept, and a citation placed in a note becomes its text. Several notes on one
reference stay one note, each under its first line as a heading, in the order
Zotero lists them. Markdown has no text colour, underline or superscript, so
those arrive as plain text, and images in notes are not carried. Scient also
keeps each note exactly as Zotero wrote it, with the source in your Library,
so nothing is lost by the conversion. Every bibliographic field comes, also the
ones beyond a source's main details: edition, place of publication, series,
number of pages, report number, date accessed and the like are kept under
the names citations use, so a book is cited with its edition. A field only
Zotero has a name for, and the lines of Zotero's Extra, are kept as written.
A line of Extra that names a creator (`editor: Smith || Jane`) adds that
creator, as it does in Zotero.
Software, presentations and manuscripts keep their type; a program is cited
by its programmer, a film by its director, a legal case by its name. A citation key the item
already has, from Zotero or Better BibTeX, is kept. The original Zotero
references and attachments are never changed by an import.

Your collections arrive as a tree, as they are in Zotero. When you import a
library or a collection, Scient makes its collections with their
subcollections, to ten levels, also the ones that hold no reference yet, and
each imported reference joins the collection of every Zotero collection it is
in. Two collections with the same name in the same place stay two. A
collection you already have here with the same name in the same place (one
you made, or one from an earlier import) is used, not doubled, and a later
import finds every collection again even after you renamed or moved it here.
A collection you deleted here is not made again by a later import, unless
that import brings a reference that is filed in it; then a new one is made, and
the one you deleted can still be brought back. References that were
already in your Library are not filed again.

Highlights, underlines and comments you made on a PDF in Zotero come with
the PDF. Each is placed by its quoted text on its page of the same PDF, in
its Zotero colour, with its comment as its note and Zotero's date, as made by
you. What cannot be placed this way (text the two readers read differently,
a phrase found more than once on its page, a marked image area, a drawing, a
note on the page) is not guessed: it is kept with its page, quote and comment
in the source's details, under the PDF's highlights, as **From Zotero, not
placed on the page**.

When the import ends it lists, under **Not brought from Zotero**, everything
Zotero holds for the imported references that did not come, each with how
many references it concerns: highlights and comments not placed on the page,
highlights and comments on files that are not here, highlights and comments
too long to keep (over 100,000 characters), files that are not PDFs,
links kept as attachments, PDFs Zotero could not hand over, images in notes,
notes too long to keep whole (a note holds 100,000 characters; what does not
fit is left out from a paragraph on), notes not kept as Zotero wrote them
(Scient keeps up to 1,000,000 characters of original note HTML within a 2 MiB
sync file that also holds the source's text and metadata), notes and
files that belong to no reference, and collections that could not be made or
filled here (the Library holds 500 collections, ten levels, names of 200
characters, and 20,000 sources in one collection).
A reference that was already in your Library (the same DOI or the same PDF)
is listed too: nothing was taken from Zotero's copy of it, with one exception.
When the reference is certainly the same one and the source here has no **My
note**, Zotero's notes become its note. A possible match is not listed there;
the summary asks you to look at those. **Show** on a line shows the references
it concerns. All of it is
still in Zotero. Zotero's Trash, saved searches and tag colours are not
looked at. The list is made by comparing what was brought with everything Zotero
sent, so what is not on it was brought. It stays with the import: in **Recent
changes**, the import's line has **Not brought** with the same list, also
after you have dismissed the summary.

Zotero must be open in the same environment where the project runs. For a
remote project, that means Zotero must run on the remote computer, not only on
the computer displaying Scient. If Zotero blocks local access, enable **Allow
other applications on this computer to communicate with Zotero** in Zotero's
advanced settings and try again.

### Zotero groups

The library menu in the import picker lists the group libraries you can read
after **My Library**: the groups Zotero on this computer syncs, or on zotero.org
the groups your key may read (allow group access when you create the key). A
key that reads groups but not your personal library works too; the picker then
opens on a group and leaves **My Library** out.
Choose a group to browse its collections and import from it; sources still go
into the current project. A group item and an item of yours stay two separate
sources, even when Zotero gives them the same key, and **Refresh from Zotero**
reads each source again from the library it came from.

### Your library on zotero.org

When Zotero is not open on that computer, Scient can use your library on
zotero.org instead. Create a key at zotero.org (**Settings → Security →
Create new private key**), allow it to read your library and files, and save
it in **Accounts** as the Zotero key. Allow write access too if you want to use
**Send to Zotero**. Scient keeps the key in Accounts and sends it only to
zotero.org. Turning the key **Off** in Accounts stops the Library from using it.
Zotero on the computer is used first when both are available.

### Keep sources up to date with Zotero

Choose **⋯** > **Refresh from Zotero** (shown when sources came from Zotero) to bring changes you made in
Zotero into sources imported from it. Fields you changed in Zotero are updated,
new notes, PDFs and highlights come in, and tags you added or removed in Zotero are added or
removed here. A note you have not changed here follows Zotero's notes; a note
you edited here is never replaced, and is listed only when the notes also
changed in Zotero. A source imported before notes came as Markdown has a
plain-text note: the first refresh gives it the Markdown of the same notes
when you have not edited it (its History keeps the earlier text), and leaves
it alone when you have. When you changed the same field both here and in Zotero, your
version here is kept and the refresh lists it: choose **Use Zotero's** or **Keep
mine**. An empty field in Zotero never clears one here, and an item you deleted
in Zotero stays in your Library. The details under **More details** (edition,
place of publication and the like) are compared one by one: a new one comes
in while one you corrected here stays, and one you removed here stays removed
as long as Zotero's did not change. A source imported before Scient kept
these details gets them on its next refresh, and its highlights from Zotero
too. A highlight comes from Zotero once: one you removed here does not come
back, and a PDF you removed here is not brought back for its highlights. The
refresh lists, under **Not brought from Zotero**, the highlights and comments
it could not place on the page, those on files that are not here, and those
too long to keep. In a project the refresh reads the project's Zotero
sources; in **My Library**, every Zotero source in the Library. A large
Library is read again 200 sources at a time, and the dialog says how far it
is; closing it stops
there and keeps what was read. With zotero.org, a source whose Zotero item,
notes and PDFs did not change since its last refresh is not read again, so a
second refresh is quick; Zotero on this computer is read in full each time.
Each change from Zotero is one version in the source's History, plus one for
each new PDF. A source you edit here while it is being refreshed is listed as
changed during the refresh: refresh again. An agent's refresh reads the whole
Library or project in one go, whatever its size. If Zotero cannot be read (for example it is
not open), the dialog says what to do; **Check again** then refreshes without
leaving it. If Zotero's copy looks older than what Scient last read, for example
because Zotero has not synced what you sent yet, the dialog says so and keeps
what is here: sync Zotero, then refresh. If it is the right copy after all,
choose **Use Zotero's copy**. A refresh does not file sources again: a reference you moved
between collections in Zotero stays in its collections here.

Scient checks the Zotero account or group identity, not only an item's key.
Changing accounts never refreshes an unrelated item with a coincident key.
A local library that reports no bound owner (user ID `0`) cannot be refreshed
until Zotero supplies a verifiable owner; Scient says so and leaves it unchanged.

### Send to Zotero

Choose **Send to Zotero** from a source's actions to add it to your zotero.org
library, or to update the Zotero item it came from with your changes here.
Sending to another account or group creates a link there rather than updating
an identically keyed item from a different library; the earlier link is kept.
Only fields that differ are sent, and an empty field here never clears one in
Zotero. Every detail goes to the field Zotero has for it in that kind of item
(a legal case's name, court and reporter; a book's edition and place; a
program's version); a detail that kind of item has no field for goes to
Zotero's **Extra**, where Zotero reads it. If the item was changed in Zotero after Scient last read it, nothing is
overwritten: refresh from Zotero first, then send again. A source brought from
Zotero by an earlier version of Scient needs one refresh before its first send.
If a refresh listed a detail changed on both sides, choose which to keep first.
A change someone makes
in Zotero while you send is kept the same way, for the next refresh to bring,
and so is a note changed in Zotero, since a send never changes notes there.
For a source linked to two Zotero libraries, a note on the item you send to that
Scient never read is compared at the next refresh like any new note.
This needs the Zotero
key in Accounts with write access. Changes are not sent automatically; there is
no two-way sync. At most 500 sources are sent at a time; with more selected,
Scient says so and sends nothing.

When your key may write to a group and the group lets you edit its library,
**Send to Zotero** asks where to send: **My Library** or that group. A source
sent to a library other than the one it came from gets a new item there and is
linked to it from then on. Scient refuses to send to a group the key can only
read.

For a source with a PDF, **Send to Zotero** also offers **Include PDF**. It is
off when the Sources panel opens and stays as you set it while the panel is
open. With it on, each PDF the Zotero item does not already have is uploaded
to Zotero's file storage and attached to the item; a PDF Zotero already has
(the same file) is not sent again. The message after sending says for each PDF
whether it was added, was already there, or was not sent and why: the key in
Accounts does not allow files (on zotero.org, give the key access to files),
the group does not let the key add files, your Zotero storage is full, or
zotero.org could not be reached (send again to finish; Scient fills the same
attachment rather than making a second one). When Zotero links to a file of
the same name on your computer, Scient does not upload a second copy. The
details are sent either way. Highlights and comments are not sent. Files go to
Zotero's own storage even if you sync your Zotero files with WebDAV, and count
towards that storage.

Long imports can continue in the background. Completed items remain saved, and
an interrupted import can resume when the Library reopens. An item that is
already in your Library, by the rule in [Possible duplicates](#possible-duplicates),
is skipped, and the preview says so before you import. When a title, creator,
and year look similar but do not prove that two sources are identical, Scient
asks whether to import the item separately.

## Import PDF files

1. In the **Library**, choose **Import sources → Import PDF files**.
2. Select one or more PDFs.
3. Review the imported sources and correct any incomplete metadata.

Scient copies each PDF into your Library and creates editable source details;
when you import a single new PDF, its details open so you can check them.
It first uses metadata embedded in the file. Then it looks the paper up by the
identifier the PDF gives for itself: a PDF from arXiv names its own arXiv ID in
the line down the margin of its first page; any other PDF, one clear DOI or
explicitly labelled PMID. The paper's details come from arXiv, the DOI's
registry or PubMed, as when you add a paper by its identifier, and a missing
abstract from PubMed, Europe PMC, Crossref or OpenAlex. A DOI in an arXiv PDF's
text is not used: it is the published version's, or a paper it cites. Scient
does not use fuzzy title matching, OCR, or an AI model to invent
missing facts. The date a PDF file was made is not taken as the publication
date; only a publication date the publisher embedded counts. A PDF remains
importable when metadata cannot be resolved; the unknown fields stay visible
for correction. A PDF that names no title is titled by its file name, and its
details say so until the paper's details are found or you edit the title. A
file name is never taken for a paper's title when Scient compares sources.

When the paper is already in your Library, by the rule in
[Possible duplicates](#possible-duplicates), no second copy is made: the PDF is
added to that source, unless it already has this very file, and the source is
added to the project you import into. A paper filed by arXiv's own DOI
(`10.48550/arXiv.…`) is found by its arXiv ID, and the other way round. A
preprint and its published paper stay two sources, as their pages and text can
differ; the import says when it found such a pair, and
[Possible duplicates](#possible-duplicates) lists it so you can merge the two.

The result says how many PDFs became new sources, how many were added to
sources already in your Library, and how many new sources have details Scient
could not find (authors, year or an identifier). **Check details** shows those
sources.

To get faster, more reliable answers from Crossref, OpenAlex and Unpaywall, add
a contact email in **Settings ▸ Documents ▸ Library**. Scient sends it only to
those services, and sends no email while the field is empty.

Scient also uses your own research keys when you add them in **Accounts** under
**Research**: **OpenAlex** (get a free key at
[openalex.org/settings/api](https://openalex.org/settings/api)), **Google Books**
(an API key from the
[Google Cloud console](https://console.cloud.google.com/apis/credentials) with
the Books API turned on; if Google refuses the key, Scient asks without it),
**NCBI / PubMed**, **Semantic Scholar** and the
**Unpaywall email**. Without a key these services share a small allowance per
network address, which can run out while adding many sources. A key you turn
off in Accounts is not sent.

For remote projects, the selected PDFs are transferred to the selected project
environment. Metadata services receive only the exact public identifier used
for lookup, not the PDF itself. PubMed metadata is provided through NCBI
E-utilities and remains subject to the
[NCBI disclaimer and copyright notice](https://www.ncbi.nlm.nih.gov/home/about/policies/).

## Add by identifier

1. In the **Library**, choose **Import sources → Add by identifier**.
2. Paste one or more DOIs, PMIDs, arXiv IDs or ISBNs, one per line. Links such
   as `https://doi.org/…` or `arxiv.org/abs/…` and prefixes such as `PMID:` or
   `ISBN` work too, and a list may mix them.
3. Choose **Add** (or press Ctrl+Enter, ⌘+Enter on a Mac).

Scient looks up each identifier at its registry: doi.org for DOIs, PubMed for
PMIDs, arXiv for arXiv IDs, and Open Library, then Google Books, for ISBNs.
Each one that is found becomes its own source with the registry's title,
authors and date, marked as checked. The input then lists anything it did not
add and why: already in the Library (with **View**), not found, not an
identifier, or a registry that could not be reached. An identifier that exactly
one copy in your Library carries is that copy: it is reported as already in the
Library without asking the registry, so this works offline too. An ISBN finds a
whole book, never a chapter that shares it. When two or more copies carry the
identifier, Scient does not pick one; it looks the identifier up and judges by
the registry's title and type. If the registry cannot be reached and no catalogue
source is available, nothing is added and no copy is selected. An agent that adds
a source by its identifier alone gets the same answer. Entries of the last kind stay in the box so
**Add** tries them again. Up to 50 identifiers can be added at a time.

Open Library is edited by its readers, so a listing there without any author
is not trusted; Scient asks Google Books instead.

## Import a reference file

Bring a library from Zotero, Mendeley, EndNote, JabRef, Google Scholar or any
other reference manager by exporting it to a file and importing that file.

1. In the **Library**, choose **Import sources → Import a reference file**, or drop
   the file on the Library panel.
2. Select a BibTeX or BibLaTeX (`.bib`), RIS (`.ris`), CSL-JSON (`.json`) or
   EndNote XML (`.xml`) file.

Each entry keeps its citation key, authors, editors, identifiers (DOI, PMID,
PMCID, arXiv, ISBN, ISSN), tags and abstract, and the details beyond a
source's main fields: edition, place of publication, series, number of
volumes and pages, short title, a report's number and kind, a thesis's kind,
the date accessed and the like (see **More details** in a source). Software,
slides and manuscripts keep their type. Notes in the file (`note` and
`annote`, RIS `N1`, EndNote notes) become the source's **My note**. LaTeX
accents and commands in `.bib` files are turned into plain text, `@string`
abbreviations and `crossref` entries are resolved, and Google Scholar's
"arXiv preprint" entries become preprints with their arXiv ID.

Entries already in the Library are left out, so importing the same file again
adds only what is new, even for entries with little more than a title. Up to 500 new references are imported at a time; for a
larger file, choose **Import the rest** (or import the file again) to continue.
PDFs the file links to (the `.bib` `file` field, RIS `L1` and `L4`, EndNote
PDF links) are attached to their sources when they are inside the project or
inside the folder the reference file is in (or a folder within it); a relative
path starts from that folder. Export from Zotero or JabRef with its files into
one folder and import from there. When you import through the web app or from
another computer, Scient does not know the file's folder, so only PDFs inside
the project are attached.

Two entries for the same work (the same DOI or other identifier) become one
source, and each entry's citation key keeps citing it, so `\cite{}` with either
key works. A key this project already uses for a different paper is not
changed; the result names the clash.

An author list that ends in "and others" (BibTeX's "et al.") stays marked as
incomplete, so citations print "et al." rather than presenting the names given
as all of them. When the entry has a DOI, Scient asks its registry for the full
list and uses it when the record is the same work.

After the import, the result says first what came in, for example "6
references imported and added to this project", then, under **Details**,
entries that could not be read (with their line), entries that name the same
work, author lists taken from their DOI or left incomplete, fields that have no
place in a Scient source, and linked PDFs that were not attached, with the
reason (not found, outside the project and the file's folder, or not a PDF).
References already in My Library are counted apart from new ones. Nothing else
is dropped silently. Other identifiers from a file are stored as given; Scient
has not yet checked them against their registries.

## Export the Library

Choose **More Library actions** (the **⋯** button next to **Import sources**),
then **Export** and a format: BibTeX, RIS, CSL-JSON or EndNote XML. When sources are selected, only they are
exported; otherwise, when a search or filter narrows the list, only the shown
sources are. Each source is written under its citation key.
Project notes stay private unless you turn on **Include notes**. Exported
BibTeX is UTF-8; words with inner capitals (`DNA`, `mRNA`) are braced so
styles keep their case.
Identifiers, the preprint type, and most of a source's further details
(edition, place of publication, series, a report's number and the like) are
written in every format. When a format has no place for something (for
example EndNote XML holds an arXiv ID or a PMID, not both; BibTeX has no
field for a call number), a note after the export names each thing the file
leaves out. An author list marked incomplete is written with "and others" in
BibTeX; a format that cannot say so is named in that note.

The last item under **Export**, **Save a project package…**, is different: it
copies the whole project with its PDFs and highlights, whatever is selected; see
[Project packages](#project-packages).

## Back up My Library

Choose **⋯** > **Backup and recovery** > **Back up My Library…**
and pick a folder. Scient writes a new folder there, named "Scient Library
backup" with the date and time: a copy of everything in your Library as it is
at that moment. It holds your sources with their versions, personal notes,
reading status and stars, PDFs, highlights, collections and saved searches,
the Trash, merges with their Undo, "not duplicates" decisions, and the markers
that keep a deleted source deleted. The files are the ones Scient itself
keeps: JSON you can read, and PDFs. A `README.md` in the folder says what is
in it, and `backup.json` lists every file with its size and checksum.

A few things are left out on purpose, and the README counts them: the text
Scient extracted from your PDFs (it is made again from the PDFs), working
files of an import that had not finished, and Scient's own lock and temporary
files. If a project had not finished moving into or out of your Library when
the backup was made, the message at the end says so: keep that project's
folder too, because some of its sources may be only there.

You can keep working while the backup runs: it copies the files first, then
briefly holds changes back while it copies what changed meanwhile, so the backup
is your Library as it was at one moment. A large Library with many PDFs can take
a few minutes. If a backup is stopped (Scient quits or the computer sleeps), the
next backup into the same folder removes what it left there.

A Library backup is not a backup of your projects. Each project's citation
keys, project notes, systematic reviews and citation style live in the
project's own folder, and so do the sources of a project that has not moved
into your Library. Your Zotero sign-in is not in it either.

The menu item is offered for a Library on this computer.

## Restore from a backup

Use this on a new computer, or after your Library was lost or damaged, to make
the Library what a backup holds.

1. Choose **Restore from a backup…** (the same submenu) and pick the backup
   folder. Scient checks every file of the backup against its list and copies
   it beside your Library. Your Library is not changed while this runs.
2. The Library then says the backup is ready. It takes the Library's place
   the next time Scient starts, so quit and reopen Scient when you are ready.
   Until then **Cancel** drops the copy and nothing happens. If Scient stops
   part way through putting it in place, the Library says to restart Scient to
   finish; until then no project can move its sources into the Library.
3. After the restart the Library is the backup: every source with its
   versions, notes, PDFs, highlights, collections, Trash and merges, as they
   were when the backup was made. Scient says what it restored.

Restoring replaces the whole Library; it does not add the backup to what is
there. If the Library that was there held anything, for example sources you
added after the backup, or sources Scient rebuilt from your projects on a new
computer, it is not deleted: it is kept as a folder beside the Library. The
message after the restart says where, and so does **Recent changes** for as
long as the folder is there. Scient never removes that folder. If you restore
again later, the folders kept by earlier restores stay listed too.

If you restored by mistake, or restored the wrong backup, open **Recent
changes**: the line of the restore has **Put it back**. The Library that was
replaced then takes its place again the next time Scient starts, as it was
kept, and the Library you restored is kept in a folder in its turn, so this
too can be taken back. A **Keep this project's sources in its folder** you chose in between
is kept. A source you added to a project in between is still cited there from
the details the project saved, and returns to the Library when the project is
next changed; its PDF and personal note stay in the kept folder. Until you restart, **Cancel** leaves everything as it
is. **Add its sources** on the same line is for the other case: you want to
keep the restored Library and only bring over what the earlier one had more.

If Scient is stopped in the middle of putting the backup in place, the Library
says it is part way through and finishes at the next start. Until then
**Cancel** is not offered and another backup cannot be chosen, because half a
restore must not be left behind.

Your project folders are not changed by the restore. A project's citation
keys and project notes stay as they are, and its sources are found again in
the restored Library. A source a project cites that the backup does not have
(it was added later) is not lost from the project: when the project is next
changed, Scient adds it to the restored Library again from the details the
project saved. That copy has no PDF, personal note or earlier versions; those
are in the kept folder.

Three things to know:

- A backup that is damaged, incomplete, or made by a newer Scient is refused,
  with the reason, and nothing is copied into place. If another backup was
  already waiting, it still waits, and the message says so.
- Extracted PDF text is not in a backup; searching inside PDFs works again as
  Scient reads them.
- If you chose **Keep this project's sources in its folder** for a project after the backup
  was made, that choice is kept: the restore takes it over from the Library it
  replaces, and the project goes on keeping its own sources. Only when that
  Library is gone altogether (a lost disk, another computer) is the choice
  not known, and the project's sources move into the Library again when it is
  next changed; you can move them back again.

## Add from another Library

Use this to bring into your Library the sources another Library has: the one a
restore replaced, or the Library on your other computer.

Choose **Add from another Library…** (**⋯** > **Backup and recovery** at the top of the
Library) and pick a backup folder made with **Back up My Library…**. For the
Library a restore replaced you do not need to find a folder: **Recent
changes** shows the restore with **Add its sources**.

Scient then adds the sources that are new to this Library with what belongs
to them: details and earlier versions, your personal note, read and star,
PDFs, highlights, and the collections they were in. Anything that could not
come (a PDF missing from the folder, a collection that could not be made) is
said in the message at the end. It runs in the background and the Library
says how far it is.

Highlights come with a PDF that is new here. If this Library already has that
PDF, its own highlights stay, and the message counts the source among those
that differ.

If a source cannot be put in one of its collections here (a collection is
full, or cannot be made), it still arrives, and the message names the
collection so you can file it by hand.

It never changes a source that is already in your Library. Sources that both
Libraries hold are left as they are here, also when the other Library has
something more for one of them, for example a note you wrote on the other
computer. So are papers that may be the same one entered twice: they are not
added a second time. A source you moved to the Trash or deleted here is not
brought back. The message at the end counts each of these.

### See what the other Library has more of

In **Recent changes**, the line of the addition has **Show differences**. It
lists the papers that were not added because this Library has them, or may
have them, where the other one has something this one lacks. Each is shown
with both sides: the two notes, the PDFs only the other has, tags, whether it
was read or starred there, and each detail that differs (title, authors, date
and so on). Each row says how the two papers stand now, so a paper you merged
or edited since is shown as it is. Looking changes nothing.

You can take three things, one at a time:

- **Add to my note** puts the other note under your own note for that paper,
  with a line saying where it came from. Your note is not replaced.
- **Attach** adds one PDF to the paper. Its highlights are not brought.
- **Add separately**, for a paper that may be one you already have, adds it as
  its own source and marks the two as not duplicates.

A note or a PDF makes a new version of that paper, which its History shows. A
paper added separately is a new source; move it to the Trash to take it back.
If a paper changed after the list was shown, nothing is done and the list is
read again. Details, tags, and read or star are shown but not copied: change
them on the paper if you want to.

The other versions are read from the folder you added from. If that folder
cannot be read (a backup on a drive that is unplugged), or holds another
backup now, the list still shows which papers differed when they were added,
and the actions come back when the folder does.

You can add from the same backup again, or from a newer one, as often as you
like: what is already here is skipped.

**Undo** is in **Recent changes**. It moves the sources that were added to the
Trash, but only those you have not used since. A source you edited, read or
starred, one a project now cites, one you put in a collection, or one whose
PDF you highlighted stays. A collection the addition made goes only when it is
empty again and you have not renamed or moved it.

Do not use **Restore from a backup…** to make one computer equal to the other
after you have worked on both: the restore replaces that Library, and a note
you wrote only there would no longer be in it (it stays in the folder the
restore keeps). Add from the other Library in both directions instead, and
take what differs from **Show differences**.

If you always finish on one computer before you start on the other, restoring
is the simple way: back up there, restore here, and this Library is exactly
the other one.

Only a backup folder, or a Library that a restore set aside, can be added
from. A Library that another Scient is using cannot; back it up there first.

## Project packages

A project package is a folder with everything this project uses from your
Library, for a collaborator, a supervisor, another computer or a backup: the
citation keys with their source details, project notes and their earlier versions,
the systematic reviews with every source they name (also sources only a review
names), the exact PDFs with their highlights, a paper's retraction or
withdrawal notices, and the collections those sources are in, with the
collections around them. Personal notes, reading state, saved searches and the
rest of your Library stay out; saved searches are yours, not the project's. It
is plain files: JSON, the PDFs and a `manifest.json` with every file's checksum.

Choose **⋯** > **Export** > **Save a project package…**. It saves the whole
project, whichever sources are selected or shown, to a new folder, "Scient
project package" with the date. In the desktop app, for a project on this
computer, it asks for the folder (starting beside the project). In the web app,
or for a project on another computer, it saves the package inside the project:
git then commits it with the project, PDFs included, and it takes disk space
there. Scient says what was left out because this Library did not have it, and
how many earlier values kept after a merge Undo stay in the project instead of
going into the package (the package's `README.md` says the same).

People and agents can save or import a package at the requested path on the
computer running the project, including outside the project. No earlier panel
action is needed. A package cannot be saved or read in the project's `.scient`
folder, cannot overwrite an existing package, and cannot read payloads through
links that lead outside its folder.

To bring a package in, choose **Import sources** > **Import a package**, then its folder
with **Choose a folder…** in the local desktop app, or pick one of the package
folders at the top level of the project. In the web app, copy the package
folder into the project first, then open **Import a package** to find it. Scient
checks every file against the manifest first and refuses a package that
changed. A PDF missing from the manifest is reported as unavailable and is
never opened. Scient prepares each paper's PDF copies before joining it, so
other Library edits can finish while those copies are being made.
A paper joins one your Library already has only when the two are
clearly the same work (the same identifier, title and type) and you have not
marked them as not duplicates or chosen **Keep separate** for this project.
Keep separate still holds if the papers’ details later agree. These checks
also apply when the paper there has the same ID or was matched by an earlier
import, so a paper corrected since to another work is not joined. One that
only looks alike (the same title, first author and year), or that contradicts the paper there, is added as its own
paper, and nothing from it is attached to the other. A paper that changes here
while the import is joining it is left as it is and named; import the package
again to bring that one in.

What an import joins to a paper you already have:

- PDFs it lacks, and highlights: a highlight changed differently on both
  computers keeps yours, and clicking it shows **Another computer's version**
  with **Use this version**.
- Retraction, withdrawal and other notices it lacks, even when this computer
  checked the paper before, marked as from another computer's check; the more
  serious state shows. Its identifier check is taken only when this computer
  never checked it. An abstract is added when the paper has none.
- A project note: one this project already has stays, and the package's text
  and earlier versions join **Earlier versions**; a project entry without a note takes
  the package's.
- A review that differs from this project's becomes a review with another
  version, to keep, replace or combine; so does a review whose decisions are
  the same but whose copy of the sources differs, even a large review whose
  copy is split into several files. Records only the package's copy describes
  stay available when you choose that version.

Anything that could not be imported is named, never counted as imported. This
works with an empty Library and without the computer the package came from.
Importing a package is a deliberate import, so a paper in it that you deleted
for good comes back. A fresh checkout finds that imported copy even when its
citation details are incomplete; deleting it for good also stays deleted in
fresh checkouts until you deliberately import it again.

The import's message has **Undo**. To return later, choose **⋯** >
**Recent changes** and, under **Package imports**, **Show package imports**. It lists this project's imports with their
dates, counts and Undo when available. Open **What stayed** after Undo for
the full list of changed additions and evidence kept; **Show them** opens the
papers still in your Library. The list remains after closing and reopening
Scient. If a receipt cannot be read, the list names the skipped file and keeps
showing the healthy imports. If a current paper cannot be read, its import and
history still appear with a notice; the paper list may be incomplete.
Undo removes only unchanged project additions:
new pins, new collections, and a note it gave a pin that had none. Anything
changed since or used by another import stays. Every paper and PDF stays in
the Library, including papers used by other projects or by a pin whose note
you changed. The result says how many imported papers remain; **Show them**
opens the Library filtered to those papers. Use the ordinary **Move to Trash**
action if you no longer need one, or **Show all** to clear the filter.

Undo leaves, and lists, evidence the import joined: extra PDFs, notices,
abstracts, earlier note versions, highlights, collection memberships, reviews
and review versions. An old receipt without recorded versions keeps everything.
If a step fails, Undo says so and stays available to run again.

## Review and manage a source

Select a source to inspect its title, creators, publication details,
identifiers, abstract, tags, metadata warnings, and imported PDF. Opening the
PDF uses Scient's normal [PDF reader](pdf-reader.md), so you can move between
the library, source details, the document, and your conversation. **Back**
returns to the list as you left it: search, order, view and selection.

When details could not be found, one quiet line under the authors names them,
for example "Not found: date, identifiers"; a PDF titled by its file name says
"Not found: title" until its details are found. **Edit** is the place to add
them.

Under the authors, one row holds **Mark read**, the star, **+ Tag** and **+
Collection**, then the source's tags and collections. When the page is wide,
the publication details, identifiers and categories stand in a column on the
right, beside the abstract, reference, highlights and notes; when it is narrow,
they follow the abstract two to a row, and one left alone takes the whole row.
However wide the panel, the page keeps a comfortable reading width.

**Used in this project**, on a source that is in this project, lists every
place the project's Markdown and LaTeX documents cite it: "Cited 6 times in 3
documents.", then each document with its count. Open a document's row to see
each citation's line, page and the sentence around it; choose one to open the
document at that line. Only citations in the text count: code, math, links and
LaTeX comments are not read, and a source only listed with `\nocite` is named on
a line of its own, not counted. A citation counts when its key is one of this
project's keys for the source (after a merge a source can have several). When a
document names a bibliography file that defines the key, including the
`references.bib` Scient keeps (you may have edited it), the entry must name the
same work: compared by DOI, PMID or arXiv ID, or by title and year when neither
has one. One that names another work is not counted and is named on a line of
its own ("main.tex: smith2020 names another work in refs.bib"); one with nothing
to compare is shown as "not confirmed to be this source", and so is a key the
document's bibliographies do not define. A LaTeX file brought in with `\input`,
`\include` or `\subfile` uses the bibliography of the document that includes
it; when two such documents disagree about the key, its citation is not
confirmed. If some documents could not be read (too large, a link, an unreadable
folder or bibliography), the section says how many and **Details** lists them;
it then never says the source is not cited. The list is read again
when you open the source, when the Library changes and when you come back to
the window.

When the publisher or Retraction Watch has reported that a work was retracted,
withdrawn, flagged with an expression of concern or corrected, the source says
so in one line under its authors, with a link to the notice, and the Library
list shows it beside the source. Scient learns this from Crossref (or PubMed)
when the source is added and each time you refresh its metadata. If its DOI or
PMID no longer exists, or now names a different work, the source says that
instead.

About once a week Scient also checks the papers already in your Library, so a
paper that is retracted after you added it does not go unnoticed. It downloads
the public Retraction Watch list from Crossref and compares it with your
Library on this computer, by DOI and PubMed ID; nothing about your Library is
sent anywhere. A paper with a notice it does not show yet gets it, as a change
in the paper's **History**, and **Activity** lists what was
found, for example "The weekly check found: 1 paper was retracted." Choose
**Show** to list those papers and **Dismiss** when you have seen them; a
notice is announced once. A paper you add or restore is checked at the next
weekly check, even when the list has not changed since the last one. If Retraction Watch lists a retracted paper as
reinstated, its retraction is removed and the line says so. A retraction the
weekly check found, or found already shown on the paper, stays when you refresh
the paper's metadata, even if the publisher's record no longer mentions it.

The weekly check finds retractions reliably. It finds an expression of
concern or a correction only when Retraction Watch lists it; the publisher's
own corrections are found when you refresh the source's metadata. A paper
without a DOI or PubMed ID is not checked, and neither is the Trash. The list
is about 70 MB and is downloaded only when your Library holds a paper with a
DOI or PubMed ID. Without a connection the check changes nothing and tries
again a few hours later.

Use **Edit** to correct the metadata. Under **More details** the source shows
what it has beyond its main details: edition, place of publication, series,
number of pages, a report's number, the date you accessed a page and the
like. Change one, remove it, or choose **Add a detail…** to add one from the
list. These are used when the source is cited (a book's edition, a report's
number), and each is recorded in the source's History like any other edit. If
the paper changes while you edit it (a PDF arrives, or an agent or another
window edits it), the editor stays open: the fields you changed keep your text,
the others show the latest version, and **Save** works as usual. Use **Refresh metadata** when you want
Scient to look up the saved identifier again. Without a supported identifier,
Scient checks the attached PDF. Fields you or an agent edited or deliberately
cleared stay as you left them. The PDF stays in place and History keeps the
previous version. Scient blocks
conflicting exact identifiers and asks before accepting a possible duplicate
as a separate source. An agent can refresh a source's metadata the same way;
the change is credited to the agent, and **History** can restore the earlier
version.

A source without a PDF that has a DOI or a link offers **Get PDF** in its
details, and the **⋯** menu offers **Get the missing PDF** (or **Get _N_
missing PDFs**) for every such source in the list; see
[Accounts](accounts.md) for how Scient reaches closed papers.

Use **Move to Trash** from the source actions to remove a source from your
Library; in **This project** a row's menu also offers **Remove from this
project**, which keeps the paper in your Library. Choose
**Undo** in the message that appears to put it straight back, or choose
**Trash** in the **⋯** menu at the top of the Library later to restore it. When
you move several at once, or undo that, the message says how many did not move
and why. Its PDFs stay in
your Library while it is in the trash. Importing a paper that is in the Trash
again brings it back with the details you import, and keeps its PDFs, its star,
its citation key and your note (unless the import brings a note of its own; the
earlier one stays in its History). **Empty trash** deletes the sources in
it for good, with their saved versions, what Scient kept of their Zotero items
(Zotero's notes among it) and any PDF no other source in your Library or the
Trash has; saved versions keep no PDF, since restoring one never brings a PDF
back. Deleting one source for good removes such PDFs the same way. It
deletes only what the list showed you: if something was moved to the Trash or
restored after you opened it, nothing is deleted and the list is read again for
you to confirm.
When the last retained reference to a collected PDF is gone, Scient also removes
its extracted text and highlights; if a file is in use, it tries again at the
next deletion. A deletion that was interrupted is no longer listed: the Trash
shows **Finish deleting** for it, and the next deletion of anything finishes it
too. A request to delete a paper for good names that one removal, so it never
deletes a copy you imported again later. This is not secure erasure: an
unreadable file can leave orphaned material, and existing backups, sealed
migration copies and project snapshots are not erased.
Removing a source never changes Zotero. Moving a paper to the Trash removes it
from your Library, not only from this project. Projects that have it, this one
included, keep its citation details and list it as "Not in this Library" until
you restore it; the message says how many other projects have it. **Empty
trash** asks "Delete _N_ papers for good?" and nothing more. A paper deleted for
good stays out of your Library, and projects that still cite it keep citing it
from their own copy of its citation details, listed as "Not in this Library".
An agent that deletes a paper for good is told which projects still cite it.
Only a deliberate import puts it back: adding the paper again, or importing a
project package that has it. Moving another project into your Library, or an
old copy of a project, brings back neither the paper nor its PDF. Opening a
fresh checkout keeps it deleted even when the project's saved citation details
contain only a title. A copy that a merge took away is not in the Trash: the
merge's **Undo** brings it back, also after the Trash is emptied, until the
merged paper itself is deleted for good.

Every change to a source is kept as a version. Choose **History** from the
source actions to see who changed what and when, and **Restore** an earlier
version; restoring saves it as the newest version, so nothing is lost. Restoring
brings back the paper's details only: **My note**, the paper's PDFs and its Zotero
link stay as they are now, so a version that changed only those offers no
**Restore**. Typing in **My note** saves as you go, and one stretch of typing
(up to ten minutes) is one version. Scient keeps the first version and the
latest 49 of each source.

If a source's file cannot be read, the Library still lists the others and says
which file it skipped.

## Highlight and annotate PDFs

Select text in any PDF in your project, including a source's PDF, and choose
**Highlight** or **Note** in the bar that appears. Highlights stay on the page
the next time you open the PDF; a passage with a note is underlined. Click a
highlight to add or change its note, **Remove** it (choose **Undo** in the
message to bring it back), or **Quote in my document**. A highlight a project
package brought with a different note shows **Another computer's version**;
**Use this version** makes it current, as a new change.

To mark a figure, a table or any other part of a page, choose **Mark an area**
in the PDF's **More** menu and drag across the page. It needs no text, so it
works on a scanned page before its words have been read. Add a note in the box
that opens, or choose **Done** to keep just the marked area. A marked area with a
note has a dashed outline. It stays on the same part of the page when you zoom,
and opens like a highlight when you click it. Press `Esc` or choose **Cancel**
to stop without marking anything.

**Quote in my document** puts the passage into the Markdown or LaTeX document
in this project that you used last, as a quotation followed by its citation:
`[@key, p. 4]` in Markdown, `\cite[p.~4]{key}` in LaTeX. The page is the one
printed on the page when the PDF labels its pages (a journal article printed
1121–1130 gives `p. 1123`), and the PDF's own page number when it does not.
The key is the citation key of the source the PDF belongs to, so the quote is
cited from your Library. When several sources share one PDF (the chapters of a
book carry the book's PDF) and you did not open it from one of them, Scient asks
which source to cite. A PDF that is not a source is named by file and page
instead. If no document is open, the quote is copied as Markdown so you can
paste it.

A source's details list the highlights, notes and marked areas on its PDFs in
reading order. Choose a passage to open the PDF at it; a marked area opens the
PDF. Passages an agent added say so.
Highlights imported from Zotero keep their colour, and an underline stays an
underline. Below them, **From Zotero, not placed on the page** lists the ones
an import could not place, with their page; choose one to open the PDF, or
**Remove** it.

Highlights belong to the PDF's content, not its file name: the same PDF moved
or copied elsewhere in the project keeps them. If a PDF is replaced by a
different version, Scient shows each highlight only where its text can still be
found on its page. Highlights on a source's PDF are kept in your Library, so
they show in every project that uses the paper. Highlights on other PDFs in the
project are stored in the project, in `.scient/annotations/`, so they travel
with it.

## Search the full text

Scient reads the text of every page of every PDF in the Library and keeps it
in your Library, so you can search inside the papers. Type at least three
characters in the Library search: under the sources whose title, authors or
other details match, **In full text** lists passages from the PDFs that match,
with their page. While a filter is on, only the sources it keeps are searched.
Choose a passage to open the PDF with the matching words highlighted. Put a
phrase in quotes to require it; longer words also match words that start with
them, so `randomis` finds "randomised".

Reading runs in the background after a PDF is added. While it is still going,
the results say how many PDFs are left. A scanned PDF without a text layer
cannot be searched.

A quote you take from a Library PDF with **Ask in chat** records which file it
came from, so it can be found again exactly.

## Ask the Library

To ask a question that should be answered from your papers, choose **Ask the
Library** beside **This project / My Library** (shown once the Library has
sources; without an open chat it is greyed out and says so). It puts this sentence at the start of the chat's message box, before
anything you have already typed:

> Answer from the papers in my Library: search their full text, cite the paper
> and page for each claim, check any quotes, and say so if my Library does not
> answer it.

Type your question after it and send it. The answer gives the paper and page
for each claim, and quotes are checked against the PDF text first. When the
papers do not answer the question, the agent says so plainly; if it then uses
the web, it says that too.

You do not need the button for this. Whenever a question is about the
literature and the project has a Library, the agent follows the same rules by
default. The button makes them explicit for one question.

## Compare sources

Compare is experimental. Select two or more sources (Command-click, or
**Select** from a source's actions) and choose **Compare** in the bar at the top
of the list. It puts a request naming each source at the start of the chat's
message box, ending with `Question:`; type what you want to compare, for example
"which outcomes did they measure, and in whom?", and send it. Without an open
chat the button is greyed out. One request names at most 12 sources; with more
selected, it names the first 12 and says so. You can also ask for a comparison
in your own words.

The agent reads each paper with the Library's tools and writes the comparison
to a new Markdown document in the project, such as
`comparisons/outcomes.md`, which you can edit like any other. It begins by
saying it is an agent's draft to check against the papers. The question sets
the columns. In each cell:

- what the paper reports, a value worked out from reported values (with the
  working and units), or an interpretation, which starts with
  "Interpretation:";
- a citation to the paper. The page in the citation is the one printed on the
  page, when the agent could see it; the PDF page it read is always written
  beside it, as "(PDF page 4)";
- **Not reported** when the paper says nothing about it, **Could not assess**
  when its text was not available, and **Not checked** when the agent did not
  look. A cell is never left blank.

The document also says when two papers may report the same study or use the
same data, and ends with what was read for each paper (full text, abstract or
details only) and the date. When you give no question, the agent proposes a
few and asks.

To use a finding in your writing, ask the agent to put it into a document you
name, for example "add a methods paragraph from this comparison to
`methods.md`". It changes only that passage, with the comparison's citations.

## Save from the Browser

In the Browser, choose **Save to Library** from the tab's menu. Select a
passage first to keep it in the source's note. Saving a page sets up the
thread's folder as a Scient project first if it is not one yet.

- On an article page, Scient reads the DOI, PMID, arXiv ID or ISBN the page
  states, checks it at its registry and saves the work with the registry's
  details, the same check an agent's add gets. A page that names an identifier
  that does not exist is not saved.
- When the page's own title does not match the work its identifier names, or
  the page has no title, it is saved as a web page instead, so a passage is
  never filed under a paper the page may only claim to be.
- Any other page is saved as a web page with its title and address.
- On a PDF tab, Scient downloads the PDF with the tab's sign-in and imports it
  like a PDF you dropped on the Library.

A saved passage starts with the address of the page it was selected on.
Saving a page that is already in the Library adds only a new passage to its
note.

## Organize sources

**Collections** group sources for a chapter, a project aim or a reading list.
A source can be in several collections, and putting it in one never changes the
source itself. Open the filter button beside the search box and choose
**Collection** to show one collection or to create a new one. In a source's
details, **+ Collection** sits in the row under the authors, beside **Mark
read**, the star and **+ Tag**, followed by a chip (a folder icon) for each
collection it is in: select a chip to list that collection, or its ✕ to take the
source out. Deleting a collection keeps all of its sources, and **Undo** in
the message brings the collection back.

A collection can hold subcollections, and those can hold their own, to ten
levels. Show a collection and choose **New subcollection…** from the actions
beside the filter row. In the **Collection** list, the arrow beside a
collection folds and unfolds what is under it (on the keyboard, Right and
Left); the number beside it counts its sources with those of everything under
it, and showing a collection lists them all. Two collections in different
places can have the same name. Deleting a collection that has subcollections
moves them up one level, and **Undo** puts them back under it.

**Tags** are short labels such as a method or a screening decision. In a
source's details, use **+ Tag** in that same row to add an existing tag or create
a new one; each tag is a chip with a tag icon, and its ✕ removes it. Selecting a
tag shows every source with that tag. A Library you can only read shows the
chips without **+** or ✕.
Tags match without regard to capitals, so `RCT` and `rct` are the same tag.

The filter button also narrows the list by type and by whether a source has a
PDF, and, once Scient has looked them up, by **Study design** and **Topic**,
each with how many sources have it. Study design comes from PubMed for papers
it indexes (randomized trial, meta-analysis, systematic review, cohort study,
case-control study, case report, review, or another design); a paper with
only a DOI is found in PubMed by its DOI. Topics are a preprint's arXiv
categories and the main OpenAlex topics of a paper. Scient looks them up in
the background, a few dozen papers per request, and again when you refresh a
source's metadata; a source's details show them under **Categories**, with the
publication details (they come from the registry, not from you), each by its
full name, and selecting one lists the sources that share it. The lookups use the contact
email from Library settings when one is set, and need no key. While a filter is on, a row under the search box shows each part, how many
sources match, and actions to rename or delete the collection or to save the
search. **Saved searches** keep the search text and filters under a name;
choose one from **Saved searches** to run it again.

To change many sources at once, choose **Select** from a source's actions, or
Command-click (Ctrl-click on Windows and Linux) a source. Then select more and
use the bar at the top of the list to add or remove a tag, add them to or take
them out of a collection, set their type, or move them to the Trash. Tag and
type changes are saved as a new version of each source, so they appear in its
history and can be restored like any other edit. **Undo** in the message that
appears reverses the whole change: each source gets back its type, the tags
that were added or removed, and its collections. A change someone made to a
source since then is kept, and the message says what was kept. If part of an
Undo fails, the message says so and **Try again** finishes the rest. With more
than 500 sources selected, the bar shows how far the change is and **Stop** ends
it after the sources in progress; what changed by then stays changed, and one
**Undo** reverses it. If the connection drops in the middle, the message says
which sources have an unknown outcome, and Undo does not cover those. Another
change to sources is refused until this one finishes. The latest 250 bulk changes can
be undone; a change to more than 500 sources counts as one for every 100 of them.

Collections, saved searches, study designs and topics are kept in your
Library, so they show in every project; choose **My Library** to see every source in
a collection.

### Recent changes

Choose **Recent changes** (in the **⋯** menu at the top of the Library) to see
the changes to your whole Library that are still on record, newest first, with
when each was made ("Today, 9:31 PM"; an agent's say **Agent**) and what can be
done about it now:

- **A bulk change:** what it did and to how many sources, with **Undo**. A
  change that was sent in several parts is one line and is undone as one. Undo
  does not reverse what you decided later: a tag that was added to a paper or
  removed from it after the bulk change stays as it is, and so does a type
  that was changed since. The line then reads "Undone; _N_ changed since and
  were left". Collections keep no record of when each paper joined, so Undo of
  a collection change puts back the members the bulk change added or removed
  wherever they still are. A collection the bulk change made is removed only
  when it is empty again and you have not renamed or moved it. When only the later parts of an old, large change
  are still on record, the line says so and Undo covers those.
- **A merge:** the two papers, with **Undo**, or why it can no longer be
  undone. A pair that was merged, undone and merged again is listed once.
- **An import** from Zotero, a reference file or PDF files: how many sources it
  brought, and how many of them are in the Library now if some were merged or
  removed since. **Show sources** lists them.
- **A source in the Trash**, with **Restore**.

This is not a full history, and it shows the 400 newest changes at most. Edits
to one paper are in that paper's **History**.
Changes to reading status and stars, and removals from a project, are not
recorded. A restored source leaves the Trash and this list, and emptying the
Trash leaves no line. Package imports are at the end of the list, under
**Package imports**, when the project has any; the move of a project
into your Library and "not duplicates" decisions stay where they are (**⋯** >
**Backup and recovery** and **Possible duplicates**).

## Run a systematic review

Choose **Systematic reviews** (in the **⋯** menu at the top of the Library)
to plan and record a systematic, scoping or rapid review. Each review keeps its
searches, duplicate decisions and screening decisions in the project, in
`.scient/library/reviews/`, and draws its PRISMA 2020 flow from them. The
review also keeps a copy of the details of every record it names, so it can be
screened on a computer whose Library does not have them. The
records it screens are ordinary Library sources, so import them first (for
example a database export, identifiers, or Zotero) and put each search's records
in a collection.

- **Records**: use **Log search** for each database search: the database, the
  search string exactly as run, the date and the number of results the
  database reported, with the collection or selected sources it brought in
  (select them in the list or put them in a collection first; the dialog says
  so when there is nothing to choose).
  Logging the same database, string and date again replaces that search. Add
  records found another way, such as from reference lists, with **Add
  records**. Sources the Library already merged on import count as
  duplicates; **Possible duplicates** lists pairs with the same title for you
  to resolve with **Keep first**, **Keep second** or **Not duplicates**.
- **Screening**: decide each record at **Title and abstract** and then at
  **Full text** with **Include**, **Maybe** or **Exclude** (choose a reason
  from the review's list or type another). With the record focused, press I,
  M or E. **Skip** moves a record to the end; **Undo** in **Recent decisions**
  reopens one. Only records included at title and abstract reach full text.
  At full text, choose **Not retrieved** for a report you could not obtain:
  it is counted as not retrieved, not as excluded. Deciding a report means you
  retrieved it.
- **PRISMA** shows the PRISMA 2020 flow: records screened and excluded,
  reports sought for retrieval and not retrieved, reports assessed for
  eligibility and excluded with their reasons, and studies included. Work not
  done yet is shown separately as awaiting screening, retrieval or assessment;
  a record marked **Maybe** is still awaiting. **Copy as Mermaid** copies it
  for a Markdown document. In reviews made before retrieval was recorded, a
  full-text exclusion with the reason "Full text not available" counts as not
  retrieved.

Choose **Edit review** from the review's actions to set its title, review
question and the exclusion reasons offered when you exclude a record. Deleting a
review never removes its sources, and **Undo** restores it. An agent
can do all of this too, using the built-in **systematic-review** skill; its
decisions are marked "by agent" and you can change any of them. Agent screening
is not an independent second reviewer.

## Choose a citation style

Each project has one citation style. It formats the reference shown for each
source, the reference you copy, and Markdown exported to Word. To choose it,
open the Library's **⋯** menu and choose **Citation style…**, or select the
style name next to **Reference** on a source. Search by journal or style name
(for example "Nature", "Cell", "IEEE" or "Harvard") and pick a result; the
project's current style is at the top. **Remove** goes back to having no
project style.

The search covers the more than 10,000 styles of the
[Citation Style Language](https://citationstyles.org/) repository, through the
Zotero Style Repository. Twenty common styles come with Scient and work without
a network: APA 7, Chicago (author-date and notes), Cite Them Right Harvard,
IEEE, Nature, Science, Cell, AMA, MLA, ACS, NLM/Vancouver, Elsevier Vancouver,
BMJ, The Lancet, NEJM, PNAS, PLOS, Elsevier Harvard and Springer author-date.
When the catalogue cannot be reached, the picker says so and searches those.

The chosen style is saved in the project, under `.scient/citations`, so the
project formats references the same way offline, for a collaborator and in CI.
Most journal styles borrow the layout of another style; Scient saves that style
too. If the style's file goes missing, is damaged or formats nothing, or the
project's style cannot be read, Scient names the problem and the style it used
instead; it never switches style without saying so.

## Copy a formatted reference

Open a source and choose **Copy reference**. The reference is in the project's
citation style; a project without one uses **Vancouver** or **APA 7**, chosen
on this computer as before. Formatting uses the metadata stored in the project
and does not require Zotero to remain open. The style changes only the
displayed reference, not the saved source.

Incomplete metadata can produce an incomplete citation, so review visible
warnings before using it in a manuscript. Scient does not silently fill
unknown values.

## Cite sources in your documents

Every source has a **citation key**, such as `lovelace1843notes`. A key that
came from Zotero (including Better BibTeX) or a `.bib` file is kept; otherwise
Scient makes one from the first author, the year and the first word of the
title, adding a letter when another source already has it. A key never changes
by itself. To rename one, edit the source and change **Citation key**; citations
in the project's Markdown and LaTeX documents follow the new key. Code, math,
links and LaTeX comments or verbatim text are left as written. If a document
cannot be changed (for example a linked file), Scient lists it so you can
update it yourself.

- **Markdown:** type `[@` and pick a source from the list (by key, author, year
  or title). Press Enter or Tab to insert it; Escape closes the list.
- **LaTeX:** type `\cite{` (or `\citep{`, `\citet{`, `\parencite{`,
  `\textcite{` and the other natbib and biblatex forms) and pick a source from
  the list, by key, author, year or title, in Visual and in Source. Before
  you type, the list starts with the entries of the `.bib` files the document
  links (the first 24), then this project's Library sources; once you type,
  both are ranked together by how well they match. If the document does not load
  `references.bib` yet, the list says which line to add. In Source, a file that
  another file includes is offered Library sources only, because its `.bib`
  files are named in the main file. **Insert citation** lists Library sources
  after the document's own `.bib` entries.
- **Open what a citation names:** click it while reading, or Control-click
  (Command-click on a Mac) while writing, in Markdown and in LaTeX (Visual and
  Source). See [From a citation to the passage](#from-a-citation-to-the-passage).

Scient keeps `references.bib` and `references.json` (CSL-JSON) at the project
root up to date with the Library, so LaTeX, Pandoc and Overleaf can use them.
When you change a paper, every project on this computer that cites it gets the
change in these files right away, not only the project you have open. Add `\bibliography{references}` to a LaTeX document, or
`bibliography: references.bib` to a Markdown document's front matter. If you
edit one of these files yourself, Scient keeps your edits and says so in the
Library: choose **Import new entries** to add entries you typed to the Library,
or **Use Library version** to write the file again from the Library. Scient
never writes over a `references.bib` it did not create, or over a change you
save while it is writing. If a write fails part way (for example on a full
disk), the earlier text is kept beside it as `references.bib.kept-…`, and the
Library says where until you delete that copy. These files hold the same entries as **Export** to
BibTeX or CSL-JSON, without abstracts: abstracts make the files several times
larger and no document needs them. The Library keeps every abstract, and
**Export** (or an agent's export) still writes them.

### From a citation to the passage

Opening a citation goes as far as the citation says:

- **A page** (`[@key, p. 4]`, `\cite[p.~4]{key}`): the source's PDF opens at the
  page printed "4". A PDF without printed page numbers opens at its fourth
  page. When two pages carry the same number, the first is shown and Scient
  says so; a page the PDF does not have is said too. Page jumps use the
  source's first PDF.
- **A quote made with Quote in my document**: the PDF opens with that
  highlight shown. If the highlight was removed or the quote edited, it opens
  at the cited page instead, and says why. When the same words are highlighted
  more than once, the cited page picks the one; if it cannot, the page opens
  and Scient says the passage is highlighted more than once.
- **No page, or a chapter or section** (`chap. 3`): the source's details open in
  the Library.
- **A source without a PDF here**: its details open, with a note that it has
  no PDF.
- **A source's other key** (one kept after a merge): opens that source, like
  its first key. Typing a new citation offers only the first key.
- **Several sources** (`[@a; @b]`, `\cite{a,b}`): a menu asks which to open,
  showing each one's author, year, page and title. In LaTeX, clicking one key
  of the list opens that one directly: in Source, and in Visual where
  citations are numbered. When the Visual editor cannot be edited (while it
  loads, for example), a plain click opens the citation.

Before opening, Scient checks which work the key names in that document. If
the document's bibliography (its own `.bib` or CSL-JSON file, the
`references.bib` Scient keeps, or that of the LaTeX file that includes it)
defines the key as another work, the Library source is not opened, and Scient
says so. If the entry cannot be compared (no DOI, PMID or arXiv ID), the source
opens with a note that it is not confirmed. A citation whose key is not a
Library source of this project, for example an entry only in the document's own
`.bib` file, is left to the editor. In LaTeX Source, a citation broken across two
lines cannot be opened by clicking, and citations inside verbatim text are not
citations.

### Export to Word with a citation style

Markdown exported to Word formats its citations and bibliography with Pandoc.
The style comes from, in order:

1. the document's own `csl:` in its front matter: `apa`, `vancouver`, or the
   path of a `.csl` file in the project;
2. the [project's citation style](#choose-a-citation-style);
3. **Settings → Documents → Word → Citation style** (Chicago author-date, APA 7
   or Vancouver).

If the project's style cannot be read, the export's notices name it and the
style used instead. Citations whose keys the document's own references do not
define come from the Library. Changing the style changes only the exported
file, never a source.

## Check references

Choose **Check references** in the Library's **⋯** menu, or in the menu of a Markdown,
LaTeX or Word document. Scient checks the Library, or the chosen `.md`, `.tex`,
`.bib` or `.docx` file together with the bibliography files it names and the sources its
citation keys name: this project's keys, including papers it only keeps as
citation details. A fix to a Library source changes that source in your Library. Each DOI, PMID, arXiv ID and ISBN is looked up
in its registry, the same way sources are checked when they are added.

The results list what needs attention, most serious first:

- **Problems**: an identifier that does not exist or belongs to a different
  work, a retracted work, and a citation with no bibliography entry.
- **Warnings**: a correction or expression of concern, a title, year, venue,
  volume or pages that differ from the registry, a missing required field, a
  duplicate key, and two entries for the same work.
- **Notes**: a preprint that has a published version, and an entry nobody cites.

**Apply** writes the registry's value into the `.bib` entry or the Library
source; **Apply _N_ fixes** does this for every fix in the list. If the file or
source changed since the check, the fix is refused and the check should be run
again. An entry whose key another entry also uses gets no fix until each has
its own key. **Open** goes to the source or the line in the file, and a notice or
published version opens in your browser. **Ignore** hides a finding from later
checks of the same file; **Show ignored** lets you restore it.

The check compares reference details only. It does not judge whether a cited work
supports the sentence that cites it, and a reference without an identifier is
counted but not looked up. When a registry does not answer, the results say the
check is incomplete.

### Word documents

A Word document (`.docx`) is checked the same way, with two differences in
what is read.

- **Citations inserted with Zotero, Mendeley or EndNote** carry the cited works'
  details inside the document. Scient reads those details, not the text Word
  shows, looks each work up by its DOI or PMID, and names it in the results by
  its title. Two works that share a title and year are checked as two. A work
  is matched with your Library by its Zotero item in the same Zotero library,
  or by its DOI or PMID; the results say how many cited works are not in the
  Library. A work that could be more than one of your sources, or whose DOI or
  PMID differs from the source its Zotero item names, is not matched with any,
  and the results name it. A citation from a Zotero that was never synced with
  zotero.org is matched by DOI or PMID only. A work
  Zotero's bibliography editor left out of the list is reported, and works it
  added to the list without a citation are counted. In such a document,
  citations typed by hand are not read.
- **A document without them**, or with citations from another tool, is read as
  text: numbered citations (`[3]`, `[1–3]`, superscripts) or author and year
  (`(Smith et al., 2020)`) are matched with the list under the last
  **References** heading (or **Bibliography**, **Works cited**, **Literature
  cited**). A DOI, PMID, arXiv ID or ISBN written in an entry is looked up.

The body text, tables, text boxes, footnotes and endnotes are read. Tracked
changes are read as if accepted, and the results say so: a citation deleted
with tracked changes is not checked. Comments, headers and
footers are not read; the results say so when the document has comments.
Findings in a Word document have no line to open and no fix to apply: correct
the citation in Word, or in your reference manager, and check again. Older
`.doc` files are not read.

## Work with agents

In a project conversation, an agent can search and read the same Library you
see, this project's sources or all of them, maintain both notes, add papers to
this project or remove them, mark them read or starred, merge duplicates, update metadata, attach or detach a project PDF,
move a source to the Library Trash (which takes it out of every project; to
take it out of this project only, it removes it from the project) and restore
it, restore an earlier version, or add a new one. It can also organize the Library the way you can: create, rename and
delete collections and subcollections, save searches, list a collection, a
tag, a study design or a topic, change tags, type or collections on many
sources at once, sort sources into themes (it creates the collections and
fills them in one change, which **Undo** reverses whole, removing the
collections it made), and run a systematic review. It
can import a reference file from the project (`scient_sources_import_file`),
which attaches the same linked PDFs and reports the same unreadable entries and
fields not kept, and write this
project's sources, or the ones it names, to a project file in any of the four formats (`scient_sources_export`),
never replacing an existing file unless asked to. It saves and imports project
packages, lists this project’s imports with dates, counts and what stayed,
and undoes an import by its receipt and restores the copy from
before a move with `scient_sources_organize`. To change a note for this project
it must say which note it read; if the note changed since, nothing is written
and it gets the current note to reconcile. When this project cites one paper under two keys (after
a merge), it names the citation key to read or change that key's
note and its earlier versions; taking that paper out of the project removes
both keys, as you do. Everything an agent changes is credited to it
and can be undone the same way as your own changes.

An agent cites sources with `scient_sources_cite`: it gets the citation to
write (`[@key]` or `\cite{key}`) after Scient checks each source against its
registry, and it reports problems such as a DOI that does not resolve, a
retraction, or a published version of a preprint, without refusing the
citation. `scient_sources_bibliography` writes or checks the managed
bibliography files and can import or replace hand edits, as you can; it also
sets the project's citation style, which `scient_sources_list` finds by
journal or style name. An agent can also read where this project's documents
cite a source, the same list as **Used in this project**, with `uses` on
`scient_sources_get`.

Before an agent adds a source, Scient looks up its DOI at doi.org, its PMID in
PubMed, its arXiv ID at arXiv or its ISBN in Open Library and Google Books. An
agent can also add a list of identifiers at once, as you can with **Add by
identifier**. If the identifier does not exist, or it belongs to a paper with a
different title, nothing is added and the agent is told what the registry
found. When the identifier checks out, Scient stores the registry's title,
authors, date and journal instead of the agent's. The source's details show
that an agent added it and whether its identifier was verified, not yet checked
because the registry could not be reached, or missing. After an agent changes a
source, its details say "Edited by agent". You can edit or remove these sources
like any other. The Library panel shows what an agent added or changed as soon
as that agent's turn ends.

Agents check references with the same tool the dialog uses
(`scient_references_check`), and apply fixes or ignore findings with
`scient_references_resolve`. The built-in **references** skill guides an agent
through a full reference review: reference details first, then whether each source
supports its sentence, missing citations, newer versions and contrary evidence.
It applies only fixes you asked for and proposes the rest. When you ask only
for a check, it leaves your draft, your bibliography and your Library as they
are: it reads the papers already in your Library, fetches none, and lists the
ones it could not read. A page it names is the PDF page, counted from the first
page of the file, unless it says "printed page".

The built-in **compare-sources** skill guides an agent through a comparison of
the sources you name, as described in [Compare sources](#compare-sources). It
writes only the new comparison document, and the one passage you ask it to put
into your writing.

Results from the PubMed, Semantic Scholar and OpenAlex connectors become
sources the same way: the agent passes the paper's PMID, Semantic Scholar ID or
OpenAlex ID, and Scient fetches the details and checks them at the DOI's registry.
A paper whose DOI does not exist is refused; one that only the catalogue knows,
with no DOI, PMID or arXiv ID, is added as unverified.
You can paste those IDs or links when you add by identifier, too.

When you ask an agent to get papers for your library, it fetches them with
`scient_paper_get` or `scient_papers_queue` and files each PDF on the paper's
source: the copy that shares its DOI or arXiv ID and does not disagree with
what the paper lookup and the registry say about its title and type, by the
rule in [Possible duplicates](#possible-duplicates). A paper that is not in the
Library yet is added from its DOI's registry details, the same check as above. Scient prefers the published version and falls
back to a free accepted manuscript or preprint; the source's details then say
"PDF is a preprint" or "PDF is the accepted manuscript". Each PDF also records
how it arrived: a free copy, the publisher, your university sign-in, or your
library's link.

Agents can read your highlights and notes, and highlight or note a passage by
quoting it when you ask; Scient finds the words in the PDF's text even when
spacing or line breaks differ, and tells the agent when they appear more than
once. An agent can also change, remove or restore a highlight. Its highlights
appear in the open PDF when you come back to the window.

Agents also search and read the PDFs' text, in this project's papers or the
whole Library, and check quotes against it before they give them to you: `scient_sources_search` finds passages,
`scient_sources_read_text` reads a paper page by page, and
`scient_sources_quote_check` says whether a quote is exactly in a paper (or the
same once spacing, ligatures and line-break hyphens are evened out), on which
page, and what the paper says instead when it is not there. An agent can also
save a web page with `scient_sources_save_page`, keeping a passage as you would,
and save a paper from its link alone, as a [link's card](link-previews.md) does.

The conversation's [permission mode](permission-modes.md) and provider approval
flow still apply to writes. Library tools read and change the current
project's sources and the Library, and never turn uncertain metadata into
verified evidence. As you can, an agent allowed to change things can back up the
whole Library into a folder you name, restore or add from a backup folder, and
put back a Library a restore kept; a Read only connection can do none of these. Agents can browse and import from Zotero, refresh from it
and send to it with the same rules as you; they change Zotero only when you ask
them to send. An agent brings a large collection 500 references at a time and
goes on until none remain; it does not go on with an import you stopped. An agent can also read the same **Recent changes** list as you,
so you can ask it to undo yesterday's tagging or to restore a paper it removed.

An agent can also [back up](#back-up-my-library) the whole Library into a
folder you name, [restore](#restore-from-a-backup) it from a backup or put back
a Library a restore kept, and [add from another Library](#add-from-another-library)
or undo that addition, and read how each stands, as **Backup and recovery**
shows it. A restore it asks for takes effect the next time Scient starts, as
yours does. To cancel a waiting restore it names the one it saw, so it never
cancels a restore you chose after it looked. It cannot yet take a single note,
PDF or paper from **Show differences**.

Agents you connect from outside Scient, such as Claude Code or Codex in your
own terminal, can use the Library too; see
[Outside agents](outside-agents.md#your-library).

## Current limits

The Library supports Zotero (on this computer or on zotero.org), direct PDF import
and reference files (BibTeX, RIS, CSL-JSON, EndNote XML). It does not yet
provide evidence grading. Automatic two-way sync with Zotero is not supported:
refresh and send are separate steps you run. Highlights need selectable
text: a scanned PDF without a text layer, chat attachments and generated PDFs
cannot be highlighted yet.
Your Library lives on one computer: each computer and each remote environment
has its own, and they are not synced yet. A project moved back into its own
folder cannot be moved into your Library again yet.
