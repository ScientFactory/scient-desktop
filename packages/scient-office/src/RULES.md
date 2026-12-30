# What must come of each edit

Tests take their expected results from here, never from what the code gives. If a result is not in
here, write the rule first.

## One at a time

1. **One person or agent changes the document at a time.** Every change names the turn and the
   version of the whole document. The server refuses anything else.
2. **The turn needs no button.** Whoever types first has it, and it passes when someone else wants it
   and its owner has paused: 2 seconds for a person, 1 for an agent, half a second when the agent has
   waited 10. An agent has it for one whole command and then gives it back. People go before agents.
3. **What someone types without the turn waits 2 seconds for it,** and then goes beside the paragraph
   as a draft. Letters are never lost. Only typing in the document counts, not in the chat. At the
   next pause the draft becomes a suggestion of theirs, if its paragraph is as it was when they
   pressed the first of those keys. Yes to that gives exactly what they wrote, and no what was there. A
   number or a word that changed is replaced whole, a number with its sign and exponent but without
   its unit. Their cursor then stands behind the letter they typed last. Otherwise it stays a draft,
   and nothing puts it in: when the paragraph changed, when it is about someone else's suggestion or
   stands inside one, when two drafts are about the same word, when they made a new paragraph or wrote
   in another look. Two drafts about one value (M4) all stay, also if only both together make it one:
   never `20 g` from `20 mg` and `10 g`, nor `20 mg/kg` from `20 mg` and `10 mg/kg`.
   - **The first letter sets the direction in a fresh, plain body paragraph.** Numbers and
     punctuation wait. Hebrew and Arabic start on the right, English on the left. Later language
     changes do not move the paragraph. Enter after automatic direction lets the next paragraph
     choose again. Direction goes in with the text and is undone with it. Preserve deliberate
     direction and alignment, style settings, existing content and suggestions.
   - **Spaces between scripts go with the paragraph.** Keep paired brackets with their contents
     and signs and percentages with their numbers. Preserve imported formatting and explicit
     direction controls.
   - **Keys that waited go in only where the person saw them go,** also if the turn comes at once. If
     someone else changed that paragraph since the first of them, all of them are a draft of the
     paragraph as it was then. _Ben types 9 into `10`, Ada makes it `30`: the draft says `190`, and the
     document never `390`._
   - **A click takes hold at once, also while keys wait.** Those go in where they were typed, and what
     comes next goes to what the person clicked or selected, wherever that is by then. The same goes for
     any selection the page makes. If their own earlier keys changed a part of what they selected, or
     the letters on both sides of where they clicked, it is not there any more as they saw it. Then what
     they type is a draft of the paragraph as they saw it, also a minute later, until they go elsewhere.
     _Ben types `Test ` in front of `End 30 days`, double-clicks 30 and types 9: it says
     `Test End 9 days`. He types 5 over the 3 in `End 130 days`, double-clicks 130 and types 9: it says
     `End 150 days`, and `End 9 days` is a draft._
   - **A word from an input method goes where they began it,** over what was selected there. Nothing
     that waits is done while it is composed. Until it is in, the page shows the document without it,
     and it is on a card like other letters. One that they cancel changes nothing.
   - **Over a selection in several paragraphs or cells** the first letter takes its place, and the next
     ones go on behind that, as with the turn. If someone else changed one of those paragraphs, the
     draft is the first of them, as it was then, with the letters over what was selected in it.
   - **A draft goes on until they go elsewhere.** What they type without moving the cursor belongs to
     it, however long they paused and whether or not it can still go in. A click, an arrow key or another
     selection ends it, also if they come back to the same place, and so does Discard. What they type
     then is an edit of its own. How something looks is about the document, not about the draft.
     _Ben types 2 over `10`, Ada makes it `30`, and a minute later Ben types 5: the draft says `25`, and
     the document stays at `30`._
   - **A new look is never a draft, and makes none.** It waits like a command: it is done once, when the
     turn is theirs, behind what they wrote before it, where they had selected. Until then the document
     says that it is not saved. Where they write by then does not move. Undo takes back the look first.
     If someone else changed what was selected, or how it looks, or they went from suggesting to editing
     meanwhile, nothing of the look is done and they are told that, once. If the window closes before,
     the next one tells it. What they wrote is not touched by any of that. _Ben types `abc` behind
     `Plain line`, selects the line and presses Bold while Ada writes: it becomes **Plain line**`abc`,
     with `abc` as his suggestion._
   - **When something they wrote did not go in,** and is a draft now, they go on in that where their
     cursor was, or over what they had selected. _Ben makes `120` of `10`, and that is refused: the next
     5 makes the draft `1250`._ Also when the paragraph is gone by then, as part of another one or
     altogether: the draft is what is left of it, and nothing of it goes back into the document.
   - **The cursor stays at the letters it stood at,** also when they stand there twice, struck and new.
     _Ben writes 5 in front of `118`, takes it back and writes 7: it says `7118`, never `1187`._
   - **Discard takes all of a draft,** also letters the editor had not put in yet. After Undo or
     Discard it does not come back.
   - **A window that closes keeps every key in the same draft,** over what was selected. A draft that a
     window finds when it opens stays one, and is no comment on a suggestion either.
