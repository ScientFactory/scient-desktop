# Link previews

Hover over a web link in a chat, or move to it with the keyboard, to see a small card about the page:
its title, a short description and often a picture. Papers, chapters and books show their journal or
book, authors and year, and **Save to Library** when the thread's project can be changed. A YouTube
card has a play button that opens the video beside the chat.

Saving keeps the paper's details, not its PDF, and adds the paper to the thread's project. If the
folder is not a [Scient project](projects.md#optional-scient-project-setup) yet, saving sets it up
first. A paper that is only in your personal Library shows **Add to project** instead; one the
project already uses shows **In Library** and opens there. In a thread without a project, papers go
to your personal Library only.

Pull requests and issues of your own projects keep their own cards.

## When there is no card

Some sites refuse automated readers, and some pages answer slowly. The card then shows only where the
link goes. A slow page usually has its details the next time you hover.

When the address itself names a paper, you can still use **Save to Library** there: Scient looks the
paper up as it saves, and tells you if it cannot find it. Semantic Scholar links usually need your
own Semantic Scholar key in **Settings → Accounts & secrets**. IEEE Xplore, ResearchGate and
OpenReview tell Scient nothing about a paper, so their links have no such button. Neither does a
project on a computer whose Scient is older than yours, until that computer is updated.

## What is sent

Nothing is requested until you hover. The server Scient runs on then asks the site, or a public
service such as Crossref, PubMed, Wikipedia or YouTube, for the page's details. The request carries
no cookies or sign-ins, but the site can see that the page was looked up. Scient does not look up
local addresses, sign-in and invitation links, or most links with extra data after a `?`.

Details stay in memory for 10 minutes to an hour and are not saved.

Turn this off with **Settings → Browser → Link previews**. Hovering then shows only the address.
