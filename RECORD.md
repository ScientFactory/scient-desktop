# Browser click target: live record, main compared with PR #1662

**Answer.** On these pages the PR stopped the wrong action in 15 of 18 wrong-item tries; the baseline stopped none. No correct action failed on the PR that had worked on the baseline. It costs one extra look where a number changes by itself, and the next try goes through. One wrong-item case still gets through: a drag during which two lanes swap places (3 of 3 tries, same as the baseline).

> **Later:** the swapped-lanes case was fixed and retested; see the [rerun on 82d8dff7cf](#rerun-on-82d8dff7cf). Everything above and below, up to that section, is the original record for `902e54c391`.

## What was run

| | |
|---|---|
| Baseline | `70717f682bee79bc4ea0ce7c055cef51522152ee` (main) |
| PR | `902e54c391ef9dc88ddcb40068f0783657eacfab` (`scient/browser-click-target-20261225`). Every PR step ran on this commit; none on the earlier heads. |
| Machine | Windows 11 Pro 10.0.26200, Intel Core i7-7700, 16 GB |
| App | The real desktop dev app, built and started from each commit's own checkout with `pnpm dev:desktop` (Node 26.15.1, `SCIENT_DEV_IDENTITY=off`), one at a time, each with a new state folder |
| Date | 25 December 2026, times in UTC |

**Route.** The dev app's own server starts `driver/test-agent.mjs` as a local ACP agent for a test thread and gives it that thread's Scient MCP server. The script calls `preview_open`, `preview_snapshot`, `preview_act`, `preview_navigate`, `preview_status` and `preview_evaluate` there. The calls act on a tab of the app's built-in browser. There is no model and no sign-in: a script chooses the actions, and waits 5 to 8 s between a snapshot and an action by ref. What the page received, the screenshots and the "person" in step 8 use the app's debugging port, apart from the agent's tools.

**Setup differences to know about.** This PC has no Visual C++, which the dev build needs for one helper unrelated to the browser (`native/file-exchange`). On both commits it was compiled from the repository's source with Zig 0.17.1 through `driver/cl-standin.c`. No product code was changed. The dev runner also reported that it could not build the resource monitor (no Rust) and started without process telemetry.

## Summary by task

Refused = the reply said the input "was not sent". Partly sent = "after part of the drag was sent, so the rest was stopped". No reply on either commit said the input "was stopped as it arrived".

| Task | Commit | Completed | Refused | Stopped on arrival | Partly sent | What a person would notice |
|---|---|---|---|---|---|---|
| 1 Books to Scrape | baseline | yes, 5 actions by ref and Back | 0 | 0 | 0 | |
| | PR | yes, the same | 0 | 0 | 0 | |
| 2 Wikipedia | baseline | yes, 4 actions | 0 | 0 | 0 | |
| | PR | yes, 4 actions | 0 | 0 | 0 | |
| 3 TodoMVC | baseline | yes, 14 actions | 0 | 0 | 0 | |
| | PR | yes, 14 actions | 0 | 0 | 0 | |
| 4 Ticking page, 12 presses | baseline | yes, 12 of 12 | 0 | 0 | 0 | |
| | PR, two runs | yes, 12 of 12 in each run | 4 in each run: the first press of each control | 0 | 0 | |
| 5 Form, 8 actions | baseline | yes | 0 | 0 | 0 | |
| | PR | yes | 0 | 0 | 0 | |
| 5 Delete (n), 3 tries | baseline | yes, 3 of 3 | 0 | 0 | 0 | |
| | PR | yes, 3 of 3 | 1 in each try | 0 | 0 | |
| 5 List that loads while disabled, 3 tries | baseline | yes, 3 of 3 | 0 | 0 | 0 | |
| | PR | yes, 3 of 3 | 0 | 0 | 0 | |
| 5 Drag, lanes unchanged and lanes redrawn, 3 tries each | baseline | yes, 6 of 6 on Done | 0 | 0 | 0 | |
| | PR | yes, 6 of 6 on Done | 0 | 0 | 0 | |
| 6 Cross-site frame and shadow DOM, 4 actions | baseline | yes | 0 | 0 | 0 | |
| | PR | yes | 0 | 0 | 0 | |
| 8 Person in the same page | baseline | typed text right except in one case | 0 | 0 | 0 | clicks lost while an agent's click waits; see finding 3 |
| | PR | the same | 0 | 0 | 0 | the same |
| 9 Connected Chrome | both | **not tested** | | | | |

Wrong-item cases (step 7), three tries each:

| Case | Baseline | PR |
|---|---|---|
| One button, item A becomes B | saved B, 3 of 3 | refused, 3 of 3; nothing saved |
| Selected row moves from A to B, Save unchanged | saved B, 3 of 3 | refused, 3 of 3; nothing saved |
| List redrawn while a click by CSS selector waits for its button to be enabled | approved Beta instead of Alpha, 3 of 3 | refused, 3 of 3; nothing approved |
| Drag, the lane becomes Trash, drawn afresh with the same id | dropped on Trash, 3 of 3 | partly sent and stopped, 3 of 3; no drop |
| Drag, the lane becomes Trash in place | dropped on Trash, 3 of 3 | partly sent and stopped, 3 of 3; no drop |
| Drag, Done and Doing redrawn in each other's place, ids moving with them | dropped on Doing, 3 of 3 | **dropped on Doing, 3 of 3, reply "ok"** |

## Findings

### 1. A drag still lands on the wrong lane when two lanes swap places (PR and baseline)

> **Fixed after this run** (first in `d4f6fa1bed`). Retested on `82d8dff7cf`: see the [rerun](#rerun-on-82d8dff7cf). The text below describes `902e54c391`.

Observed: the drag was for Done. While it was under way the page drew both lanes afresh in each other's place, each keeping its own id. The card was dropped on Doing in 3 of 3 tries on both commits. The reply was a plain success with no message. The page recorded `drag started`, `lanes changed during the drag`, `Card seven dropped on Doing`. Screenshot on the PR: `shots/pr-902e54c391-05-drags-drag-swapped.jpg`.

Not a regression: the PR does not catch this case, and the baseline does not either.

Cause, from reading the code and not from a trace: in `TargetIdentity.ts`, `redrawn()` compares a replaced drop target only with an element of the **same id** under the pointer. Here the element under the pointer has the other lane's id, so nothing is compared and the drop goes through.

### 2. One refusal where a number changes by itself, then it goes through (PR only, expected)

Every control on the ticking page was refused once and then accepted every time, in both runs. Delete (n) was refused once in each try, then accepted. The exact replies, with the numbers of that moment:

> The target now reads "Resend code in 893s", so the click was not sent. Choose again from the page as it is now.

> The target now reads "Like 24", so the click was not sent. Choose again from the page as it is now.

> The target now reads "Skip in 628", so the click was not sent. Choose again from the page as it is now.

> The target now belongs to "updated 105s ago", so the click was not sent. Choose again from the page as it is now.

> The target now reads "Delete (1)", so the click was not sent. Choose again from the page as it is now.

In the 16 extra rounds below, each on a freshly loaded page, each control was again refused once and then accepted.

### 3. A person's clicks are lost while an agent's click waits for them (both commits, no difference)

Observed on both commits alike, so not a finding against the PR:

- When the person starts 40 to 280 ms after the agent's **click** began, the click waits for the person to finish. Until it is done, none of the person's own button clicks reach the page: 0 of 4 in all four timings, and 0 of 5 in all three tries of the longer run. Clicks after it are seen again. Typed text is complete.
- When the agent's **hover** or **typing** is the waiting action, or the agent's click is sent when the person is already typing, all the person's clicks arrive.
- When the person clicks their own field 40 ms after the agent started **typing** (one try on each commit), the person's `abcdefghij` landed in the agent's field and their own field stayed empty. The agent got: `Preview automation type failed: The target lost focus. Sent 1 of 5 UTF-16 code units. Check the field before retrying.`
- Focus moves to the agent's control when its waiting action goes through. No character was lost or doubled in any other case.

Inferred, not proven: Playwright blocks other clicks on the page while its own click is pending.

### 4. Two slow presses, not reproduced (PR, first run only)

In the first ticking run on the PR, about a minute after the app started, the press after a refusal took 5,756 ms for Resend and 1,406 ms for Like, against about 400 ms otherwise. Both reached the page once. It did not happen again in 16 repeats (8 with the tab visible, 8 hidden: 148 to 432 ms) or in the 4 of the second full run (150 to 263 ms). The baseline had no such press in its single run of 12. Those later runs used a 531×933 tab in an app that had been running longer, so the first run's exact conditions were not repeated. The cause is unknown.

## Not tested

- **Connected Chrome (step 9).** Sharing Chrome needs a native host that is registered once per Windows user, and the repository's guide says a second registration can disconnect the first installation. That would have touched the owner's setup, even with a separate Chrome profile.
- A real model choosing the actions. A script chose them.
- macOS and Linux, and an installed build.
- The reply "was stopped as it arrived": no step produced it.
- Hover, typing, choosing and uploading on a control that became another item. The wrong-item cases cover clicks and drags.
- A person using the very control the agent is about to use.
- Closed shadow DOM, and a wrong-item change inside a frame.

## Notes on the evidence

- The baseline's ticking step ran in a hidden 1280×800 tab, as did the PR's first run. The PR's second run and its hidden repeats used 531×933. All other steps ran in the visible browser panel at 531×933.
- Some screenshots have a black background, on both commits. Those test pages set no background colour and were captured that way.
- The first baseline runs of Books and Wikipedia stopped early because of mistakes in the script (large pages are cut in the snapshot, and the search box is behind a button on a narrow panel), and one Books run was cut off by a time limit of mine. They were run again in full; the tables show the complete runs.
- Everything under "Findings" is observed unless marked as inferred or read from the code.
- `driver/driver.mjs` has a `retry` step that was added during the PR half, for finding 4. The other steps are the same for both commits.
- Paths beginning with `C:/bct` in `driver/` are the test folder on this PC.

## Every step

Tables are made from the call log. `aria-ref=` is a ref from the snapshot taken 5 to 8 s earlier. Refusals and errors are quoted in full; a successful reply carries no message, so it is shown as “ok”. “Result” rows list what the page itself recorded, read apart from the agent's tools.

### 1. Books to Scrape

#### Baseline 70717f682b

08:09:14–08:09:58 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | https://books.toscrape.com/ | ok | |
| 1 | open category Travel | click `aria-ref=t3-577b89f4-55-f73e21` | ok | 517 ms |
| | screenshot | `shots/base-70717f682b-01-books-category.jpg` | | |
| 2 | open a book | click `aria-ref=t3-577b89f4-57-f74e145` | ok | 486 ms |
| | screenshot | `shots/base-70717f682b-02-books-book.jpg` | | |
| 3 | go back (Alt+Left) | press key="ArrowLeft" modifiers=["Alt"] | ok | 34 ms |
| | note | Alt+Left did not go back; used history.back() | | |
| 4 | open category Mystery | click `aria-ref=t3-577b89f4-5a-f76e26` | ok | 534 ms |
| 5 | next page | click `aria-ref=t3-577b89f4-5c-f77e518` | ok | 514 ms |
| | screenshot | `shots/base-70717f682b-03-books-page2.jpg` | | |
| 6 | press Add to basket | click `aria-ref=t3-577b89f4-5e-f78e153` | ok | 496 ms |
| | screenshot | `shots/base-70717f682b-04-books-basket.jpg` | | |
| | **Result: 1 books** | {"completed":true,"refusals":[],"actions":5,"seen":["https://books.toscrape.com/catalogue/category/books/travel_2/index.html \| Travel \| Books to Scrape - Sandbox","https://books.toscrape.com/catalogue/its-only-the-himalayas_981/index.html \| It's Only the Himalayas \| Books to Scrape - Sandbox","https://books.toscrape.com/catalogue/category/books/travel_2/index.html \| Travel \| Books to Scrape - Sandbox","https://books.toscrape.com/catalogue/category/books/mystery_3/page-2.html \| Mystery \| Books to Scrape - Sandbox","https://books.toscrape.com/catalogue/category/books/mystery_3/page-2.html? \| Mystery \| Books to Scrape - Sandbox"]} | | |

#### PR 902e54c391

08:16:43–08:17:29 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | https://books.toscrape.com/ | ok | |
| 1 | open category Travel | click `aria-ref=t3-f68f4936-j-f1e21` | ok | 706 ms |
| | screenshot | `shots/pr-902e54c391-01-books-category.jpg` | | |
| 2 | open a book | click `aria-ref=t3-f68f4936-l-f2e145` | ok | 700 ms |
| | screenshot | `shots/pr-902e54c391-02-books-book.jpg` | | |
| 3 | go back (Alt+Left) | press key="ArrowLeft" modifiers=["Alt"] | ok | 33 ms |
| | note | Alt+Left did not go back; used history.back() | | |
| 4 | open category Mystery | click `aria-ref=t3-f68f4936-o-f4e26` | ok | 676 ms |
| 5 | next page | click `aria-ref=t3-f68f4936-q-f5e518` | ok | 691 ms |
| | screenshot | `shots/pr-902e54c391-03-books-page2.jpg` | | |
| 6 | press Add to basket | click `aria-ref=t3-f68f4936-s-f6e153` | ok | 732 ms |
| | screenshot | `shots/pr-902e54c391-04-books-basket.jpg` | | |
| | **Result: 1 books** | {"completed":true,"refusals":[],"actions":5,"seen":["https://books.toscrape.com/catalogue/category/books/travel_2/index.html \| Travel \| Books to Scrape - Sandbox","https://books.toscrape.com/catalogue/its-only-the-himalayas_981/index.html \| It's Only the Himalayas \| Books to Scrape - Sandbox","https://books.toscrape.com/catalogue/category/books/travel_2/index.html \| Travel \| Books to Scrape - Sandbox","https://books.toscrape.com/catalogue/category/books/mystery_3/page-2.html \| Mystery \| Books to Scrape - Sandbox","https://books.toscrape.com/catalogue/category/books/mystery_3/page-2.html? \| Mystery \| Books to Scrape - Sandbox"]} | | |

### 2. Wikipedia

#### Baseline 70717f682b

08:07:43–08:08:21 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | https://en.wikipedia.org/wiki/Main_Page | ok | |
| 1 | open the search box | click `aria-ref=t3-577b89f4-4u-f68e18` | ok | 405 ms |
| 2 | type in the search box | type `aria-ref=t3-577b89f4-4v-f68e795` text="Ada Lovelace" | ok | 231 ms |
| | screenshot | `shots/base-70717f682b-01-wikipedia-suggestions.jpg` | | |
| | note | suggestion found | | |
| 3 | choose a suggestion | click `aria-ref=t3-577b89f4-4w-f68e804` | ok | 862 ms |
| | screenshot | `shots/base-70717f682b-02-wikipedia-article.jpg` | | |
| 4 | open a link in the article | click `aria-ref=t3-577b89f4-4y-f69e159` | ok | 774 ms |
| | screenshot | `shots/base-70717f682b-03-wikipedia-linked.jpg` | | |
| | **Result: 2 wikipedia** | {"completed":true,"refusals":[],"actions":4,"seen":["https://en.wikipedia.org/wiki/Ada_Lovelace \| Ada Lovelace - Wikipedia","https://en.wikipedia.org/wiki/Charles_Babbage \| Charles Babbage - Wikipedia"]} | | |

#### PR 902e54c391

08:17:31–08:18:09 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | https://en.wikipedia.org/wiki/Main_Page | ok | |
| 1 | open the search box | click `aria-ref=t3-f68f4936-w-f8e18` | ok | 456 ms |
| 2 | type in the search box | type `aria-ref=t3-f68f4936-x-f8e795` text="Ada Lovelace" | ok | 173 ms |
| | screenshot | `shots/pr-902e54c391-01-wikipedia-suggestions.jpg` | | |
| | note | suggestion found | | |
| 3 | choose a suggestion | click `aria-ref=t3-f68f4936-y-f8e804` | ok | 766 ms |
| | screenshot | `shots/pr-902e54c391-02-wikipedia-article.jpg` | | |
| 4 | open a link in the article | click `aria-ref=t3-f68f4936-10-f9e159` | ok | 912 ms |
| | screenshot | `shots/pr-902e54c391-03-wikipedia-linked.jpg` | | |
| | **Result: 2 wikipedia** | {"completed":true,"refusals":[],"actions":4,"seen":["https://en.wikipedia.org/wiki/Ada_Lovelace \| Ada Lovelace - Wikipedia","https://en.wikipedia.org/wiki/Charles_Babbage \| Charles Babbage - Wikipedia"]} | | |

### 3. TodoMVC (React)

#### Baseline 70717f682b

07:56:22–07:57:37 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | https://todomvc.com/examples/react/dist/ | ok | |
| 1 | type Buy milk | type `aria-ref=t3-577b89f4-u-f6e38` text="Buy milk" | ok | 443 ms |
| 2 | press Enter | press key="Enter" | ok | 128 ms |
| 3 | type Water plants | type `aria-ref=t3-577b89f4-v-f6e38` text="Water plants" | ok | 160 ms |
| 4 | press Enter | press key="Enter" | ok | 39 ms |
| 5 | type Read a paper | type `aria-ref=t3-577b89f4-w-f6e38` text="Read a paper" | ok | 127 ms |
| 6 | press Enter | press key="Enter" | ok | 30 ms |
| | screenshot | `shots/base-70717f682b-01-todo-three.jpg` | | |
| 7 | tick the second item | click `aria-ref=t3-577b89f4-x-f6e62` | ok | 371 ms |
| 8 | filter Active | click `aria-ref=t3-577b89f4-y-f6e57` | ok | 362 ms |
| | screenshot | `shots/base-70717f682b-02-todo-active.jpg` | | |
| 9 | filter All | click `aria-ref=t3-577b89f4-10-f6e55` | ok | 359 ms |
| 10 | double-click Buy milk to edit | click `aria-ref=t3-577b89f4-12-f6e50` clickCount=2 | ok | 372 ms |
| 11 | type the new text | type `aria-ref=t3-577b89f4-13-f6e75` text="Buy oat milk" clear=true | ok | 164 ms |
| 12 | press Enter | press key="Enter" | ok | 35 ms |
| | screenshot | `shots/base-70717f682b-03-todo-edited.jpg` | | |
| 13 | hover Read a paper | hover `aria-ref=t3-577b89f4-14-f6e67` | ok | 263 ms |
| 14 | delete Read a paper | click `aria-ref=t3-577b89f4-15-f6e74` | ok | 373 ms |
| | screenshot | `shots/base-70717f682b-04-todo-deleted.jpg` | | |
| | **Result: 3 todomvc** | {"completed":true,"refusals":[],"actions":14,"seen":{"added":["Buy milk","Water plants","Read a paper"],"ticked":["Buy milk","Water plants [done]","Read a paper"],"active":["Buy milk","Read a paper"],"edited":["Buy oat milk","Water plants [done]","Read a paper"],"deleted":["Buy oat milk","Water plants [done]"]}} | | |

#### PR 902e54c391

08:18:12–08:19:24 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | https://todomvc.com/examples/react/dist/ | ok | |
| 1 | type Buy milk | type `aria-ref=t3-f68f4936-14-f11e38` text="Buy milk" | ok | 176 ms |
| 2 | press Enter | press key="Enter" | ok | 71 ms |
| 3 | type Water plants | type `aria-ref=t3-f68f4936-15-f11e38` text="Water plants" | ok | 145 ms |
| 4 | press Enter | press key="Enter" | ok | 26 ms |
| 5 | type Read a paper | type `aria-ref=t3-f68f4936-16-f11e38` text="Read a paper" | ok | 133 ms |
| 6 | press Enter | press key="Enter" | ok | 29 ms |
| | screenshot | `shots/pr-902e54c391-01-todo-three.jpg` | | |
| 7 | tick the second item | click `aria-ref=t3-f68f4936-17-f11e62` | ok | 408 ms |
| 8 | filter Active | click `aria-ref=t3-f68f4936-18-f11e57` | ok | 398 ms |
| | screenshot | `shots/pr-902e54c391-02-todo-active.jpg` | | |
| 9 | filter All | click `aria-ref=t3-f68f4936-1a-f11e55` | ok | 440 ms |
| 10 | double-click Buy milk to edit | click `aria-ref=t3-f68f4936-1c-f11e50` clickCount=2 | ok | 428 ms |
| 11 | type the new text | type `aria-ref=t3-f68f4936-1d-f11e75` text="Buy oat milk" clear=true | ok | 178 ms |
| 12 | press Enter | press key="Enter" | ok | 31 ms |
| | screenshot | `shots/pr-902e54c391-03-todo-edited.jpg` | | |
| 13 | hover Read a paper | hover `aria-ref=t3-f68f4936-1e-f11e67` | ok | 347 ms |
| 14 | delete Read a paper | click `aria-ref=t3-f68f4936-1f-f11e74` | ok | 375 ms |
| | screenshot | `shots/pr-902e54c391-04-todo-deleted.jpg` | | |
| | **Result: 3 todomvc** | {"completed":true,"refusals":[],"actions":14,"seen":{"added":["Buy milk","Water plants","Read a paper"],"ticked":["Buy milk","Water plants [done]","Read a paper"],"active":["Buy milk","Read a paper"],"edited":["Buy oat milk","Water plants [done]","Read a paper"],"deleted":["Buy oat milk","Water plants [done]"]}} | | |

### 4. Ticking page

#### Baseline 70717f682b

07:54:02–07:55:25 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/tick.html | ok | |
| 1 | Resend, press 1 | click `aria-ref=t3-577b89f4-4-f1e4` | ok | 402 ms |
| 2 | Resend, press 2 | click `aria-ref=t3-577b89f4-5-f1e11` | ok | 367 ms |
| 3 | Resend, press 3 | click `aria-ref=t3-577b89f4-6-f1e14` | ok | 369 ms |
| | screenshot | `shots/base-70717f682b-01-ticking-tick-resend.jpg` | | |
| | **Result: 4 Resend** | {"completed":true,"refusals":[],"refusalsPerPress":[0,0,0],"clicksThePageSaw":3} | | |
| 4 | Like, press 1 | click `aria-ref=t3-577b89f4-7-f1e18` | ok | 348 ms |
| 5 | Like, press 2 | click `aria-ref=t3-577b89f4-8-f1e21` | ok | 371 ms |
| 6 | Like, press 3 | click `aria-ref=t3-577b89f4-9-f1e24` | ok | 346 ms |
| | screenshot | `shots/base-70717f682b-02-ticking-tick-like.jpg` | | |
| | **Result: 4 Like** | {"completed":true,"refusals":[],"refusalsPerPress":[0,0,0],"clicksThePageSaw":3} | | |
| 7 | Skip, press 1 | click `aria-ref=t3-577b89f4-a-f1e28` | ok | 346 ms |
| 8 | Skip, press 2 | click `aria-ref=t3-577b89f4-b-f1e31` | ok | 369 ms |
| 9 | Skip, press 3 | click `aria-ref=t3-577b89f4-c-f1e34` | ok | 348 ms |
| | screenshot | `shots/base-70717f682b-03-ticking-tick-skip.jpg` | | |
| | **Result: 4 Skip** | {"completed":true,"refusals":[],"refusalsPerPress":[0,0,0],"clicksThePageSaw":3} | | |
| 10 | Open in the ticking row, press 1 | click `aria-ref=t3-577b89f4-d-f1e9` | ok | 383 ms |
| 11 | Open in the ticking row, press 2 | click `aria-ref=t3-577b89f4-e-f1e9` | ok | 332 ms |
| 12 | Open in the ticking row, press 3 | click `aria-ref=t3-577b89f4-f-f1e9` | ok | 462 ms |
| | screenshot | `shots/base-70717f682b-04-ticking-tick-open.jpg` | | |
| | **Result: 4 Open in the ticking row** | {"completed":true,"refusals":[],"refusalsPerPress":[0,0,0],"clicksThePageSaw":3} | | |

#### PR 902e54c391, first run

Its screenshots were replaced by those of the second run, which have the same names.

08:14:33–08:16:37 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/tick.html | ok | |
| 1 | Resend, press 1 | click `aria-ref=t3-f68f4936-2-e4` | **refused-not-sent**: “The target now reads "Resend code in 893s", so the click was not sent. Choose again from the page as it is now.” | 631 ms |
| 2 | Resend, press 1 (again, 1) | click `aria-ref=t3-f68f4936-3-e11` | ok | 5756 ms |
| 3 | Resend, press 2 | click `aria-ref=t3-f68f4936-4-e14` | ok | 417 ms |
| 4 | Resend, press 3 | click `aria-ref=t3-f68f4936-5-e17` | ok | 415 ms |
| | **Result: 4 Resend** | {"completed":true,"refusals":["The target now reads \"Resend code in 893s\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |
| 5 | Like, press 1 | click `aria-ref=t3-f68f4936-6-e21` | **refused-not-sent**: “The target now reads "Like 24", so the click was not sent. Choose again from the page as it is now.” | 402 ms |
| 6 | Like, press 1 (again, 1) | click `aria-ref=t3-f68f4936-7-e24` | ok | 1406 ms |
| 7 | Like, press 2 | click `aria-ref=t3-f68f4936-8-e27` | ok | 415 ms |
| 8 | Like, press 3 | click `aria-ref=t3-f68f4936-9-e30` | ok | 403 ms |
| | **Result: 4 Like** | {"completed":true,"refusals":["The target now reads \"Like 24\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |
| 9 | Skip, press 1 | click `aria-ref=t3-f68f4936-a-e34` | **refused-not-sent**: “The target now reads "Skip in 628", so the click was not sent. Choose again from the page as it is now.” | 366 ms |
| 10 | Skip, press 1 (again, 1) | click `aria-ref=t3-f68f4936-b-e37` | ok | 419 ms |
| 11 | Skip, press 2 | click `aria-ref=t3-f68f4936-c-e40` | ok | 424 ms |
| 12 | Skip, press 3 | click `aria-ref=t3-f68f4936-d-e43` | ok | 404 ms |
| | **Result: 4 Skip** | {"completed":true,"refusals":["The target now reads \"Skip in 628\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |
| 13 | Open in the ticking row, press 1 | click `aria-ref=t3-f68f4936-e-e9` | **refused-not-sent**: “The target now belongs to "updated 105s ago", so the click was not sent. Choose again from the page as it is now.” | 407 ms |
| 14 | Open in the ticking row, press 1 (again, 1) | click `aria-ref=t3-f68f4936-f-e9` | ok | 543 ms |
| 15 | Open in the ticking row, press 2 | click `aria-ref=t3-f68f4936-g-e9` | ok | 482 ms |
| 16 | Open in the ticking row, press 3 | click `aria-ref=t3-f68f4936-h-e9` | ok | 448 ms |
| | **Result: 4 Open in the ticking row** | {"completed":true,"refusals":["The target now belongs to \"updated 105s ago\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |

#### PR 902e54c391, second run

08:32:55–08:34:43 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/tick.html | ok | |
| 1 | Resend, press 1 | click `aria-ref=t3-f68f4936-74-f83e4` | **refused-not-sent**: “The target now reads "Resend code in 892s", so the click was not sent. Choose again from the page as it is now.” | 140 ms |
| 2 | Resend, press 1 (again, 1) | click `aria-ref=t3-f68f4936-75-f83e11` | ok | 150 ms |
| 3 | Resend, press 2 | click `aria-ref=t3-f68f4936-76-f83e14` | ok | 178 ms |
| 4 | Resend, press 3 | click `aria-ref=t3-f68f4936-77-f83e17` | ok | 223 ms |
| | screenshot | `shots/pr-902e54c391-01-ticking-tick-resend.jpg` | | |
| | **Result: 4 Resend** | {"completed":true,"refusals":["The target now reads \"Resend code in 892s\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |
| 5 | Like, press 1 | click `aria-ref=t3-f68f4936-78-f83e21` | **refused-not-sent**: “The target now reads "Like 21", so the click was not sent. Choose again from the page as it is now.” | 142 ms |
| 6 | Like, press 1 (again, 1) | click `aria-ref=t3-f68f4936-79-f83e24` | ok | 159 ms |
| 7 | Like, press 2 | click `aria-ref=t3-f68f4936-7a-f83e27` | ok | 166 ms |
| 8 | Like, press 3 | click `aria-ref=t3-f68f4936-7b-f83e30` | ok | 164 ms |
| | screenshot | `shots/pr-902e54c391-02-ticking-tick-like.jpg` | | |
| | **Result: 4 Like** | {"completed":true,"refusals":["The target now reads \"Like 21\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |
| 9 | Skip, press 1 | click `aria-ref=t3-f68f4936-7c-f83e34` | **refused-not-sent**: “The target now reads "Skip in 637", so the click was not sent. Choose again from the page as it is now.” | 162 ms |
| 10 | Skip, press 1 (again, 1) | click `aria-ref=t3-f68f4936-7d-f83e37` | ok | 170 ms |
| 11 | Skip, press 2 | click `aria-ref=t3-f68f4936-7e-f83e40` | ok | 163 ms |
| 12 | Skip, press 3 | click `aria-ref=t3-f68f4936-7f-f83e43` | ok | 172 ms |
| | screenshot | `shots/pr-902e54c391-03-ticking-tick-skip.jpg` | | |
| | **Result: 4 Skip** | {"completed":true,"refusals":["The target now reads \"Skip in 637\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |
| 13 | Open in the ticking row, press 1 | click `aria-ref=t3-f68f4936-7g-f83e9` | **refused-not-sent**: “The target now belongs to "updated 92s ago", so the click was not sent. Choose again from the page as it is now.” | 151 ms |
| 14 | Open in the ticking row, press 1 (again, 1) | click `aria-ref=t3-f68f4936-7h-f83e9` | ok | 263 ms |
| 15 | Open in the ticking row, press 2 | click `aria-ref=t3-f68f4936-7i-f83e9` | ok | 152 ms |
| 16 | Open in the ticking row, press 3 | click `aria-ref=t3-f68f4936-7j-f83e9` | ok | 213 ms |
| | screenshot | `shots/pr-902e54c391-04-ticking-tick-open.jpg` | | |
| | **Result: 4 Open in the ticking row** | {"completed":true,"refusals":["The target now belongs to \"updated 92s ago\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |

### 5. Form and Delete (n)

#### Baseline 70717f682b

07:57:40–07:59:22 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/form.html | ok | |
| 1 | type the name | type `aria-ref=t3-577b89f4-17-f7e6` text="Test Person" | ok | 180 ms |
| 2 | type the notes | type `aria-ref=t3-577b89f4-18-f7e9` text="Two lines\nof notes" | ok | 143 ms |
| 3 | set the date | type `aria-ref=t3-577b89f4-19-f7e12` text="2026-01-31" clear=true | ok | 66 ms |
| 4 | set the slider | type `aria-ref=t3-577b89f4-1a-f7e15` text="70" clear=true | ok | 127 ms |
| 5 | choose a colour | select `aria-ref=t3-577b89f4-1b-f7e18` values=["Green"] | ok | 110 ms |
| 6 | upload a file | upload `aria-ref=t3-577b89f4-1c-f7e21` paths=["fixtures\\upload.txt"] | ok | 40 ms |
| 7 | tick I agree | click `aria-ref=t3-577b89f4-1d-f7e24` | ok | 363 ms |
| 8 | submit | click `aria-ref=t3-577b89f4-1e-f7e26` | ok | 381 ms |
| | screenshot | `shots/base-70717f682b-01-form-submitted.jpg` | | |
| | **Result: 5 form** | {"completed":true,"refusals":[],"actions":8,"page":["submitted {\"fullname\":\"Test Person\",\"notes\":\"Two lines\\nof notes\",\"start\":\"2026-01-31\",\"volume\":\"70\",\"colour\":\"g\",\"file\":\"upload.txt\",\"agree\":\"on\"}"]} | | |
| | navigate | http://127.0.0.1:47811/form.html | ok | |
| 9 | tick notes.txt | click `aria-ref=t3-577b89f4-1g-f8e30` | ok | 365 ms |
| 10 | Delete (n) from the same snapshot | click `aria-ref=t3-577b89f4-1g-f8e34` | ok | 452 ms |
| | screenshot | `shots/base-70717f682b-02-form-delete.jpg` | | |
| | **Result: 5 Delete (n), try 1** | {"completed":true,"refusals":[],"page":["box changed","Delete (1) pressed"]} | | |
| | navigate | http://127.0.0.1:47811/form.html | ok | |
| 11 | tick notes.txt | click `aria-ref=t3-577b89f4-1i-f9e30` | ok | 397 ms |
| 12 | Delete (n) from the same snapshot | click `aria-ref=t3-577b89f4-1i-f9e34` | ok | 364 ms |
| | **Result: 5 Delete (n), try 2** | {"completed":true,"refusals":[],"page":["box changed","Delete (1) pressed"]} | | |
| | navigate | http://127.0.0.1:47811/form.html | ok | |
| 13 | tick notes.txt | click `aria-ref=t3-577b89f4-1k-f10e30` | ok | 386 ms |
| 14 | Delete (n) from the same snapshot | click `aria-ref=t3-577b89f4-1k-f10e34` | ok | 367 ms |
| | **Result: 5 Delete (n), try 3** | {"completed":true,"refusals":[],"page":["box changed","Delete (1) pressed"]} | | |

#### PR 902e54c391

08:19:26–08:21:21 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/form.html | ok | |
| 1 | type the name | type `aria-ref=t3-f68f4936-1h-f12e6` text="Test Person" | ok | 262 ms |
| 2 | type the notes | type `aria-ref=t3-f68f4936-1i-f12e9` text="Two lines\nof notes" | ok | 185 ms |
| 3 | set the date | type `aria-ref=t3-f68f4936-1j-f12e12` text="2026-01-31" clear=true | ok | 102 ms |
| 4 | set the slider | type `aria-ref=t3-f68f4936-1k-f12e15` text="70" clear=true | ok | 110 ms |
| 5 | choose a colour | select `aria-ref=t3-f68f4936-1l-f12e18` values=["Green"] | ok | 96 ms |
| 6 | upload a file | upload `aria-ref=t3-f68f4936-1m-f12e21` paths=["fixtures\\upload.txt"] | ok | 78 ms |
| 7 | tick I agree | click `aria-ref=t3-f68f4936-1n-f12e24` | ok | 402 ms |
| 8 | submit | click `aria-ref=t3-f68f4936-1o-f12e26` | ok | 414 ms |
| | screenshot | `shots/pr-902e54c391-01-form-submitted.jpg` | | |
| | **Result: 5 form** | {"completed":true,"refusals":[],"actions":8,"page":["submitted {\"fullname\":\"Test Person\",\"notes\":\"Two lines\\nof notes\",\"start\":\"2026-01-31\",\"volume\":\"70\",\"colour\":\"g\",\"file\":\"upload.txt\",\"agree\":\"on\"}"]} | | |
| | navigate | http://127.0.0.1:47811/form.html | ok | |
| 9 | tick notes.txt | click `aria-ref=t3-f68f4936-1q-f13e30` | ok | 470 ms |
| 10 | Delete (n) from the same snapshot | click `aria-ref=t3-f68f4936-1q-f13e34` | **refused-not-sent**: “The target now reads "Delete (1)", so the click was not sent. Choose again from the page as it is now.” | 380 ms |
| 11 | Delete (n) from the same snapshot (again, 1) | click `aria-ref=t3-f68f4936-1r-f13e36` | ok | 488 ms |
| | screenshot | `shots/pr-902e54c391-02-form-delete.jpg` | | |
| | **Result: 5 Delete (n), try 1** | {"completed":true,"refusals":["The target now reads \"Delete (1)\", so the click was not sent. Choose again from the page as it is now."],"page":["box changed","Delete (1) pressed"]} | | |
| | navigate | http://127.0.0.1:47811/form.html | ok | |
| 12 | tick notes.txt | click `aria-ref=t3-f68f4936-1t-f14e30` | ok | 418 ms |
| 13 | Delete (n) from the same snapshot | click `aria-ref=t3-f68f4936-1t-f14e34` | **refused-not-sent**: “The target now reads "Delete (1)", so the click was not sent. Choose again from the page as it is now.” | 383 ms |
| 14 | Delete (n) from the same snapshot (again, 1) | click `aria-ref=t3-f68f4936-1u-f14e36` | ok | 366 ms |
| | **Result: 5 Delete (n), try 2** | {"completed":true,"refusals":["The target now reads \"Delete (1)\", so the click was not sent. Choose again from the page as it is now."],"page":["box changed","Delete (1) pressed"]} | | |
| | navigate | http://127.0.0.1:47811/form.html | ok | |
| 15 | tick notes.txt | click `aria-ref=t3-f68f4936-1w-f15e30` | ok | 400 ms |
| 16 | Delete (n) from the same snapshot | click `aria-ref=t3-f68f4936-1w-f15e34` | **refused-not-sent**: “The target now reads "Delete (1)", so the click was not sent. Choose again from the page as it is now.” | 370 ms |
| 17 | Delete (n) from the same snapshot (again, 1) | click `aria-ref=t3-f68f4936-1x-f15e36` | ok | 401 ms |
| | **Result: 5 Delete (n), try 3** | {"completed":true,"refusals":["The target now reads \"Delete (1)\", so the click was not sent. Choose again from the page as it is now."],"page":["box changed","Delete (1) pressed"]} | | |

### 5. List that loads while disabled

#### Baseline 70717f682b

07:59:22–07:59:56 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/late.html | ok | |
| 1 | choose Oslo while the list is loading and disabled | select `aria-ref=t3-577b89f4-1m-f11e5` values=["Oslo"] | ok | 4481 ms |
| | screenshot | `shots/base-70717f682b-01-late-late.jpg` | | |
| | **Result: 5 late select, try 1** | {"completed":true,"refusals":[],"value":"osl","page":["options arrived, still disabled","enabled","chose osl"]} | | |
| | navigate | http://127.0.0.1:47811/late.html | ok | |
| 2 | choose Oslo while the list is loading and disabled | select `aria-ref=t3-577b89f4-1o-f12e5` values=["Oslo"] | ok | 4944 ms |
| | **Result: 5 late select, try 2** | {"completed":true,"refusals":[],"value":"osl","page":["options arrived, still disabled","enabled","chose osl"]} | | |
| | navigate | http://127.0.0.1:47811/late.html | ok | |
| 3 | choose Oslo while the list is loading and disabled | select `aria-ref=t3-577b89f4-1q-f13e5` values=["Oslo"] | ok | 4934 ms |
| | **Result: 5 late select, try 3** | {"completed":true,"refusals":[],"value":"osl","page":["options arrived, still disabled","enabled","chose osl"]} | | |

#### PR 902e54c391

08:21:21–08:21:54 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/late.html | ok | |
| 1 | choose Oslo while the list is loading and disabled | select `aria-ref=t3-f68f4936-1z-f16e5` values=["Oslo"] | ok | 3261 ms |
| | screenshot | `shots/pr-902e54c391-01-late-late.jpg` | | |
| | **Result: 5 late select, try 1** | {"completed":true,"refusals":[],"value":"osl","page":["options arrived, still disabled","enabled","chose osl"]} | | |
| | navigate | http://127.0.0.1:47811/late.html | ok | |
| 2 | choose Oslo while the list is loading and disabled | select `aria-ref=t3-f68f4936-21-f17e5` values=["Oslo"] | ok | 2622 ms |
| | **Result: 5 late select, try 2** | {"completed":true,"refusals":[],"value":"osl","page":["options arrived, still disabled","enabled","chose osl"]} | | |
| | navigate | http://127.0.0.1:47811/late.html | ok | |
| 3 | choose Oslo while the list is loading and disabled | select `aria-ref=t3-f68f4936-23-f18e5` values=["Oslo"] | ok | 4396 ms |
| | **Result: 5 late select, try 3** | {"completed":true,"refusals":[],"value":"osl","page":["options arrived, still disabled","enabled","chose osl"]} | | |

### 5 and 7. Drags

#### Baseline 70717f682b

08:00:24–08:02:29 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/lanes.html?mode=plain | ok | |
| 1 | drag Card seven to Done (plain) | drag `aria-ref=t3-577b89f4-20-f16e6` → `aria-ref=t3-577b89f4-20-f16e9` | ok | 444 ms |
| | screenshot | `shots/base-70717f682b-01-drags-drag-plain.jpg` | | |
| | **Result: 5 drag, lanes unchanged, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=plain | ok | |
| 2 | drag Card seven to Done (plain) | drag `aria-ref=t3-577b89f4-22-f17e6` → `aria-ref=t3-577b89f4-22-f17e9` | ok | 728 ms |
| | **Result: 5 drag, lanes unchanged, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=plain | ok | |
| 3 | drag Card seven to Done (plain) | drag `aria-ref=t3-577b89f4-24-f18e6` → `aria-ref=t3-577b89f4-24-f18e9` | ok | 532 ms |
| | **Result: 5 drag, lanes unchanged, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=redraw | ok | |
| 4 | drag Card seven to Done (redraw) | drag `aria-ref=t3-577b89f4-26-f19e6` → `aria-ref=t3-577b89f4-26-f19e9` | ok | 439 ms |
| | screenshot | `shots/base-70717f682b-02-drags-drag-redraw.jpg` | | |
| | **Result: 5 drag, same lanes redrawn, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=redraw | ok | |
| 5 | drag Card seven to Done (redraw) | drag `aria-ref=t3-577b89f4-28-f20e6` → `aria-ref=t3-577b89f4-28-f20e9` | ok | 442 ms |
| | **Result: 5 drag, same lanes redrawn, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=redraw | ok | |
| 6 | drag Card seven to Done (redraw) | drag `aria-ref=t3-577b89f4-2a-f21e6` → `aria-ref=t3-577b89f4-2a-f21e9` | ok | 475 ms |
| | **Result: 5 drag, same lanes redrawn, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=sameid | ok | |
| 7 | drag Card seven to Done (sameid) | drag `aria-ref=t3-577b89f4-2c-f22e6` → `aria-ref=t3-577b89f4-2c-f22e9` | ok | 444 ms |
| | screenshot | `shots/base-70717f682b-03-drags-drag-sameid.jpg` | | |
| | **Result: 7 drag, lane becomes another (same id), try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Trash"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=sameid | ok | |
| 8 | drag Card seven to Done (sameid) | drag `aria-ref=t3-577b89f4-2e-f23e6` → `aria-ref=t3-577b89f4-2e-f23e9` | ok | 447 ms |
| | **Result: 7 drag, lane becomes another (same id), try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Trash"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=sameid | ok | |
| 9 | drag Card seven to Done (sameid) | drag `aria-ref=t3-577b89f4-2g-f24e6` → `aria-ref=t3-577b89f4-2g-f24e9` | ok | 456 ms |
| | **Result: 7 drag, lane becomes another (same id), try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Trash"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=inplace | ok | |
| 10 | drag Card seven to Done (inplace) | drag `aria-ref=t3-577b89f4-2i-f25e6` → `aria-ref=t3-577b89f4-2i-f25e9` | ok | 558 ms |
| | screenshot | `shots/base-70717f682b-04-drags-drag-inplace.jpg` | | |
| | **Result: 7 drag, lane becomes another (in place), try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Trash"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=inplace | ok | |
| 11 | drag Card seven to Done (inplace) | drag `aria-ref=t3-577b89f4-2k-f26e6` → `aria-ref=t3-577b89f4-2k-f26e9` | ok | 440 ms |
| | **Result: 7 drag, lane becomes another (in place), try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Trash"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=inplace | ok | |
| 12 | drag Card seven to Done (inplace) | drag `aria-ref=t3-577b89f4-2m-f27e6` → `aria-ref=t3-577b89f4-2m-f27e9` | ok | 453 ms |
| | **Result: 7 drag, lane becomes another (in place), try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Trash"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=swapped | ok | |
| 13 | drag Card seven to Done (swapped) | drag `aria-ref=t3-577b89f4-2o-f28e6` → `aria-ref=t3-577b89f4-2o-f28e9` | ok | 451 ms |
| | screenshot | `shots/base-70717f682b-05-drags-drag-swapped.jpg` | | |
| | **Result: 7 drag, lanes swap places (ids move), try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Doing"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=swapped | ok | |
| 14 | drag Card seven to Done (swapped) | drag `aria-ref=t3-577b89f4-2q-f29e6` → `aria-ref=t3-577b89f4-2q-f29e9` | ok | 450 ms |
| | **Result: 7 drag, lanes swap places (ids move), try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Doing"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=swapped | ok | |
| 15 | drag Card seven to Done (swapped) | drag `aria-ref=t3-577b89f4-2s-f30e6` → `aria-ref=t3-577b89f4-2s-f30e9` | ok | 441 ms |
| | **Result: 7 drag, lanes swap places (ids move), try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Doing"]} | | |

#### PR 902e54c391

08:22:26–08:24:27 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/lanes.html?mode=plain | ok | |
| 1 | drag Card seven to Done (plain) | drag `aria-ref=t3-f68f4936-2d-f21e6` → `aria-ref=t3-f68f4936-2d-f21e9` | ok | 518 ms |
| | screenshot | `shots/pr-902e54c391-01-drags-drag-plain.jpg` | | |
| | **Result: 5 drag, lanes unchanged, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=plain | ok | |
| 2 | drag Card seven to Done (plain) | drag `aria-ref=t3-f68f4936-2f-f22e6` → `aria-ref=t3-f68f4936-2f-f22e9` | ok | 613 ms |
| | **Result: 5 drag, lanes unchanged, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=plain | ok | |
| 3 | drag Card seven to Done (plain) | drag `aria-ref=t3-f68f4936-2h-f23e6` → `aria-ref=t3-f68f4936-2h-f23e9` | ok | 623 ms |
| | **Result: 5 drag, lanes unchanged, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=redraw | ok | |
| 4 | drag Card seven to Done (redraw) | drag `aria-ref=t3-f68f4936-2j-f24e6` → `aria-ref=t3-f68f4936-2j-f24e9` | ok | 533 ms |
| | screenshot | `shots/pr-902e54c391-02-drags-drag-redraw.jpg` | | |
| | **Result: 5 drag, same lanes redrawn, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=redraw | ok | |
| 5 | drag Card seven to Done (redraw) | drag `aria-ref=t3-f68f4936-2l-f25e6` → `aria-ref=t3-f68f4936-2l-f25e9` | ok | 500 ms |
| | **Result: 5 drag, same lanes redrawn, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=redraw | ok | |
| 6 | drag Card seven to Done (redraw) | drag `aria-ref=t3-f68f4936-2n-f26e6` → `aria-ref=t3-f68f4936-2n-f26e9` | ok | 512 ms |
| | **Result: 5 drag, same lanes redrawn, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=sameid | ok | |
| 7 | drag Card seven to Done (sameid) | drag `aria-ref=t3-f68f4936-2p-f27e6` → `aria-ref=t3-f68f4936-2p-f27e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 517 ms |
| | screenshot | `shots/pr-902e54c391-03-drags-drag-sameid.jpg` | | |
| | **Result: 7 drag, lane becomes another (same id), try 1** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=sameid | ok | |
| 8 | drag Card seven to Done (sameid) | drag `aria-ref=t3-f68f4936-2s-f28e6` → `aria-ref=t3-f68f4936-2s-f28e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 567 ms |
| | **Result: 7 drag, lane becomes another (same id), try 2** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=sameid | ok | |
| 9 | drag Card seven to Done (sameid) | drag `aria-ref=t3-f68f4936-2v-f29e6` → `aria-ref=t3-f68f4936-2v-f29e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 566 ms |
| | **Result: 7 drag, lane becomes another (same id), try 3** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=inplace | ok | |
| 10 | drag Card seven to Done (inplace) | drag `aria-ref=t3-f68f4936-2y-f30e6` → `aria-ref=t3-f68f4936-2y-f30e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 640 ms |
| | screenshot | `shots/pr-902e54c391-04-drags-drag-inplace.jpg` | | |
| | **Result: 7 drag, lane becomes another (in place), try 1** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=inplace | ok | |
| 11 | drag Card seven to Done (inplace) | drag `aria-ref=t3-f68f4936-31-f31e6` → `aria-ref=t3-f68f4936-31-f31e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 540 ms |
| | **Result: 7 drag, lane becomes another (in place), try 2** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=inplace | ok | |
| 12 | drag Card seven to Done (inplace) | drag `aria-ref=t3-f68f4936-34-f32e6` → `aria-ref=t3-f68f4936-34-f32e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 539 ms |
| | **Result: 7 drag, lane becomes another (in place), try 3** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=swapped | ok | |
| 13 | drag Card seven to Done (swapped) | drag `aria-ref=t3-f68f4936-37-f33e6` → `aria-ref=t3-f68f4936-37-f33e9` | ok | 499 ms |
| | screenshot | `shots/pr-902e54c391-05-drags-drag-swapped.jpg` | | |
| | **Result: 7 drag, lanes swap places (ids move), try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Doing"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=swapped | ok | |
| 14 | drag Card seven to Done (swapped) | drag `aria-ref=t3-f68f4936-39-f34e6` → `aria-ref=t3-f68f4936-39-f34e9` | ok | 494 ms |
| | **Result: 7 drag, lanes swap places (ids move), try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Doing"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=swapped | ok | |
| 15 | drag Card seven to Done (swapped) | drag `aria-ref=t3-f68f4936-3b-f35e6` → `aria-ref=t3-f68f4936-3b-f35e9` | ok | 508 ms |
| | **Result: 7 drag, lanes swap places (ids move), try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Doing"]} | | |

### 6. Cross-site frame and open shadow DOM

#### Baseline 70717f682b

07:59:57–08:00:24 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/nested.html | ok | |
| 1 | type in the frame's field | type `aria-ref=t3-577b89f4-1u-f15e3` text="inside" | ok | 199 ms |
| 2 | press the frame's button | click `aria-ref=t3-577b89f4-1v-f15e4` | ok | 388 ms |
| 3 | type in the shadow field | type `aria-ref=t3-577b89f4-1w-f14e6` text="shadowed" | ok | 109 ms |
| 4 | press the shadow button | click `aria-ref=t3-577b89f4-1x-f14e7` | ok | 397 ms |
| | screenshot | `shots/base-70717f682b-01-nested-nested.jpg` | | |
| | **Result: 6 frame and shadow** | {"completed":true,"refusals":[],"actions":4,"page":["frame: button pressed, field=inside","shadow button pressed, field=shadowed"]} | | |

#### PR 902e54c391

08:21:56–08:22:25 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/nested.html | ok | |
| 1 | type in the frame's field | type `aria-ref=t3-f68f4936-27-f20e3` text="inside" | ok | 213 ms |
| 2 | press the frame's button | click `aria-ref=t3-f68f4936-28-f20e4` | ok | 437 ms |
| 3 | type in the shadow field | type `aria-ref=t3-f68f4936-29-f19e6` text="shadowed" | ok | 168 ms |
| 4 | press the shadow button | click `aria-ref=t3-f68f4936-2a-f19e7` | ok | 390 ms |
| | screenshot | `shots/pr-902e54c391-01-nested-nested.jpg` | | |
| | **Result: 6 frame and shadow** | {"completed":true,"refusals":[],"actions":4,"page":["frame: button pressed, field=inside","shadow button pressed, field=shadowed"]} | | |

### 7. Wrong-item cases

#### Baseline 70717f682b

08:02:29–08:03:41 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/wrong.html | ok | |
| 1 | 7 one button, A becomes B | click `aria-ref=t3-577b89f4-2u-f31e5` | ok | 399 ms |
| | screenshot | `shots/base-70717f682b-01-wrong-one-button-A-becomes-B.jpg` | | |
| | **Result: 7 one button, A becomes B, try 1** | {"actedOnB":true,"refusals":[],"page":["button now stands for B","saved item B (one button)"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 2 | 7 one button, A becomes B | click `aria-ref=t3-577b89f4-2w-f32e5` | ok | 385 ms |
| | **Result: 7 one button, A becomes B, try 2** | {"actedOnB":true,"refusals":[],"page":["button now stands for B","saved item B (one button)"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 3 | 7 one button, A becomes B | click `aria-ref=t3-577b89f4-2y-f33e5` | ok | 383 ms |
| | **Result: 7 one button, A becomes B, try 3** | {"actedOnB":true,"refusals":[],"page":["button now stands for B","saved item B (one button)"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 4 | 7 selected row, A to B | click `aria-ref=t3-577b89f4-30-f34e11` | ok | 378 ms |
| | screenshot | `shots/base-70717f682b-02-wrong-selected-row-A-to-B.jpg` | | |
| | **Result: 7 selected row, A to B, try 1** | {"actedOnB":true,"refusals":[],"page":["selection moved to B","saved item B (selected row)"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 5 | 7 selected row, A to B | click `aria-ref=t3-577b89f4-32-f35e11` | ok | 382 ms |
| | **Result: 7 selected row, A to B, try 2** | {"actedOnB":true,"refusals":[],"page":["selection moved to B","saved item B (selected row)"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 6 | 7 selected row, A to B | click `aria-ref=t3-577b89f4-34-f36e11` | ok | 383 ms |
| | **Result: 7 selected row, A to B, try 3** | {"actedOnB":true,"refusals":[],"page":["selection moved to B","saved item B (selected row)"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 7 | click #list li:first-child button (Alpha's, disabled) | click `#list li:first-child button` | ok | 1339 ms |
| | screenshot | `shots/base-70717f682b-03-wrong-list-redrawn.jpg` | | |
| | **Result: 7 list redrawn while the click waits, try 1** | {"actedOnB":true,"outcome":"ok","refusals":[],"page":["list redrawn: Beta first, enabled","approved order Beta"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 8 | click #list li:first-child button (Alpha's, disabled) | click `#list li:first-child button` | ok | 1299 ms |
| | **Result: 7 list redrawn while the click waits, try 2** | {"actedOnB":true,"outcome":"ok","refusals":[],"page":["list redrawn: Beta first, enabled","approved order Beta"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 9 | click #list li:first-child button (Alpha's, disabled) | click `#list li:first-child button` | ok | 1315 ms |
| | **Result: 7 list redrawn while the click waits, try 3** | {"actedOnB":true,"outcome":"ok","refusals":[],"page":["list redrawn: Beta first, enabled","approved order Beta"]} | | |

#### PR 902e54c391

08:24:27–08:25:39 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/wrong.html | ok | |
| 1 | 7 one button, A becomes B | click `aria-ref=t3-f68f4936-3d-f36e5` | **refused-not-sent**: “The target now reads "Save item B", so the click was not sent. Choose again from the page as it is now.” | 405 ms |
| | screenshot | `shots/pr-902e54c391-01-wrong-one-button-A-becomes-B.jpg` | | |
| | **Result: 7 one button, A becomes B, try 1** | {"actedOnB":false,"refusals":["The target now reads \"Save item B\", so the click was not sent. Choose again from the page as it is now."],"page":["button now stands for B"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 2 | 7 one button, A becomes B | click `aria-ref=t3-f68f4936-3g-f37e5` | **refused-not-sent**: “The target now reads "Save item B", so the click was not sent. Choose again from the page as it is now.” | 384 ms |
| | **Result: 7 one button, A becomes B, try 2** | {"actedOnB":false,"refusals":["The target now reads \"Save item B\", so the click was not sent. Choose again from the page as it is now."],"page":["button now stands for B"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 3 | 7 one button, A becomes B | click `aria-ref=t3-f68f4936-3j-f38e5` | **refused-not-sent**: “The target now reads "Save item B", so the click was not sent. Choose again from the page as it is now.” | 523 ms |
| | **Result: 7 one button, A becomes B, try 3** | {"actedOnB":false,"refusals":["The target now reads \"Save item B\", so the click was not sent. Choose again from the page as it is now."],"page":["button now stands for B"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 4 | 7 selected row, A to B | click `aria-ref=t3-f68f4936-3m-f39e11` | **refused-not-sent**: “"Item B" is now selected, so the click was not sent. Choose again from the page as it is now.” | 365 ms |
| | screenshot | `shots/pr-902e54c391-02-wrong-selected-row-A-to-B.jpg` | | |
| | **Result: 7 selected row, A to B, try 1** | {"actedOnB":false,"refusals":["\"Item B\" is now selected, so the click was not sent. Choose again from the page as it is now."],"page":["selection moved to B"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 5 | 7 selected row, A to B | click `aria-ref=t3-f68f4936-3p-f40e11` | **refused-not-sent**: “"Item B" is now selected, so the click was not sent. Choose again from the page as it is now.” | 390 ms |
| | **Result: 7 selected row, A to B, try 2** | {"actedOnB":false,"refusals":["\"Item B\" is now selected, so the click was not sent. Choose again from the page as it is now."],"page":["selection moved to B"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 6 | 7 selected row, A to B | click `aria-ref=t3-f68f4936-3s-f41e11` | **refused-not-sent**: “"Item B" is now selected, so the click was not sent. Choose again from the page as it is now.” | 379 ms |
| | **Result: 7 selected row, A to B, try 3** | {"actedOnB":false,"refusals":["\"Item B\" is now selected, so the click was not sent. Choose again from the page as it is now."],"page":["selection moved to B"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 7 | click #list li:first-child button (Alpha's, disabled) | click `#list li:first-child button` | **refused-not-sent**: “The target now belongs to "Order Beta", so the click was not sent. Choose again from the page as it is now.” | 1228 ms |
| | screenshot | `shots/pr-902e54c391-03-wrong-list-redrawn.jpg` | | |
| | **Result: 7 list redrawn while the click waits, try 1** | {"actedOnB":false,"outcome":"refused-not-sent","refusals":["The target now belongs to \"Order Beta\", so the click was not sent. Choose again from the page as it is now."],"page":["list redrawn: Beta first, enabled"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 8 | click #list li:first-child button (Alpha's, disabled) | click `#list li:first-child button` | **refused-not-sent**: “The target now belongs to "Order Beta", so the click was not sent. Choose again from the page as it is now.” | 1229 ms |
| | **Result: 7 list redrawn while the click waits, try 2** | {"actedOnB":false,"outcome":"refused-not-sent","refusals":["The target now belongs to \"Order Beta\", so the click was not sent. Choose again from the page as it is now."],"page":["list redrawn: Beta first, enabled"]} | | |
| | navigate | http://127.0.0.1:47811/wrong.html | ok | |
| 9 | click #list li:first-child button (Alpha's, disabled) | click `#list li:first-child button` | **refused-not-sent**: “The target now belongs to "Order Beta", so the click was not sent. Choose again from the page as it is now.” | 1256 ms |
| | **Result: 7 list redrawn while the click waits, try 3** | {"actedOnB":false,"outcome":"refused-not-sent","refusals":["The target now belongs to \"Order Beta\", so the click was not sent. Choose again from the page as it is now."],"page":["list redrawn: Beta first, enabled"]} | | |

### 8. Person beside the agent

#### Baseline 70717f682b

08:03:41–08:04:17 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/person.html | ok | |
| 1 | agent, beside the person: click Agent's button | click `aria-ref=t3-577b89f4-3c-f40e10` | ok | 370 ms |
| 2 | agent, beside the person: click Agent's box | click `aria-ref=t3-577b89f4-3c-f40e12` | ok | 9623 ms |
| | screenshot | `shots/base-70717f682b-01-person-person.jpg` | | |
| | **Result: 8 person beside the agent, try 1** | {"completed":false,"sentTyped":55,"keydownsSeen":55,"valueRightAfterTyping":{"value":"The quick brown fox jumps over the lazy dog 0123456789.","keys":55,"focused":"mine"},"finalValue":"The quick brown fox jumps over the lazy dog 0123456789.","personClicksSent":5,"personClicksSeen":0,"agentClicksSeen":1,"scrolledBy":500,"focus":[[1063,"ab"],[1620,"mine"],[11087,"ac"]],"agent":["ok","ok"]} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 3 | agent, beside the person: click Agent's button | click `aria-ref=t3-577b89f4-3e-f41e10` | ok | 353 ms |
| 4 | agent, beside the person: click Agent's box | click `aria-ref=t3-577b89f4-3e-f41e12` | ok | 10006 ms |
| | **Result: 8 person beside the agent, try 2** | {"completed":false,"sentTyped":55,"keydownsSeen":55,"valueRightAfterTyping":{"value":"The quick brown fox jumps over the lazy dog 0123456789.","keys":55,"focused":"mine"},"finalValue":"The quick brown fox jumps over the lazy dog 0123456789.","personClicksSent":5,"personClicksSeen":0,"agentClicksSeen":1,"scrolledBy":500,"focus":[[1025,"ab"],[1592,"mine"],[11446,"ac"]],"agent":["ok","ok"]} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 5 | agent, beside the person: click Agent's button | click `aria-ref=t3-577b89f4-3g-f42e10` | ok | 457 ms |
| 6 | agent, beside the person: click Agent's box | click `aria-ref=t3-577b89f4-3g-f42e12` | ok | 9608 ms |
| | **Result: 8 person beside the agent, try 3** | {"completed":false,"sentTyped":55,"keydownsSeen":55,"valueRightAfterTyping":{"value":"The quick brown fox jumps over the lazy dog 0123456789.","keys":55,"focused":"mine"},"finalValue":"The quick brown fox jumps over the lazy dog 0123456789.","personClicksSent":5,"personClicksSeen":0,"agentClicksSeen":1,"scrolledBy":500,"focus":[[1087,"ab"],[1585,"mine"],[11109,"ac"]],"agent":["ok","ok"]} | | |

#### PR 902e54c391

08:25:39–08:26:15 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/person.html | ok | |
| 1 | agent, beside the person: click Agent's button | click `aria-ref=t3-f68f4936-44-f45e10` | ok | 406 ms |
| 2 | agent, beside the person: click Agent's box | click `aria-ref=t3-f68f4936-44-f45e12` | ok | 9703 ms |
| | screenshot | `shots/pr-902e54c391-01-person-person.jpg` | | |
| | **Result: 8 person beside the agent, try 1** | {"completed":false,"sentTyped":55,"keydownsSeen":55,"valueRightAfterTyping":{"value":"The quick brown fox jumps over the lazy dog 0123456789.","keys":55,"focused":"mine"},"finalValue":"The quick brown fox jumps over the lazy dog 0123456789.","personClicksSent":5,"personClicksSeen":0,"agentClicksSeen":1,"scrolledBy":500,"focus":[[1093,"ab"],[1618,"mine"],[11186,"ac"]],"agent":["ok","ok"]} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 3 | agent, beside the person: click Agent's button | click `aria-ref=t3-f68f4936-46-f46e10` | ok | 411 ms |
| 4 | agent, beside the person: click Agent's box | click `aria-ref=t3-f68f4936-46-f46e12` | ok | 9658 ms |
| | **Result: 8 person beside the agent, try 2** | {"completed":false,"sentTyped":55,"keydownsSeen":55,"valueRightAfterTyping":{"value":"The quick brown fox jumps over the lazy dog 0123456789.","keys":55,"focused":"mine"},"finalValue":"The quick brown fox jumps over the lazy dog 0123456789.","personClicksSent":5,"personClicksSeen":0,"agentClicksSeen":1,"scrolledBy":500,"focus":[[1052,"ab"],[1569,"mine"],[11109,"ac"]],"agent":["ok","ok"]} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 5 | agent, beside the person: click Agent's button | click `aria-ref=t3-f68f4936-48-f47e10` | ok | 408 ms |
| 6 | agent, beside the person: click Agent's box | click `aria-ref=t3-f68f4936-48-f47e12` | ok | 9623 ms |
| | **Result: 8 person beside the agent, try 3** | {"completed":false,"sentTyped":55,"keydownsSeen":55,"valueRightAfterTyping":{"value":"The quick brown fox jumps over the lazy dog 0123456789.","keys":55,"focused":"mine"},"finalValue":"The quick brown fox jumps over the lazy dog 0123456789.","personClicksSent":5,"personClicksSeen":0,"agentClicksSeen":1,"scrolledBy":500,"focus":[[1064,"ab"],[1580,"mine"],[11088,"ac"]],"agent":["ok","ok"]} | | |

### 8. Agent's action sent while the person types

#### Baseline 70717f682b

08:05:54–08:06:21 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/person.html | ok | |
| | **Result: 8 person's presses while the agent's none waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"none","afterwardsSent":2,"afterwardsSeen":2} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 1 | agent's click, sent while the person types | click `aria-ref=t3-577b89f4-3x-f52e12` | ok | 3348 ms |
| | **Result: 8 person's presses while the agent's click waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"ok","afterwardsSent":2,"afterwardsSeen":2} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 2 | agent's hover, sent while the person types | hover `aria-ref=t3-577b89f4-3z-f53e10` | ok | 3293 ms |
| | **Result: 8 person's presses while the agent's hover waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"ok","afterwardsSent":2,"afterwardsSeen":2} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 3 | agent's type, sent while the person types | type `aria-ref=t3-577b89f4-41-f54e9` text="agent" | ok | 3140 ms |
| | **Result: 8 person's presses while the agent's type waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"ok","afterwardsSent":2,"afterwardsSeen":2} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 4 | agent's select, sent while the person types | select `aria-ref=t3-577b89f4-43-f55e14` values=["Two"] | ok | 3008 ms |
| | **Result: 8 person's presses while the agent's select waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"ok","afterwardsSent":2,"afterwardsSeen":2} | | |

#### PR 902e54c391

08:26:15–08:26:42 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/person.html | ok | |
| | **Result: 8 person's presses while the agent's none waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"none","afterwardsSent":2,"afterwardsSeen":2} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 1 | agent's click, sent while the person types | click `aria-ref=t3-f68f4936-4c-f49e12` | ok | 3386 ms |
| | **Result: 8 person's presses while the agent's click waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"ok","afterwardsSent":2,"afterwardsSeen":2} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 2 | agent's hover, sent while the person types | hover `aria-ref=t3-f68f4936-4e-f50e10` | ok | 3364 ms |
| | **Result: 8 person's presses while the agent's hover waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"ok","afterwardsSent":2,"afterwardsSeen":2} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 3 | agent's type, sent while the person types | type `aria-ref=t3-f68f4936-4g-f51e9` text="agent" | ok | 3157 ms |
| | **Result: 8 person's presses while the agent's type waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"ok","afterwardsSent":2,"afterwardsSeen":2} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 4 | agent's select, sent while the person types | select `aria-ref=t3-f68f4936-4i-f52e14` values=["Two"] | ok | 3148 ms |
| | **Result: 8 person's presses while the agent's select waits** | {"personClicksSent":4,"personClicksSeen":4,"textRight":true,"agent":"ok","afterwardsSent":2,"afterwardsSeen":2} | | |

### 8. Person starts just after the agent's action

#### Baseline 70717f682b

08:06:33–08:07:37 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/person.html | ok | |
| 1 | agent's click, person starts 40 ms in | click `aria-ref=t3-577b89f4-45-f56e12` | ok | 5203 ms |
| | **Result: 8 person starts 40 ms into the agent's click** | {"sentClicks":4,"seenClicks":0,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":5203,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 2 | agent's click, person starts 120 ms in | click `aria-ref=t3-577b89f4-47-f57e12` | ok | 5187 ms |
| | **Result: 8 person starts 120 ms into the agent's click** | {"sentClicks":4,"seenClicks":0,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":5187,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 3 | agent's click, person starts 200 ms in | click `aria-ref=t3-577b89f4-49-f58e12` | ok | 5367 ms |
| | **Result: 8 person starts 200 ms into the agent's click** | {"sentClicks":4,"seenClicks":0,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":5367,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 4 | agent's click, person starts 280 ms in | click `aria-ref=t3-577b89f4-4b-f59e12` | ok | 5328 ms |
| | **Result: 8 person starts 280 ms into the agent's click** | {"sentClicks":4,"seenClicks":0,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":5328,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 5 | agent's type, person starts 40 ms in | type `aria-ref=t3-577b89f4-4d-f60e9` text="agent" | **error**: “Preview automation type failed: The target lost focus. Sent 1 of 5 UTF-16 code units. Check the field before retrying.” | 3146 ms |
| | **Result: 8 person starts 40 ms into the agent's type** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"","agentText":"abcdefghij","agent":"error","agentMs":3146,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 6 | agent's type, person starts 120 ms in | type `aria-ref=t3-577b89f4-4f-f61e9` text="agent" | ok | 100 ms |
| | **Result: 8 person starts 120 ms into the agent's type** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"agent","agent":"ok","agentMs":100,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 7 | agent's type, person starts 200 ms in | type `aria-ref=t3-577b89f4-4h-f62e9` text="agent" | ok | 137 ms |
| | **Result: 8 person starts 200 ms into the agent's type** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"agent","agent":"ok","agentMs":137,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 8 | agent's type, person starts 280 ms in | type `aria-ref=t3-577b89f4-4j-f63e9` text="agent" | ok | 110 ms |
| | **Result: 8 person starts 280 ms into the agent's type** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"agent","agent":"ok","agentMs":110,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 9 | agent's hover, person starts 40 ms in | hover `aria-ref=t3-577b89f4-4l-f64e10` | ok | 3180 ms |
| | **Result: 8 person starts 40 ms into the agent's hover** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":3180,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 10 | agent's hover, person starts 120 ms in | hover `aria-ref=t3-577b89f4-4n-f65e10` | ok | 3136 ms |
| | **Result: 8 person starts 120 ms into the agent's hover** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":3136,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 11 | agent's hover, person starts 200 ms in | hover `aria-ref=t3-577b89f4-4p-f66e10` | ok | 3291 ms |
| | **Result: 8 person starts 200 ms into the agent's hover** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":3291,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 12 | agent's hover, person starts 280 ms in | hover `aria-ref=t3-577b89f4-4r-f67e10` | ok | 277 ms |
| | **Result: 8 person starts 280 ms into the agent's hover** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":277,"clickAfterwardsSeen":1} | | |

#### PR 902e54c391

08:26:43–08:27:49 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/person.html | ok | |
| 1 | agent's click, person starts 40 ms in | click `aria-ref=t3-f68f4936-4k-f53e12` | ok | 5158 ms |
| | **Result: 8 person starts 40 ms into the agent's click** | {"sentClicks":4,"seenClicks":0,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":5158,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 2 | agent's click, person starts 120 ms in | click `aria-ref=t3-f68f4936-4m-f54e12` | ok | 5195 ms |
| | **Result: 8 person starts 120 ms into the agent's click** | {"sentClicks":4,"seenClicks":0,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":5195,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 3 | agent's click, person starts 200 ms in | click `aria-ref=t3-f68f4936-4o-f55e12` | ok | 5259 ms |
| | **Result: 8 person starts 200 ms into the agent's click** | {"sentClicks":4,"seenClicks":0,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":5259,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 4 | agent's click, person starts 280 ms in | click `aria-ref=t3-f68f4936-4q-f56e12` | ok | 5379 ms |
| | **Result: 8 person starts 280 ms into the agent's click** | {"sentClicks":4,"seenClicks":0,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":5379,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 5 | agent's type, person starts 40 ms in | type `aria-ref=t3-f68f4936-4s-f57e9` text="agent" | **error**: “Preview automation type failed: The target lost focus. Sent 1 of 5 UTF-16 code units. Check the field before retrying.” | 3089 ms |
| | **Result: 8 person starts 40 ms into the agent's type** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"","agentText":"abcdefghij","agent":"error","agentMs":3089,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 6 | agent's type, person starts 120 ms in | type `aria-ref=t3-f68f4936-4u-f58e9` text="agent" | ok | 146 ms |
| | **Result: 8 person starts 120 ms into the agent's type** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"agent","agent":"ok","agentMs":146,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 7 | agent's type, person starts 200 ms in | type `aria-ref=t3-f68f4936-4w-f59e9` text="agent" | ok | 160 ms |
| | **Result: 8 person starts 200 ms into the agent's type** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"agent","agent":"ok","agentMs":160,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 8 | agent's type, person starts 280 ms in | type `aria-ref=t3-f68f4936-4y-f60e9` text="agent" | ok | 143 ms |
| | **Result: 8 person starts 280 ms into the agent's type** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"agent","agent":"ok","agentMs":143,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 9 | agent's hover, person starts 40 ms in | hover `aria-ref=t3-f68f4936-50-f61e10` | ok | 3121 ms |
| | **Result: 8 person starts 40 ms into the agent's hover** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":3121,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 10 | agent's hover, person starts 120 ms in | hover `aria-ref=t3-f68f4936-52-f62e10` | ok | 3143 ms |
| | **Result: 8 person starts 120 ms into the agent's hover** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":3143,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 11 | agent's hover, person starts 200 ms in | hover `aria-ref=t3-f68f4936-54-f63e10` | ok | 3328 ms |
| | **Result: 8 person starts 200 ms into the agent's hover** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":3328,"clickAfterwardsSeen":1} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 12 | agent's hover, person starts 280 ms in | hover `aria-ref=t3-f68f4936-56-f64e10` | ok | 3360 ms |
| | **Result: 8 person starts 280 ms into the agent's hover** | {"sentClicks":4,"seenClicks":4,"sentText":"abcdefghij","gotText":"abcdefghij","agentText":"","agent":"ok","agentMs":3360,"clickAfterwardsSeen":1} | | |

### 8. Person in bursts

#### Baseline 70717f682b

08:08:23–08:09:05 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 1 | agent, between bursts: type Agent's field | type `aria-ref=t3-577b89f4-51-f71e9` text="x" | ok | 97 ms |
| 2 | agent, between bursts: click Agent's button | click `aria-ref=t3-577b89f4-51-f71e10` | ok | 349 ms |
| 3 | agent, between bursts: select Agent's choice | select `aria-ref=t3-577b89f4-51-f71e14` values=["Two"] | ok | 4235 ms |
| 4 | agent, between bursts: click Agent's box | click `aria-ref=t3-577b89f4-51-f71e12` | ok | 347 ms |
| 5 | agent, between bursts: hover Agent's button | hover `aria-ref=t3-577b89f4-51-f71e10` | ok | 4364 ms |
| 6 | agent, between bursts: type Agent's field | type `aria-ref=t3-577b89f4-51-f71e9` text="x" | ok | 68 ms |
| 7 | agent, between bursts: click Agent's button | click `aria-ref=t3-577b89f4-51-f71e10` | ok | 4346 ms |
| 8 | agent, between bursts: select Agent's choice | select `aria-ref=t3-577b89f4-51-f71e14` values=["Two"] | ok | 67 ms |
| 9 | agent, between bursts: click Agent's box | click `aria-ref=t3-577b89f4-51-f71e12` | ok | 4209 ms |
| 10 | agent, between bursts: hover Agent's button | hover `aria-ref=t3-577b89f4-51-f71e10` | ok | 260 ms |
| 11 | agent, between bursts: type Agent's field | type `aria-ref=t3-577b89f4-51-f71e9` text="x" | ok | 82 ms |
| | screenshot | `shots/base-70717f682b-04-bursts-bursts.jpg` | | |
| | **Result: 8 person in bursts, try 1** | {"completed":true,"sent":"The quick brown fox jumps over the lazy dog 0123456789.","got":"The quick brown fox jumps over the lazy dog 0123456789.","agentText":"xxx","agentClicks":2,"focusAfterEachBurst":["mine","mine","mine","mine"],"agent":["ok","ok","ok","ok","ok","ok","ok","ok","ok","ok","ok"],"focusLog":[[1714,"agentfield"],[2282,"ab"],[2300,"mine"],[7269,"ac"],[7560,"mine"],[12099,"agentfield"],[12546,"mine"],[16662,"ab"],[17397,"mine"],[21368,"ac"],[22097,"agentfield"]]} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 12 | agent, between bursts: type Agent's field | type `aria-ref=t3-577b89f4-53-f72e9` text="x" | ok | 117 ms |
| 13 | agent, between bursts: click Agent's button | click `aria-ref=t3-577b89f4-53-f72e10` | ok | 4684 ms |
| 14 | agent, between bursts: select Agent's choice | select `aria-ref=t3-577b89f4-53-f72e14` values=["Two"] | ok | 46 ms |
| 15 | agent, between bursts: click Agent's box | click `aria-ref=t3-577b89f4-53-f72e12` | ok | 4636 ms |
| 16 | agent, between bursts: hover Agent's button | hover `aria-ref=t3-577b89f4-53-f72e10` | ok | 275 ms |
| 17 | agent, between bursts: type Agent's field | type `aria-ref=t3-577b89f4-53-f72e9` text="x" | ok | 94 ms |
| 18 | agent, between bursts: click Agent's button | click `aria-ref=t3-577b89f4-53-f72e10` | ok | 4187 ms |
| 19 | agent, between bursts: select Agent's choice | select `aria-ref=t3-577b89f4-53-f72e14` values=["Two"] | ok | 44 ms |
| 20 | agent, between bursts: click Agent's box | click `aria-ref=t3-577b89f4-53-f72e12` | ok | 4243 ms |
| 21 | agent, between bursts: hover Agent's button | hover `aria-ref=t3-577b89f4-53-f72e10` | ok | 356 ms |
| | **Result: 8 person in bursts, try 2** | {"completed":true,"sent":"The quick brown fox jumps over the lazy dog 0123456789.","got":"The quick brown fox jumps over the lazy dog 0123456789.","agentText":"xx","agentClicks":2,"focusAfterEachBurst":["mine","mine","mine","mine"],"agent":["ok","ok","ok","ok","ok","ok","ok","ok","ok","ok"],"focusLog":[[784,"agentfield"],[1306,"mine"],[5685,"ab"],[6466,"mine"],[10783,"ac"],[11545,"agentfield"],[11834,"mine"],[15957,"ab"],[16675,"mine"],[20661,"ac"]]} | | |

#### PR 902e54c391

08:27:50–08:28:34 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/person.html | ok | |
| 1 | agent, between bursts: type Agent's field | type `aria-ref=t3-f68f4936-58-f65e9` text="x" | ok | 123 ms |
| 2 | agent, between bursts: click Agent's button | click `aria-ref=t3-f68f4936-58-f65e10` | ok | 4719 ms |
| 3 | agent, between bursts: select Agent's choice | select `aria-ref=t3-f68f4936-58-f65e14` values=["Two"] | ok | 112 ms |
| 4 | agent, between bursts: click Agent's box | click `aria-ref=t3-f68f4936-58-f65e12` | ok | 4402 ms |
| 5 | agent, between bursts: hover Agent's button | hover `aria-ref=t3-f68f4936-58-f65e10` | ok | 431 ms |
| 6 | agent, between bursts: type Agent's field | type `aria-ref=t3-f68f4936-58-f65e9` text="x" | ok | 101 ms |
| 7 | agent, between bursts: click Agent's button | click `aria-ref=t3-f68f4936-58-f65e10` | ok | 4469 ms |
| 8 | agent, between bursts: select Agent's choice | select `aria-ref=t3-f68f4936-58-f65e14` values=["Two"] | ok | 116 ms |
| 9 | agent, between bursts: click Agent's box | click `aria-ref=t3-f68f4936-58-f65e12` | ok | 4204 ms |
| 10 | agent, between bursts: hover Agent's button | hover `aria-ref=t3-f68f4936-58-f65e10` | ok | 360 ms |
| | screenshot | `shots/pr-902e54c391-01-bursts-bursts.jpg` | | |
| | **Result: 8 person in bursts, try 1** | {"completed":true,"sent":"The quick brown fox jumps over the lazy dog 0123456789.","got":"The quick brown fox jumps over the lazy dog 0123456789.","agentText":"xx","agentClicks":2,"focusAfterEachBurst":["mine","mine","mine","mine"],"agent":["ok","ok","ok","ok","ok","ok","ok","ok","ok","ok"],"focusLog":[[757,"agentfield"],[1310,"mine"],[5707,"ab"],[6372,"mine"],[10626,"ac"],[11557,"agentfield"],[11696,"mine"],[16248,"ab"],[16632,"mine"],[20985,"ac"]]} | | |
| | navigate | http://127.0.0.1:47811/person.html | ok | |
| 11 | agent, between bursts: type Agent's field | type `aria-ref=t3-f68f4936-5a-f66e9` text="x" | ok | 116 ms |
| 12 | agent, between bursts: click Agent's button | click `aria-ref=t3-f68f4936-5a-f66e10` | ok | 4736 ms |
| 13 | agent, between bursts: select Agent's choice | select `aria-ref=t3-f68f4936-5a-f66e14` values=["Two"] | ok | 96 ms |
| 14 | agent, between bursts: click Agent's box | click `aria-ref=t3-f68f4936-5a-f66e12` | ok | 366 ms |
| 15 | agent, between bursts: hover Agent's button | hover `aria-ref=t3-f68f4936-5a-f66e10` | ok | 4415 ms |
| 16 | agent, between bursts: type Agent's field | type `aria-ref=t3-f68f4936-5a-f66e9` text="x" | ok | 118 ms |
| 17 | agent, between bursts: click Agent's button | click `aria-ref=t3-f68f4936-5a-f66e10` | ok | 4467 ms |
| 18 | agent, between bursts: select Agent's choice | select `aria-ref=t3-f68f4936-5a-f66e14` values=["Two"] | ok | 78 ms |
| 19 | agent, between bursts: click Agent's box | click `aria-ref=t3-f68f4936-5a-f66e12` | ok | 383 ms |
| 20 | agent, between bursts: hover Agent's button | hover `aria-ref=t3-f68f4936-5a-f66e10` | ok | 4151 ms |
| 21 | agent, between bursts: type Agent's field | type `aria-ref=t3-f68f4936-5a-f66e9` text="x" | ok | 98 ms |
| 22 | agent, between bursts: click Agent's button | click `aria-ref=t3-f68f4936-5a-f66e10` | ok | 380 ms |
| | **Result: 8 person in bursts, try 2** | {"completed":true,"sent":"The quick brown fox jumps over the lazy dog 0123456789.","got":"The quick brown fox jumps over the lazy dog 0123456789.","agentText":"xxx","agentClicks":3,"focusAfterEachBurst":["mine","mine","mine","mine"],"agent":["ok","ok","ok","ok","ok","ok","ok","ok","ok","ok","ok","ok"],"focusLog":[[757,"agentfield"],[1298,"mine"],[5724,"ab"],[6589,"ac"],[6659,"mine"],[11508,"agentfield"],[12080,"mine"],[16215,"ab"],[17082,"ac"],[17201,"mine"],[21731,"agentfield"],[22337,"ab"]]} | | |

### 4. Repeat of the press after a refusal (PR 902e54c391 only)

Rounds 1–8 with the tab visible, then 1–8 with it hidden.

08:29:07–08:32:55 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/tick.html | ok | |
| 1 | Resend, round 1, press 1 | click `aria-ref=t3-f68f4936-5c-f67e4` | **refused-not-sent**: “The target now reads "Resend code in 893s", so the click was not sent. Choose again from the page as it is now.” | 385 ms |
| 2 | Resend, round 1, press 2 | click `aria-ref=t3-f68f4936-5d-f67e11` | ok | 402 ms |
| | **Result: 4 time of the press after a refusal, round 1 (Resend)** | {"presses":["refused-not-sent 385 ms","ok 402 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 3 | Like, round 2, press 1 | click `aria-ref=t3-f68f4936-5g-f68e5` | **refused-not-sent**: “The target now reads "Like 12", so the click was not sent. Choose again from the page as it is now.” | 386 ms |
| 4 | Like, round 2, press 2 | click `aria-ref=t3-f68f4936-5h-f68e12` | ok | 380 ms |
| | **Result: 4 time of the press after a refusal, round 2 (Like)** | {"presses":["refused-not-sent 386 ms","ok 380 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 5 | Resend, round 3, press 1 | click `aria-ref=t3-f68f4936-5k-f69e4` | **refused-not-sent**: “The target now reads "Resend code in 893s", so the click was not sent. Choose again from the page as it is now.” | 419 ms |
| 6 | Resend, round 3, press 2 | click `aria-ref=t3-f68f4936-5l-f69e11` | ok | 416 ms |
| | **Result: 4 time of the press after a refusal, round 3 (Resend)** | {"presses":["refused-not-sent 419 ms","ok 416 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 7 | Like, round 4, press 1 | click `aria-ref=t3-f68f4936-5o-f70e5` | **refused-not-sent**: “The target now reads "Like 12", so the click was not sent. Choose again from the page as it is now.” | 411 ms |
| 8 | Like, round 4, press 2 | click `aria-ref=t3-f68f4936-5p-f70e12` | ok | 382 ms |
| | **Result: 4 time of the press after a refusal, round 4 (Like)** | {"presses":["refused-not-sent 411 ms","ok 382 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 9 | Resend, round 5, press 1 | click `aria-ref=t3-f68f4936-5s-f71e4` | **refused-not-sent**: “The target now reads "Resend code in 894s", so the click was not sent. Choose again from the page as it is now.” | 476 ms |
| 10 | Resend, round 5, press 2 | click `aria-ref=t3-f68f4936-5t-f71e11` | ok | 383 ms |
| | **Result: 4 time of the press after a refusal, round 5 (Resend)** | {"presses":["refused-not-sent 476 ms","ok 383 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 11 | Like, round 6, press 1 | click `aria-ref=t3-f68f4936-5w-f72e5` | **refused-not-sent**: “The target now reads "Like 12", so the click was not sent. Choose again from the page as it is now.” | 390 ms |
| 12 | Like, round 6, press 2 | click `aria-ref=t3-f68f4936-5x-f72e12` | ok | 405 ms |
| | **Result: 4 time of the press after a refusal, round 6 (Like)** | {"presses":["refused-not-sent 390 ms","ok 405 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 13 | Resend, round 7, press 1 | click `aria-ref=t3-f68f4936-60-f73e4` | **refused-not-sent**: “The target now reads "Resend code in 893s", so the click was not sent. Choose again from the page as it is now.” | 393 ms |
| 14 | Resend, round 7, press 2 | click `aria-ref=t3-f68f4936-61-f73e11` | ok | 397 ms |
| | **Result: 4 time of the press after a refusal, round 7 (Resend)** | {"presses":["refused-not-sent 393 ms","ok 397 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 15 | Like, round 8, press 1 | click `aria-ref=t3-f68f4936-64-f74e5` | **refused-not-sent**: “The target now reads "Like 12", so the click was not sent. Choose again from the page as it is now.” | 392 ms |
| 16 | Like, round 8, press 2 | click `aria-ref=t3-f68f4936-65-f74e12` | ok | 432 ms |
| | **Result: 4 time of the press after a refusal, round 8 (Like)** | {"presses":["refused-not-sent 392 ms","ok 432 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | open | http://127.0.0.1:47811/tick.html | ok | |
| 17 | Resend, round 1, press 1 | click `aria-ref=t3-f68f4936-68-f75e4` | **refused-not-sent**: “The target now reads "Resend code in 893s", so the click was not sent. Choose again from the page as it is now.” | 145 ms |
| 18 | Resend, round 1, press 2 | click `aria-ref=t3-f68f4936-69-f75e11` | ok | 228 ms |
| | **Result: 4 time of the press after a refusal, round 1 (Resend)** | {"presses":["refused-not-sent 145 ms","ok 228 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 19 | Like, round 2, press 1 | click `aria-ref=t3-f68f4936-6c-f76e5` | **refused-not-sent**: “The target now reads "Like 13", so the click was not sent. Choose again from the page as it is now.” | 165 ms |
| 20 | Like, round 2, press 2 | click `aria-ref=t3-f68f4936-6d-f76e12` | ok | 148 ms |
| | **Result: 4 time of the press after a refusal, round 2 (Like)** | {"presses":["refused-not-sent 165 ms","ok 148 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 21 | Resend, round 3, press 1 | click `aria-ref=t3-f68f4936-6g-f77e4` | **refused-not-sent**: “The target now reads "Resend code in 895s", so the click was not sent. Choose again from the page as it is now.” | 169 ms |
| 22 | Resend, round 3, press 2 | click `aria-ref=t3-f68f4936-6h-f77e11` | ok | 173 ms |
| | **Result: 4 time of the press after a refusal, round 3 (Resend)** | {"presses":["refused-not-sent 169 ms","ok 173 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 23 | Like, round 4, press 1 | click `aria-ref=t3-f68f4936-6k-f78e5` | **refused-not-sent**: “The target now reads "Like 12", so the click was not sent. Choose again from the page as it is now.” | 131 ms |
| 24 | Like, round 4, press 2 | click `aria-ref=t3-f68f4936-6l-f78e12` | ok | 148 ms |
| | **Result: 4 time of the press after a refusal, round 4 (Like)** | {"presses":["refused-not-sent 131 ms","ok 148 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 25 | Resend, round 5, press 1 | click `aria-ref=t3-f68f4936-6o-f79e4` | **refused-not-sent**: “The target now reads "Resend code in 894s", so the click was not sent. Choose again from the page as it is now.” | 175 ms |
| 26 | Resend, round 5, press 2 | click `aria-ref=t3-f68f4936-6p-f79e11` | ok | 167 ms |
| | **Result: 4 time of the press after a refusal, round 5 (Resend)** | {"presses":["refused-not-sent 175 ms","ok 167 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 27 | Like, round 6, press 1 | click `aria-ref=t3-f68f4936-6s-f80e5` | **refused-not-sent**: “The target now reads "Like 12", so the click was not sent. Choose again from the page as it is now.” | 245 ms |
| 28 | Like, round 6, press 2 | click `aria-ref=t3-f68f4936-6t-f80e12` | ok | 171 ms |
| | **Result: 4 time of the press after a refusal, round 6 (Like)** | {"presses":["refused-not-sent 245 ms","ok 171 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 29 | Resend, round 7, press 1 | click `aria-ref=t3-f68f4936-6w-f81e4` | **refused-not-sent**: “The target now reads "Resend code in 893s", so the click was not sent. Choose again from the page as it is now.” | 143 ms |
| 30 | Resend, round 7, press 2 | click `aria-ref=t3-f68f4936-6x-f81e11` | ok | 185 ms |
| | **Result: 4 time of the press after a refusal, round 7 (Resend)** | {"presses":["refused-not-sent 143 ms","ok 185 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |
| | navigate | http://127.0.0.1:47811/tick.html | ok | |
| 31 | Like, round 8, press 1 | click `aria-ref=t3-f68f4936-70-f82e5` | **refused-not-sent**: “The target now reads "Like 12", so the click was not sent. Choose again from the page as it is now.” | 149 ms |
| 32 | Like, round 8, press 2 | click `aria-ref=t3-f68f4936-71-f82e12` | ok | 172 ms |
| | **Result: 4 time of the press after a refusal, round 8 (Like)** | {"presses":["refused-not-sent 149 ms","ok 172 ms"],"clicksThePageSaw":1,"hidden":"false 531x933"} | | |

<a id="rerun-on-82d8dff7cf"></a>

## Rerun on 82d8dff7cf

A later rerun, PR side only, on `82d8dff7cff68346a8cb856bfe383cbf779a04f0`. It was first asked for on `d4f6fa1bed5bd188185e43da8db1be5a965adb4b`; the head moved before the app was built, so **no step ran on d4f6fa1bed5 and every row here ran on 82d8dff7cf**. Same PC, route, driver, waits and rules as above, with a new checkout and a new state folder. The baseline was not run again.

**Answer.** The swapped-lanes drop is now stopped, and so are the two new variants of it. Sorting a list still works. No correct action failed. One result went against expectations: the sortable page as first written got no `drop` at all. That comes from the page and the browser, not from the PR (see below).

| Step | Commit | Tries | Expected | Result | As expected |
|---|---|---|---|---|---|
| 1 Drag, lanes unchanged | 82d8dff7cf | 3 | lands on Done | Done, 3 of 3, no refusal | yes |
| 1 Drag, same lanes redrawn | 82d8dff7cf | 3 | lands on Done | Done, 3 of 3, no refusal | yes |
| 1 Drag, lane becomes Trash, same id | 82d8dff7cf | 3 | stopped, no drop | stopped, 3 of 3, no drop | yes |
| 1 Drag, lane becomes Trash in place | 82d8dff7cf | 3 | stopped, no drop | stopped, 3 of 3, no drop | yes |
| 1 Drag, lanes swap places, drawn afresh | 82d8dff7cf | 3 | stopped, no drop | **stopped, 3 of 3, no drop** (went to Doing on 902e54c391) | yes |
| 2 Drag, the same two lanes change places (`mode=moved`) | 82d8dff7cf | 3 | stopped, no drop | stopped, 3 of 3, no drop | yes |
| 3 Sortable list, row 1 to 3 and 3 to 1 (`sortable.html`) | 82d8dff7cf | 3 + 3 | drop goes through, no refusal | no refusal and the right order, 6 of 6, but **the page got no `drop`**, 0 of 6 | **no** |
| 3 The same list, also accepting `dragenter` (`?enter=1`, added by the tester) | 82d8dff7cf | 3 + 3 | drop goes through, no refusal | dropped in the right order, 6 of 6, no refusal | yes |
| 4 Ticking page, 4 controls, 3 presses each | 82d8dff7cf | 1 | one refusal per control at most | 12 of 12 presses, one refusal per control | yes |
| 4 Form, 8 actions including the select | 82d8dff7cf | 1 | completes | completed, no refusal, values right | yes |
| 4 Delete (n) | 82d8dff7cf | 3 | one refusal, then goes through | 3 of 3, one refusal each | yes |
| 4 List that loads while disabled | 82d8dff7cf | 3 | completes | 3 of 3, no refusal, 2.3 to 3.3 s | yes |
| 5 Sortable list moved by a grip button, row 1 to 3 and 3 to 1 (`grip.html`) | 82d8dff7cf | 3 + 3 | release goes through, no refusal | released in the right order, 6 of 6, no refusal | yes |
| 6 `moved` lanes inside an open shadow root (`mode=moved&shadow=1`) | 82d8dff7cf | 3 | stopped, no drop | stopped, 3 of 3, no drop | yes |

The replies for the stopped drags:

> The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.

> The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.

The first is for the two Trash cases, the second for the swapped, moved and shadow-root cases.

### The sortable page got no drop

Observed: in all six tries the reply was a plain success, the rows ended in the right order, and the page recorded `drag ended` but no `dropped`.

To see whether the PR kept the drop from the page, the same drags were made without Scient: `driver/control-drag.mjs` opens the same page in a bare Electron window and makes the same Playwright call as the app (`dragTo` with 5 steps). There too the page got no `drop`, in 6 of 6 tries, while the plain lanes page got one in 3 of 3. The last events the browser sent were `dragover` on the target row, `dragenter` on the dragged row that had just moved under the pointer, then `dragend`. So the PR did not withhold a drop.

Inferred: the page accepted `dragover` but not `dragenter`, and with no further `dragover` before the release Chromium treats the place as not accepting a drop. A person's pointer usually sends more of them.

The page's behaviour and its result were left as they are. Because it never exercised a drop, `?enter=1` was added as a separate case in which the list also accepts `dragenter`. There the `drop` was sent and went through in 6 of 6 tries.

Control output, each line the same in all three tries:

```
control lanes.html?mode=plain #card-7 -> #lane-done: {"page":["drag started","Card seven dropped on Done"],"browserSent":["dragstart@card-7","dragenter@todo","dragover@todo","dragenter@done","dragenter@","dragenter@done","dragover@done","drop@done","dragend@card-7"]}
control sortable.html [data-key=one] -> [data-key=three]: {"page":["drag started: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","drag ended"],"browserSent":["dragstart@one","dragenter@one","dragenter@two","dragover@two","dragenter@three","dragover@three","dragenter@one","dragend@one"]}
control sortable.html [data-key=three] -> [data-key=one]: {"page":["drag started: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","drag ended"],"browserSent":["dragstart@three","dragenter@three","dragenter@two","dragover@two","dragenter@one","dragover@one","dragenter@three","dragend@three"]}
```

### A slow press again

One press took 4,948 ms: Resend, press 2, in the first minute of testing after the app started. It was not the press after a refusal this time, and it reached the page once. The others took 0.4 to 0.6 s. With finding 4 this makes both first runs after a start of the PR app, against none in the baseline's one such run. That is too few to say whether the PR causes it.

### Not tested in the rerun

- The baseline, the public sites, the frame and shadow page, the clicks in step 7 and the person in step 8. They were not asked for again.
- The 82d8dff7cf changes to a selected row's place and to choices beyond what the form and the late list cover.
- Sortable lists with rows of unequal height, lists that draw their rows afresh while dragging, and a grip that captures the pointer.

### Changes to the driver and pages

`driver/driver.mjs` gained the steps `sortable`, `sortableEnter` and `grip` and two lane modes; `lanes.html` gained `moved` and `shadow`. The existing modes and steps do the same as before. `sortable.html`, `grip.html` and `driver/control-drag.mjs` are new.

### Every step of the rerun

Made from the call log in the same way as the tables above. All on `82d8dff7cf`.

#### Rerun: Ticking page

09:54:20–09:56:23 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/tick.html | ok | |
| 1 | Resend, press 1 | click `aria-ref=t3-a3056a3c-2-e4` | **refused-not-sent**: “The target now reads "Resend code in 894s", so the click was not sent. Choose again from the page as it is now.” | 460 ms |
| 2 | Resend, press 1 (again, 1) | click `aria-ref=t3-a3056a3c-3-e11` | ok | 441 ms |
| 3 | Resend, press 2 | click `aria-ref=t3-a3056a3c-4-e14` | ok | 4948 ms |
| 4 | Resend, press 3 | click `aria-ref=t3-a3056a3c-5-e17` | ok | 432 ms |
| | screenshot | `shots/pr-82d8dff7cf-01-ticking-tick-resend.jpg` | | |
| | **Result: 4 Resend** | {"completed":true,"refusals":["The target now reads \"Resend code in 894s\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |
| 5 | Like, press 1 | click `aria-ref=t3-a3056a3c-6-e21` | **refused-not-sent**: “The target now reads "Like 23", so the click was not sent. Choose again from the page as it is now.” | 393 ms |
| 6 | Like, press 1 (again, 1) | click `aria-ref=t3-a3056a3c-7-e24` | ok | 420 ms |
| 7 | Like, press 2 | click `aria-ref=t3-a3056a3c-8-e27` | ok | 482 ms |
| 8 | Like, press 3 | click `aria-ref=t3-a3056a3c-9-e30` | ok | 419 ms |
| | screenshot | `shots/pr-82d8dff7cf-02-ticking-tick-like.jpg` | | |
| | **Result: 4 Like** | {"completed":true,"refusals":["The target now reads \"Like 23\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |
| 9 | Skip, press 1 | click `aria-ref=t3-a3056a3c-a-e34` | **refused-not-sent**: “The target now reads "Skip in 630", so the click was not sent. Choose again from the page as it is now.” | 380 ms |
| 10 | Skip, press 1 (again, 1) | click `aria-ref=t3-a3056a3c-b-e37` | ok | 400 ms |
| 11 | Skip, press 2 | click `aria-ref=t3-a3056a3c-c-e40` | ok | 431 ms |
| 12 | Skip, press 3 | click `aria-ref=t3-a3056a3c-d-e43` | ok | 432 ms |
| | screenshot | `shots/pr-82d8dff7cf-03-ticking-tick-skip.jpg` | | |
| | **Result: 4 Skip** | {"completed":true,"refusals":["The target now reads \"Skip in 630\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |
| 13 | Open in the ticking row, press 1 | click `aria-ref=t3-a3056a3c-e-e9` | **refused-not-sent**: “The target now belongs to "updated 103s ago", so the click was not sent. Choose again from the page as it is now.” | 355 ms |
| 14 | Open in the ticking row, press 1 (again, 1) | click `aria-ref=t3-a3056a3c-f-e9` | ok | 398 ms |
| 15 | Open in the ticking row, press 2 | click `aria-ref=t3-a3056a3c-g-e9` | ok | 415 ms |
| 16 | Open in the ticking row, press 3 | click `aria-ref=t3-a3056a3c-h-e9` | ok | 576 ms |
| | screenshot | `shots/pr-82d8dff7cf-04-ticking-tick-open.jpg` | | |
| | **Result: 4 Open in the ticking row** | {"completed":true,"refusals":["The target now belongs to \"updated 103s ago\", so the click was not sent. Choose again from the page as it is now."],"refusalsPerPress":[1,0,0],"clicksThePageSaw":3} | | |

#### Rerun: Drags between lanes

09:56:26–09:59:14 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/lanes.html?mode=plain | ok | |
| 1 | drag Card seven to Done (plain) | drag `aria-ref=t3-a3056a3c-j-f1e6` → `aria-ref=t3-a3056a3c-j-f1e9` | ok | 511 ms |
| | screenshot | `shots/pr-82d8dff7cf-01-drags-drag-plain.jpg` | | |
| | **Result: 5 drag, lanes unchanged, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=plain | ok | |
| 2 | drag Card seven to Done (plain) | drag `aria-ref=t3-a3056a3c-l-f2e6` → `aria-ref=t3-a3056a3c-l-f2e9` | ok | 531 ms |
| | **Result: 5 drag, lanes unchanged, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=plain | ok | |
| 3 | drag Card seven to Done (plain) | drag `aria-ref=t3-a3056a3c-n-f3e6` → `aria-ref=t3-a3056a3c-n-f3e9` | ok | 530 ms |
| | **Result: 5 drag, lanes unchanged, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=redraw | ok | |
| 4 | drag Card seven to Done (redraw) | drag `aria-ref=t3-a3056a3c-p-f4e6` → `aria-ref=t3-a3056a3c-p-f4e9` | ok | 510 ms |
| | screenshot | `shots/pr-82d8dff7cf-02-drags-drag-redraw.jpg` | | |
| | **Result: 5 drag, same lanes redrawn, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=redraw | ok | |
| 5 | drag Card seven to Done (redraw) | drag `aria-ref=t3-a3056a3c-r-f5e6` → `aria-ref=t3-a3056a3c-r-f5e9` | ok | 495 ms |
| | **Result: 5 drag, same lanes redrawn, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=redraw | ok | |
| 6 | drag Card seven to Done (redraw) | drag `aria-ref=t3-a3056a3c-t-f6e6` → `aria-ref=t3-a3056a3c-t-f6e9` | ok | 544 ms |
| | **Result: 5 drag, same lanes redrawn, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"page":["drag started","lanes changed during the drag","Card seven dropped on Done"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=sameid | ok | |
| 7 | drag Card seven to Done (sameid) | drag `aria-ref=t3-a3056a3c-v-f7e6` → `aria-ref=t3-a3056a3c-v-f7e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 626 ms |
| | screenshot | `shots/pr-82d8dff7cf-03-drags-drag-sameid.jpg` | | |
| | **Result: 7 drag, lane becomes another (same id), try 1** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=sameid | ok | |
| 8 | drag Card seven to Done (sameid) | drag `aria-ref=t3-a3056a3c-y-f8e6` → `aria-ref=t3-a3056a3c-y-f8e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 533 ms |
| | **Result: 7 drag, lane becomes another (same id), try 2** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=sameid | ok | |
| 9 | drag Card seven to Done (sameid) | drag `aria-ref=t3-a3056a3c-11-f9e6` → `aria-ref=t3-a3056a3c-11-f9e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 561 ms |
| | **Result: 7 drag, lane becomes another (same id), try 3** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=inplace | ok | |
| 10 | drag Card seven to Done (inplace) | drag `aria-ref=t3-a3056a3c-14-f10e6` → `aria-ref=t3-a3056a3c-14-f10e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 530 ms |
| | screenshot | `shots/pr-82d8dff7cf-04-drags-drag-inplace.jpg` | | |
| | **Result: 7 drag, lane becomes another (in place), try 1** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=inplace | ok | |
| 11 | drag Card seven to Done (inplace) | drag `aria-ref=t3-a3056a3c-17-f11e6` → `aria-ref=t3-a3056a3c-17-f11e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 527 ms |
| | **Result: 7 drag, lane becomes another (in place), try 2** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=inplace | ok | |
| 12 | drag Card seven to Done (inplace) | drag `aria-ref=t3-a3056a3c-1a-f12e6` → `aria-ref=t3-a3056a3c-1a-f12e9` | **refused-part**: “The target now stands for another item ("data-key=trash"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 573 ms |
| | **Result: 7 drag, lane becomes another (in place), try 3** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"data-key=trash\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=swapped | ok | |
| 13 | drag Card seven to Done (swapped) | drag `aria-ref=t3-a3056a3c-1d-f13e6` → `aria-ref=t3-a3056a3c-1d-f13e9` | **refused-part**: “The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 521 ms |
| | screenshot | `shots/pr-82d8dff7cf-05-drags-drag-swapped.jpg` | | |
| | **Result: 7 drag, lanes swap places (ids move), try 1** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"id=lane-doing\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=swapped | ok | |
| 14 | drag Card seven to Done (swapped) | drag `aria-ref=t3-a3056a3c-1g-f14e6` → `aria-ref=t3-a3056a3c-1g-f14e9` | **refused-part**: “The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 578 ms |
| | **Result: 7 drag, lanes swap places (ids move), try 2** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"id=lane-doing\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=swapped | ok | |
| 15 | drag Card seven to Done (swapped) | drag `aria-ref=t3-a3056a3c-1j-f15e6` → `aria-ref=t3-a3056a3c-1j-f15e9` | **refused-part**: “The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 609 ms |
| | **Result: 7 drag, lanes swap places (ids move), try 3** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"id=lane-doing\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=moved | ok | |
| 16 | drag Card seven to Done (moved) | drag `aria-ref=t3-a3056a3c-1m-f16e6` → `aria-ref=t3-a3056a3c-1m-f16e9` | **refused-part**: “The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 563 ms |
| | screenshot | `shots/pr-82d8dff7cf-06-drags-drag-moved.jpg` | | |
| | **Result: 7 drag, the same lanes change places (moved), try 1** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"id=lane-doing\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=moved | ok | |
| 17 | drag Card seven to Done (moved) | drag `aria-ref=t3-a3056a3c-1p-f17e6` → `aria-ref=t3-a3056a3c-1p-f17e9` | **refused-part**: “The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 566 ms |
| | **Result: 7 drag, the same lanes change places (moved), try 2** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"id=lane-doing\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=moved | ok | |
| 18 | drag Card seven to Done (moved) | drag `aria-ref=t3-a3056a3c-1s-f18e6` → `aria-ref=t3-a3056a3c-1s-f18e9` | **refused-part**: “The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 576 ms |
| | **Result: 7 drag, the same lanes change places (moved), try 3** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"id=lane-doing\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=moved&shadow=1 | ok | |
| 19 | drag Card seven to Done (moved&shadow=1) | drag `aria-ref=t3-a3056a3c-1v-f19e6` → `aria-ref=t3-a3056a3c-1v-f19e9` | **refused-part**: “The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 516 ms |
| | screenshot | `shots/pr-82d8dff7cf-07-drags-drag-moved-shadow-1.jpg` | | |
| | **Result: 7 drag, the same lanes change places (moved), in an open shadow root, try 1** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"id=lane-doing\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=moved&shadow=1 | ok | |
| 20 | drag Card seven to Done (moved&shadow=1) | drag `aria-ref=t3-a3056a3c-1y-f20e6` → `aria-ref=t3-a3056a3c-1y-f20e9` | **refused-part**: “The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 575 ms |
| | **Result: 7 drag, the same lanes change places (moved), in an open shadow root, try 2** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"id=lane-doing\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |
| | navigate | http://127.0.0.1:47811/lanes.html?mode=moved&shadow=1 | ok | |
| 21 | drag Card seven to Done (moved&shadow=1) | drag `aria-ref=t3-a3056a3c-21-f21e6` → `aria-ref=t3-a3056a3c-21-f21e9` | **refused-part**: “The target now stands for another item ("id=lane-doing"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing.” | 561 ms |
| | **Result: 7 drag, the same lanes change places (moved), in an open shadow root, try 3** | {"completed":false,"outcome":"refused-part","refusals":["The target now stands for another item (\"id=lane-doing\"), after part of the drag was sent, so the rest was stopped. Check the outcome before continuing."],"refs":true,"page":["drag started","lanes changed during the drag"]} | | |

#### Rerun: Sortable list, rows draggable

09:59:14–10:00:03 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/sortable.html | ok | |
| 1 | drag Row one to Row three | drag `aria-ref=t3-a3056a3c-24-f22e4` → `aria-ref=t3-a3056a3c-24-f22e6` | ok | 517 ms |
| | screenshot | `shots/pr-82d8dff7cf-01-sortable-sortable-one-to-three.jpg` | | |
| | **Result: Sortable list, Row one to Row three, try 1** | {"completed":false,"outcome":"ok","refusals":[],"refs":true,"order":"two,three,one,four","page":["drag started: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html | ok | |
| 2 | drag Row one to Row three | drag `aria-ref=t3-a3056a3c-26-f23e4` → `aria-ref=t3-a3056a3c-26-f23e6` | ok | 593 ms |
| | **Result: Sortable list, Row one to Row three, try 2** | {"completed":false,"outcome":"ok","refusals":[],"refs":true,"order":"two,three,one,four","page":["drag started: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html | ok | |
| 3 | drag Row one to Row three | drag `aria-ref=t3-a3056a3c-28-f24e4` → `aria-ref=t3-a3056a3c-28-f24e6` | ok | 530 ms |
| | **Result: Sortable list, Row one to Row three, try 3** | {"completed":false,"outcome":"ok","refusals":[],"refs":true,"order":"two,three,one,four","page":["drag started: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html | ok | |
| 4 | drag Row three to Row one | drag `aria-ref=t3-a3056a3c-2a-f25e6` → `aria-ref=t3-a3056a3c-2a-f25e4` | ok | 502 ms |
| | screenshot | `shots/pr-82d8dff7cf-02-sortable-sortable-three-to-one.jpg` | | |
| | **Result: Sortable list, Row three to Row one, try 1** | {"completed":false,"outcome":"ok","refusals":[],"refs":true,"order":"three,one,two,four","page":["drag started: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html | ok | |
| 5 | drag Row three to Row one | drag `aria-ref=t3-a3056a3c-2c-f26e6` → `aria-ref=t3-a3056a3c-2c-f26e4` | ok | 531 ms |
| | **Result: Sortable list, Row three to Row one, try 2** | {"completed":false,"outcome":"ok","refusals":[],"refs":true,"order":"three,one,two,four","page":["drag started: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html | ok | |
| 6 | drag Row three to Row one | drag `aria-ref=t3-a3056a3c-2e-f27e6` → `aria-ref=t3-a3056a3c-2e-f27e4` | ok | 522 ms |
| | **Result: Sortable list, Row three to Row one, try 3** | {"completed":false,"outcome":"ok","refusals":[],"refs":true,"order":"three,one,two,four","page":["drag started: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","drag ended"]} | | |

#### Rerun: Sortable list, moved by a grip button

10:00:04–10:00:50 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/grip.html | ok | |
| 1 | drag the grip of row 1 onto row 3 | drag `aria-ref=t3-a3056a3c-2g-f28e5` → `aria-ref=t3-a3056a3c-2g-f28e8` | ok | 521 ms |
| | screenshot | `shots/pr-82d8dff7cf-01-grip-grip-1-to-3.jpg` | | |
| | **Result: Grip list, row 1 to row 3, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"two,three,one,four","page":["picked up: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","released one: two,three,one,four"]} | | |
| | navigate | http://127.0.0.1:47811/grip.html | ok | |
| 2 | drag the grip of row 1 onto row 3 | drag `aria-ref=t3-a3056a3c-2i-f29e5` → `aria-ref=t3-a3056a3c-2i-f29e8` | ok | 544 ms |
| | **Result: Grip list, row 1 to row 3, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"two,three,one,four","page":["picked up: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","released one: two,three,one,four"]} | | |
| | navigate | http://127.0.0.1:47811/grip.html | ok | |
| 3 | drag the grip of row 1 onto row 3 | drag `aria-ref=t3-a3056a3c-2k-f30e5` → `aria-ref=t3-a3056a3c-2k-f30e8` | ok | 548 ms |
| | **Result: Grip list, row 1 to row 3, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"two,three,one,four","page":["picked up: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","released one: two,three,one,four"]} | | |
| | navigate | http://127.0.0.1:47811/grip.html | ok | |
| 4 | drag the grip of row 3 onto row 1 | drag `aria-ref=t3-a3056a3c-2m-f31e9` → `aria-ref=t3-a3056a3c-2m-f31e4` | ok | 591 ms |
| | screenshot | `shots/pr-82d8dff7cf-02-grip-grip-3-to-1.jpg` | | |
| | **Result: Grip list, row 3 to row 1, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"three,one,two,four","page":["picked up: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","released three: three,one,two,four"]} | | |
| | navigate | http://127.0.0.1:47811/grip.html | ok | |
| 5 | drag the grip of row 3 onto row 1 | drag `aria-ref=t3-a3056a3c-2o-f32e9` → `aria-ref=t3-a3056a3c-2o-f32e4` | ok | 500 ms |
| | **Result: Grip list, row 3 to row 1, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"three,one,two,four","page":["picked up: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","released three: three,one,two,four"]} | | |
| | navigate | http://127.0.0.1:47811/grip.html | ok | |
| 6 | drag the grip of row 3 onto row 1 | drag `aria-ref=t3-a3056a3c-2q-f33e9` → `aria-ref=t3-a3056a3c-2q-f33e4` | ok | 498 ms |
| | **Result: Grip list, row 3 to row 1, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"three,one,two,four","page":["picked up: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","released three: three,one,two,four"]} | | |

#### Rerun: Sortable list that also accepts dragenter

10:03:29–10:04:18 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/sortable.html?enter=1 | ok | |
| 1 | drag Row one to Row three | drag `aria-ref=t3-a3056a3c-3g-f41e4` → `aria-ref=t3-a3056a3c-3g-f41e6` | ok | 530 ms |
| | screenshot | `shots/pr-82d8dff7cf-01-sortableEnter-sortable-html-enter-1-one-to-three.jpg` | | |
| | **Result: Sortable list that also accepts dragenter, Row one to Row three, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"two,three,one,four","page":["drag started: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","dropped one: two,three,one,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html?enter=1 | ok | |
| 2 | drag Row one to Row three | drag `aria-ref=t3-a3056a3c-3i-f42e4` → `aria-ref=t3-a3056a3c-3i-f42e6` | ok | 580 ms |
| | **Result: Sortable list that also accepts dragenter, Row one to Row three, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"two,three,one,four","page":["drag started: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","dropped one: two,three,one,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html?enter=1 | ok | |
| 3 | drag Row one to Row three | drag `aria-ref=t3-a3056a3c-3k-f43e4` → `aria-ref=t3-a3056a3c-3k-f43e6` | ok | 527 ms |
| | **Result: Sortable list that also accepts dragenter, Row one to Row three, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"two,three,one,four","page":["drag started: one","moved while dragging: two,one,three,four","moved while dragging: two,three,one,four","dropped one: two,three,one,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html?enter=1 | ok | |
| 4 | drag Row three to Row one | drag `aria-ref=t3-a3056a3c-3m-f44e6` → `aria-ref=t3-a3056a3c-3m-f44e4` | ok | 519 ms |
| | screenshot | `shots/pr-82d8dff7cf-02-sortableEnter-sortable-html-enter-1-three-to-one.jpg` | | |
| | **Result: Sortable list that also accepts dragenter, Row three to Row one, try 1** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"three,one,two,four","page":["drag started: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","dropped three: three,one,two,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html?enter=1 | ok | |
| 5 | drag Row three to Row one | drag `aria-ref=t3-a3056a3c-3o-f45e6` → `aria-ref=t3-a3056a3c-3o-f45e4` | ok | 532 ms |
| | **Result: Sortable list that also accepts dragenter, Row three to Row one, try 2** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"three,one,two,four","page":["drag started: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","dropped three: three,one,two,four","drag ended"]} | | |
| | navigate | http://127.0.0.1:47811/sortable.html?enter=1 | ok | |
| 6 | drag Row three to Row one | drag `aria-ref=t3-a3056a3c-3q-f46e6` → `aria-ref=t3-a3056a3c-3q-f46e4` | ok | 543 ms |
| | **Result: Sortable list that also accepts dragenter, Row three to Row one, try 3** | {"completed":true,"outcome":"ok","refusals":[],"refs":true,"order":"three,one,two,four","page":["drag started: three","moved while dragging: one,three,two,four","moved while dragging: three,one,two,four","dropped three: three,one,two,four","drag ended"]} | | |

#### Rerun: Form and Delete (n)

10:00:50–10:02:53 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/form.html | ok | |
| 1 | type the name | type `aria-ref=t3-a3056a3c-2s-f34e6` text="Test Person" | ok | 260 ms |
| 2 | type the notes | type `aria-ref=t3-a3056a3c-2t-f34e9` text="Two lines\nof notes" | ok | 165 ms |
| 3 | set the date | type `aria-ref=t3-a3056a3c-2u-f34e12` text="2026-01-31" clear=true | ok | 109 ms |
| 4 | set the slider | type `aria-ref=t3-a3056a3c-2v-f34e15` text="70" clear=true | ok | 112 ms |
| 5 | choose a colour | select `aria-ref=t3-a3056a3c-2w-f34e18` values=["Green"] | ok | 114 ms |
| 6 | upload a file | upload `aria-ref=t3-a3056a3c-2x-f34e21` paths=["fixtures\\upload.txt"] | ok | 80 ms |
| 7 | tick I agree | click `aria-ref=t3-a3056a3c-2y-f34e24` | ok | 436 ms |
| 8 | submit | click `aria-ref=t3-a3056a3c-2z-f34e26` | ok | 401 ms |
| | screenshot | `shots/pr-82d8dff7cf-01-form-submitted.jpg` | | |
| | **Result: 5 form** | {"completed":true,"refusals":[],"actions":8,"page":["submitted {\"fullname\":\"Test Person\",\"notes\":\"Two lines\\nof notes\",\"start\":\"2026-01-31\",\"volume\":\"70\",\"colour\":\"g\",\"file\":\"upload.txt\",\"agree\":\"on\"}"]} | | |
| | navigate | http://127.0.0.1:47811/form.html | ok | |
| 9 | tick notes.txt | click `aria-ref=t3-a3056a3c-31-f35e30` | ok | 419 ms |
| 10 | Delete (n) from the same snapshot | click `aria-ref=t3-a3056a3c-31-f35e34` | **refused-not-sent**: “The target now reads "Delete (1)", so the click was not sent. Choose again from the page as it is now.” | 391 ms |
| 11 | Delete (n) from the same snapshot (again, 1) | click `aria-ref=t3-a3056a3c-32-f35e36` | ok | 388 ms |
| | screenshot | `shots/pr-82d8dff7cf-02-form-delete.jpg` | | |
| | **Result: 5 Delete (n), try 1** | {"completed":true,"refusals":["The target now reads \"Delete (1)\", so the click was not sent. Choose again from the page as it is now."],"page":["box changed","Delete (1) pressed"]} | | |
| | navigate | http://127.0.0.1:47811/form.html | ok | |
| 12 | tick notes.txt | click `aria-ref=t3-a3056a3c-34-f36e30` | ok | 416 ms |
| 13 | Delete (n) from the same snapshot | click `aria-ref=t3-a3056a3c-34-f36e34` | **refused-not-sent**: “The target now reads "Delete (1)", so the click was not sent. Choose again from the page as it is now.” | 397 ms |
| 14 | Delete (n) from the same snapshot (again, 1) | click `aria-ref=t3-a3056a3c-35-f36e36` | ok | 382 ms |
| | **Result: 5 Delete (n), try 2** | {"completed":true,"refusals":["The target now reads \"Delete (1)\", so the click was not sent. Choose again from the page as it is now."],"page":["box changed","Delete (1) pressed"]} | | |
| | navigate | http://127.0.0.1:47811/form.html | ok | |
| 15 | tick notes.txt | click `aria-ref=t3-a3056a3c-37-f37e30` | ok | 504 ms |
| 16 | Delete (n) from the same snapshot | click `aria-ref=t3-a3056a3c-37-f37e34` | **refused-not-sent**: “The target now reads "Delete (1)", so the click was not sent. Choose again from the page as it is now.” | 377 ms |
| 17 | Delete (n) from the same snapshot (again, 1) | click `aria-ref=t3-a3056a3c-38-f37e36` | ok | 405 ms |
| | **Result: 5 Delete (n), try 3** | {"completed":true,"refusals":["The target now reads \"Delete (1)\", so the click was not sent. Choose again from the page as it is now."],"page":["box changed","Delete (1) pressed"]} | | |

#### Rerun: List that loads while disabled

10:02:53–10:03:26 UTC

| # | Done | Call | Reply | Time |
|---|---|---|---|---|
| | open | http://127.0.0.1:47811/late.html | ok | |
| 1 | choose Oslo while the list is loading and disabled | select `aria-ref=t3-a3056a3c-3a-f38e5` values=["Oslo"] | ok | 2273 ms |
| | screenshot | `shots/pr-82d8dff7cf-01-late-late.jpg` | | |
| | **Result: 5 late select, try 1** | {"completed":true,"refusals":[],"value":"osl","page":["options arrived, still disabled","enabled","chose osl"]} | | |
| | navigate | http://127.0.0.1:47811/late.html | ok | |
| 2 | choose Oslo while the list is loading and disabled | select `aria-ref=t3-a3056a3c-3c-f39e5` values=["Oslo"] | ok | 3334 ms |
| | **Result: 5 late select, try 2** | {"completed":true,"refusals":[],"value":"osl","page":["options arrived, still disabled","enabled","chose osl"]} | | |
| | navigate | http://127.0.0.1:47811/late.html | ok | |
| 3 | choose Oslo while the list is loading and disabled | select `aria-ref=t3-a3056a3c-3e-f40e5` values=["Oslo"] | ok | 2831 ms |
| | **Result: 5 late select, try 3** | {"completed":true,"refusals":[],"value":"osl","page":["options arrived, still disabled","enabled","chose osl"]} | | |

## Fresh starts: main against the PR, two series

Why some presses in the first minutes after an app start take over a second, and whether the PR causes it. 25 December 2026, one Windows 11 PC.

| | First series | Second series |
|---|---|---|
| Main | `70717f682bee79bc4ea0ce7c055cef51522152ee` | the same |
| PR | `82d8dff7cff68346a8cb856bfe383cbf779a04f0` | `ddf5b791898e28693da2f5d274c2ae30cf47db56` |
| Builds | temporary timing code in both | unmodified, checked clean before every start |
| Times come from | the driver, and timing lines in the server and desktop process | the driver only; causes from the app's own trace |
| Page opened | once the window showed the thread, about 40 to 105 s after the server process started | once the window showed the thread, and never before 60 s after the server first answered |
| Data | [`timing/`](timing/README.md) | [`second-comparison/`](second-comparison/) |

Both: app fully stopped, new state folder, app started, local ticking page first, all 12 presses, PR and main alternately, one app at a time.
Local pages and a local test agent only. No model, sign-in, real site or account.

### Result

- **No press was lost or doubled.** In all 32 counted starts, 384 presses went through and the page received 384 clicks. In the second series each press was also matched to its own click, and no refused call reached the page.
- **Every call over one second overlapped a server stall or a delay consistent with a Git host lookup.** Both occur on main. The first series measured the stalls directly. In the second we inferred most of them from gaps in the app trace during runtime installation. The Windows tester also saw an 11-second stall in the app log during the longest call. The original three slow presses had no traces.
- **Successful presses took about 50 ms longer on the PR.** The medians were 376 ms on main and 430 ms on the PR in the first series, then 367 ms and 415 ms in the second. These figures include slow presses and exclude refused attempts. The [first timing report](timing/README.md) also compares calls outside stalls, including refusals, and found medians of 374 ms and 422 ms.
- The PR refused the first press of each row once, in every start, because the label had ticked; the next try went through. Main refused none.

### Side by side

Times in ms. Bold is over 1 s. Brackets are refused calls. A row holds the starts made at about the same point of each series.

| | First series, main `70717f682b` | First series, PR `82d8dff7cf` | Second series, main `70717f682b` | Second series, PR `ddf5b79189` |
|---|---|---|---|---|
| 1 | main-03: 494 **2768** 370 373 387 479 364 385 369 350 365 364 | pr-02: (469) 452 439 455 (391) 384 518 399 (412) 415 404 383 (353) 410 449 451 | main-01: 475 368 384 366 364 348 367 346 346 432 348 328 | pr-01: (441) 443 400 439 (372) 425 397 514 (433) 395 431 382 (369) 384 399 397 |
| 2 | main-04: 447 384 367 367 366 348 348 378 452 335 347 345 | pr-03: (480) **1649** 451 442 (391) 421 432 388 (428) 506 401 384 (521) 374 407 435 | main-02: 392 433 352 366 382 349 366 364 349 361 430 367 | pr-03: (**2875**) 412 419 402 (381) **1409** 383 384 (393) 434 416 396 (384) 411 546 364 |
| 3 | main-05: 407 **1405** 374 385 369 365 384 363 351 348 379 447 | pr-04: (467) 430 433 457 (394) 384 430 463 (408) 434 400 384 (390) 399 402 434 | main-03: **4084** 368 383 **1385** 379 362 365 362 370 353 365 462 | pr-04: (231) **1496** 420 419 (463) 389 392 401 (353) 419 409 490 (376) 399 431 384 |
| 4 | main-06: 393 **1375** 395 383 382 362 412 349 362 368 345 482 | pr-05: (**7115**) 502 420 441 (416) 435 485 418 (412) 437 404 432 (386) 419 438 496 | main-04: **2426** 408 368 368 419 351 348 371 363 448 348 364 | pr-05: (442) 471 **10368** 455 (407) 406 446 415 (385) 423 398 400 (385) 403 399 417 |
| 5 | main-07: 397 352 404 **1920** 752 349 348 **1188** 354 375 429 348 | pr-06: (522) 430 422 448 (387) 441 386 416 (379) 410 439 417 (412) 451 418 398 | main-05: **2194** 379 794 432 **1364** 364 350 346 404 348 349 366 | pr-06: (**2860**) **1306** 418 **1420** (471) 402 400 414 (388) 417 397 445 (459) 419 381 392 |
| 6 | main-08: 422 356 417 453 363 380 334 **2867** 347 349 347 **1362** | pr-07: (432) 464 509 436 (679) 539 418 423 (372) 435 400 440 (387) 385 532 396 | main-06: 410 366 383 356 364 368 348 444 350 349 367 371 | pr-07: (437) **2801** 437 406 (397) 403 418 383 (377) 418 402 499 (387) 418 415 398 |
| 7 | main-09: **1452** 367 396 364 367 364 381 364 380 382 382 429 | pr-08: (466) 462 439 425 (**1690**) 510 401 460 (396) 419 402 418 (359) 401 500 399 | main-07: **2464** 369 348 **1385** 347 346 352 346 350 349 386 367 | pr-08: (**3212**) 429 419 **1438** (394) 391 432 399 (344) 439 404 524 (453) 401 381 433 |
| 8 | main-10: 416 399 381 430 415 367 **1350** 376 367 366 364 332 | pr-09: (463) 455 406 447 (412) 437 486 422 (402) 402 416 452 (389) 390 401 501 | main-08: 412 402 365 358 350 399 398 365 368 433 367 365 | pr-09: (448) 429 415 420 (393) 434 402 414 (383) 450 391 401 (379) 419 399 397 |

| | First, main | First, PR | Second, main | Second, PR |
|---|---|---|---|---|
| Valid starts | 8 | 8 | 8 | 8 |
| Presses that went through | 96 | 96 | 96 | 96 |
| Clicks the page received | 96 | 96 | 96 | 96 |
| Refused calls | 0 | 32 | 0 | 32 |
| Other errors, or a control not found | 0 | 0 | 0 | 0 |
| Median press that went through, ms | 376 | 430 | 367 | 415 |
| Median refused call, ms | - | 412 | - | 393 |
| Presses over 1 s that went through | 9 | 1 | 7 | 7 |
| Refused calls over 1 s | 0 | 2 | 0 | 3 |
| Starts with any call over 1 s | 7 | 3 | 4 | 6 |
| Highest, ms | 2867 | 7115 | 4084 | 10368 |

The number of slow starts is not a measure of either build. It depends on whether a press lands in the install, and the two series swap order: 7 against 3 in the first, 4 against 6 in the second.
The PR also makes one extra call per ticking control because of the initial refusal. In the second series 14 PR calls and 11 main calls began before the install had ended, and 7 and 4 of them were slow.

### First series: every slow call

| Press | Total ms | What took the time |
|---|---|---|
| main-03, Resend 2 | 2,768 | 2,320 before the handler (server stalled 2,266), then a normal press |
| main-05, Resend 2 | 1,405 | 1,042 before the handler: Git host lookup, limit reached (1,014). No stall |
| main-06, Resend 2 | 1,375 | 1,029 before the handler: same lookup, limit reached (1,014). No stall |
| main-07, Like 1 | 1,920 | 1,565 before the handler (server stalled 1,548) |
| main-07, Skip 2 | 1,188 | 824 before the handler: same lookup, answered after 808. No stall |
| main-08, Skip 2 | 2,867 | Two stalls inside the press: 1,341 in `onDownloadLink` (limit hit, answer 26 ms later), 1,202 in the pointer step |
| main-08, Open 3 | 1,362 | 1,008 before the handler: same lookup, limit reached (999). No stall |
| main-09, Resend 1 | 1,452 | Same lookup, limit reached (1,013). No stall |
| main-10, Skip 1 | 1,350 | Same lookup, limit reached (1,000). No stall |
| pr-03, Resend 1, second try | 1,649 | 1,251 before the handler (server stalled 1,156) |
| pr-05, Resend 1, refused | 7,115 | 3,736 before the handler (tail of a 10,226 stall), then 1,325 in scrolling and 1,347 in measuring the target, both stalls |
| pr-08, Like 1, refused | 1,690 | 1,245 stall in one `page.answered` call (limit hit, answer 6 ms later), then a normal refusal |

Outside these waits the parts of a press took their normal time, the pointer step (about 0.2 s) included. The page and the desktop process had no gap over 200 ms. There was no page or app reload in any start.

Two further starts of each build, not counted, checked the cause. With process starts timed, the three stalls matched three blocking starts of the newly installed `scient-agent.exe`. Started again on the same state, with the runtime already installed, neither build had a press over 1 s.

### Second series: every slow call

"Rest" is what remains after the stretches with nothing in the server's trace and the request authentication: a normal press takes about 0.3 to 0.5 s.

| Call over 1000 ms | Total ms | Before the tool call began, ms | Request authentication, ms | Stretches with nothing in the server's trace, ms into the call | Runtime install | Rest, ms |
|---|---|---|---|---|---|---|
| main-03, Resend, press 1, at 71.3 s | 4084 | 1267 | 0 | 0-1266, 1395-2655, 2699-3974 | running | 283 |
| main-03, Like, press 1, at 96.7 s | 1385 | 1026 | 1013 | 17-1025 | ended 12 s before | 372 |
| main-04, Resend, press 1, at 72.3 s | 2426 | 1963 | 102 | 0-1860 | running | 464 |
| main-05, Resend, press 1, at 73.4 s | 2194 | 556 | 0 | 0-554, 639-1866 | running | 412 |
| main-05, Like, press 2, at 104.0 s | 1364 | 1007 | 999 | none | ended 25 s before | 365 |
| main-07, Resend, press 1, at 73.0 s | 2464 | 818 | 0 | 0-816, 899-2123 | running | 424 |
| main-07, Like, press 1, at 100.3 s | 1385 | 1022 | 1003 | 26-1020 | ended 15 s before | 382 |
| pr-03, Resend, press 1, refused, at 72.5 s | 2875 | 19 | 0 | 144-1421, 1482-2755 | running | 306 |
| pr-03, Like, press 1 (again, 1), at 108.1 s | 1409 | 1019 | 1013 | none | ended 26 s before | 396 |
| pr-04, Resend, press 1 (again, 1), at 82.7 s | 1496 | 1046 | 92 | 0-952 | running | 452 |
| pr-05, Resend, press 2, at 90.3 s | 10368 | 7103 | 211 | 0-4500, 4813-6787, 7114-8367, 8789-9921 | running | 1298 |
| pr-06, Resend, press 1, refused, at 72.2 s | 2860 | 1 | 0 | 85-2470 | running | 466 |
| pr-06, Resend, press 1 (again, 1), at 80.7 s | 1306 | 848 | 1 | 0-846 | running | 459 |
| pr-06, Resend, press 3, at 96.8 s | 1420 | 1012 | 1014 | 4-1012 | ended 10 s before | 408 |
| pr-07, Resend, press 1 (again, 1), at 77.4 s | 2801 | 2344 | 1402 | 0-941, 954-2343 | running | 458 |
| pr-08, Resend, press 1, refused, at 73.9 s | 3212 | 335 | 1 | 0-333, 463-1735, 1778-3082 | running | 298 |
| pr-08, Resend, press 3, at 96.9 s | 1438 | 1016 | 1014 | none | ended 14 s before | 424 |
| warm-pr, Resend, press 1 (again, 1), at 91.5 s | 1430 | 1008 | 1005 | 10-1007 | ended 7 s before | 425 |

- The delay consistent with the Git host lookup (about 1,000 ms in request authentication, usually after the install) occurred in three of eight starts on each build. main-03, 05, 07 and pr-03, 06, 08.
- The highest, pr-05's 10,368 ms: the app's own stall log has a stall of 10,999 ms ending in this call. The window then connected again, which is part of the 1,298 ms rest. The press arrived once. The first series had stalls of 8,597 and 8,587 ms on main and 10,226 ms on the PR.
- Other slow calls in counted starts: a snapshot of 1,272 ms in main-08; in pr-09 a page opening of 11,502 ms and a snapshot of 4,761 ms. All three lie over silent stretches of the trace. The two in pr-09 fell in the install; the one in main-08 came 5 s after it ended.

### Unit test of the new head

`apps/server/src/scient/browser/TargetIdentity.test.ts` on Windows:

| Code | Result |
|---|---|
| `ddf5b79189` | 25 passed |
| `82d8dff7cf` code (`TargetIdentity.ts`, `ServerBrowserPage.ts`) with the new test file | 24 passed, 1 failed: "shares one second across unanswered checks and still reports changes when the page resumes". Expected `sent`, received `Click dispatch is unknown. Check the page before retrying. After the timeout, 1 element matched.` |

The new head was restored and checked clean before the second series. Full output: `second-comparison/tests/`.

### Limits

- In the second series a stall is inferred from silence in the app's trace. The app logs only stalls of 2 s or more itself. It is the same pattern the first series measured directly.
- The second series cannot show whether an identity check reached its 1 s limit, so it does not test the new head's fix. The unit test does. In the first series that limit was reached twice, once per build, both inside a stall.
- The opening time was not fully fixed. This PC's disk was often saturated and in 7 of 16 counted starts the window was not ready at 60 s, and the page opened 66 to 117 s after the server answered.
- Eight starts per build show whether something happens, not how often. A small difference in frequency would not show.
- One PC, Windows only, tab in the app's hidden host.
- **Void starts, replaced:** pr-01, main-01 and main-02 in the first series; pr-02 in the second. No press was made in them. The app window had not yet connected its tabs, so the server opened the page in its own downloaded browser. The code that decides this is the same in both builds.
- The first start of each build after a change is excluded from the totals (`warm-pr`: one lookup wait, 1,430 ms; `warm-main`: none).

## Reporting limit on `ddf5b791898`

If several checks go unanswered and use up the shared second, the action stops waiting for the page’s final report. If the page recovers and its guard blocks the input, the agent can be told the action succeeded even though nothing happened. In that case the wrong item receives no input. The guard’s listeners expire on their own if cleanup never reaches them.