4. **A window whose line broke, or that closed, loses the turn after 1.5 seconds,** if someone wants
   it. What was typed there goes in if nobody changed the document since. Otherwise it is a draft: the
   paragraph as the person last saw it, never put together from what they typed. A number that only
   got shorter counts, and one they changed back while nobody could tell whether the server had it.
   What the document says by now, also one that took its place, is no draft. What cannot be shown,
   such as an emptied paragraph or a new look, is told.
5. **Undo** takes back one's own steps, up to the last change by someone else. An agent's command is
   one step, and the person can take it back until something else changes.
   An agent can also name its own edit to existing paragraphs and take it back after unrelated
   work, even after a restart. Keep everyone's later work. If any of those paragraphs changed,
   or the edit also changed the document structure, refuse the whole request.
6. **An agent changes what it read.** If a paragraph it names has changed since, also one it inserts
   after, nothing of the command is done until it has read that again. A quote never ends inside a
   number: `10` is no part of `100`.
   - A repeated quote needs an exact, one-based occurrence or a longer quote. A table
     cell has its own paragraph ID and one-based grid coordinates. A thread belongs
     to its anchor paragraph. A reply, resolution, or style change invalidates an
     older read. A batch of paragraphs and tables stays in the requested order and
     undoes in one step. Inserting before a paragraph keeps its ID and its
     comments with the original words, even if the inserted text is identical.
   - **Replacing selected text uses the selection itself.** The only visible editor in
     this conversation and project must still have the same selection, with no typing or drafts
     waiting. Check the document version, both ends and the exact text again in the agent's turn.
     Check both editor positions against the paragraph read, since hidden text, optional hyphens
     and field results count differently. Earlier clients without those positions can still quote.
     Replace only that range in one body paragraph, even when the same text appears elsewhere.
     Refuse an ambiguous or unsupported selection. Other edits still use the usual paragraph reads.
   - **Text replacements preserve Word references.** Keep bookmark markers around a replacement
     and across a review decision, including when a heading consists of a single word. Refuse the
     whole command if a replacement would erase a bookmark, a comment thread, a hyperlink or a
     tagged value. The agent can still replace the text inside one of these objects.
7. **An agent that asks again gets the same answer.** An answer can get lost. The same command is not
   done twice until it was answered and the agent has read what came of it. That a paragraph is gone it
   knows once it has read all the others. An undo names the edit it takes back, is its own agent's
   alone, and is never done twice. A file is the same by whatever path.
8. **Whoever did something that was not done is told,** by a draft of what they wrote or by a notice.
   Not by both: when all of it is in a draft, nothing asks them to wait or to try again, on the screen
   or aloud. When a part of it is not, such as how new letters look, the notice comes too. What is done
   by itself later, or was told already, asks for nothing either. That a draft could not
   be stored is another matter, and is always told.

## Suggestions

1. **A replacement is one thing** until it is decided. Neither half can be decided or split alone.
   Unrelated suggestions stay separate even when Word repeats a revision number, author and date.
   A tracked paragraph break can join two parts of the same suggestion.
2. **A person editing directly in a suggestion accepts all of it first,** in the same step. So struck text never
   comes back beside new text. _Ada suggests 20 for 10, Ben types 30 over it: it never says `1030`._
   Typing beside a deletion that has no replacement leaves it open, even in the same word.
   _Ben types X in front of `a[gone]z` and gets `Xa[gone]z`._ Extending a suggested replacement
   to change the number accepts it. _Ben adds a zero to the suggested 20 for 10 and gets `200`._
   **An agent leaves pending suggestions intact.** It sees the author, original and proposed text
   and revision identity. Only an explicit accept or reject of the same suggestion it read can
   decide it. If the suggestion changed, even with identical displayed text, read again. A comment
   or an edit elsewhere leaves it open. Undo of a decision restores the whole suggestion.
3. **Its author can change it** with suggestions on. It stays one replacement. An agent can
   revise its own proposed text this way. Another agent with the same display name cannot.
   Splitting a tracked formatting range to comment or add formatting keeps it under review.
4. **What someone suggests about another's suggestion is a comment on it,** also in the middle of its
   new text: _Ada suggests `bird` for `cat`, Ben suggests a dash in it: the comment says
   `bird → bi–rd`._ Between the struck text and the new text it stays a draft
   instead, which only its author sees, whatever is decided about the other one. The comment has only what
   they wrote there before they went elsewhere, in the order they wrote it. When they also changed
   something else in that paragraph on the way, which the comment could not say, all of it stays a draft.
5. **Accept All and Reject All** decide what was on the screen. The body, headers, footers,
   footnotes and endnotes are reviewed together and one Undo restores them all. Anything newer stays open, also what
   the person's own undo or redo brought back a moment before. If someone else decided or changed one of
   those first, the person is told. What they decided or took back themselves is no news to them.
   When Word tracks the deletion of an inline content control together with its entire text,
   accepting removes the control and rejecting restores its text and tag. Both decisions clear
   the two matching markup deletion ranges and keep surviving reply anchors in place. As with
   ordinary text, a comment can go away when all its text is removed. Undo restores it.
   A deletion or replacement split by the control appears on one review card, including the words
   on both sides that the same decision covers. If the ranges conflict, leave the decision pending.
6. **Review opens by itself for what a file has when it opens, and when there is one more** comment or
   suggestion, whoever made it. Someone who closes it keeps it closed until then. A draft is none of
   those: its card shows without Review.

## A file changed outside Scient

When nothing here is unsaved, that file takes the place of the document. Otherwise it goes in at the
next pause:

| Rule   | What both did                                                           | Result                                                                      |
| ------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| M1     | Changed different words                                                 | Both                                                                        |
| M2     | Made the same change                                                    | Once                                                                        |
| M3, M6 | Changed the same words, or replaced or deleted the same paragraph       | Ours stays, theirs is reported                                              |
| M4     | Changed one value. A number, its sign, exponent, range and unit are one | The same: never `20 g` from `20 mg` and `10 g`                              |
| M5     | Added or moved paragraphs                                               | Both, in their order                                                        |
| M7     | Changed one of several equal paragraphs                                 | The one that its neighbours tell                                            |
| M8     | Changed one table                                                       | Cells go in like words. New, removed or moved rows and columns are reported |
| M9     | Changed what is not text, such as formatting or comments                | Reported when it does not go in                                             |

## Files

1. **What is confirmed is on disk.** Each answer is in the journal before anyone hears it.
2. **An agent hears "saved" only of its own words.** One save can hold several commands. If a
   paragraph was changed again before the save, the agent hears what it says now.
3. **A draft is on disk until it is somewhere else.** What a closed window left goes only when the
   next one could keep it. Without room for that the window says so. An edit that an older Scient
   kept without its paragraph goes in where it was made. If that document is gone, the edit stays in
   storage and the window says so. Nobody guesses what it said.
4. **A file is written only if its bytes, read again, are the document.** Otherwise the last good
   file stays, and the window says so. Nothing is saved over a file that Scient has not taken in, nor
   over another one that a link or folder leads to by now. A file outside the project is not opened.
5. **Opening never writes.** Damage in the journal is noticed and reported, and so are edits that
   Scient's first Word editor kept and never saved. Nothing here can read those.

## How it is built

| Part                             | Does                                                                      |
| -------------------------------- | ------------------------------------------------------------------------- |
| `ordered/room.ts`, `turns.ts`    | The server's order, and who has the turn                                  |
| `ordered/tree.ts`, `check.ts`    | The document, and what no change may break in it                          |
| `ordered/window.ts`, `back.ts`   | One window's document, what it sent and may undo                          |
| `ordered/hands.ts`, `turn.ts`    | Holds keys and commands until the turn is there                           |
| `ordered/drafts.ts`              | What was typed without it                                                 |
| `ordered/waiting.ts`             | Makes a suggestion of that                                                |
| `ordered/suggestions.ts`         | Suggestions as wholes                                                     |
| `ordered/session.ts`, `line.ts`  | Connects the editor, and a line that can break                            |
| `word/client.ts`                 | One open editor: what the page shows, sends and keeps for the next window |
| `officeDocument.ts`              | The server's document, with agents' commands and merges                   |
| `agentDesk.ts`                   | What one agent has read, and what came of what it asked for               |
| `apps/server/…/scient/office`    | Opens, journals and saves files                                           |
| `apps/web/…/scient/officeEditor` | The editor in Scient, with the cards beside the text                      |

**Not there yet:** a draft goes in by hand, as copied text. The journal is replayed whole when a file
opens and is never shortened, and a document stays open on the server until Scient stops.
