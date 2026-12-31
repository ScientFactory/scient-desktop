# Product usage data

Scient collects data about how the app is used, so we can understand what works
and make it better. It never includes your prompts, responses, files, research or
credentials.

Usage data goes to Scient's own service, not to T3. Development builds do not send
it.

## What is collected

- When you dictate, Scient reports recording length ranges, a quiet or clipping
  warning, the language setting, engine and model size category, processing times
  and errors. It also reports whether text reached the draft, how much you edited
  the dictated parts, whether you tried again and whether a send was accepted.
  These analytics exclude audio, transcripts, vocabulary and individual keystrokes.
- To understand performance, Scient reports processor and memory ranges, free
  memory and CPU load categories, app memory use, database size, file access
  time, delays, connection interruptions and which steps took time. It distinguishes
  the device running the interface from a linked computer doing the work.
  Run counts help check whether usage reports arrived.

- Which features and Settings pages you use, and whether they work. This
  includes Scient's own features, whether you use them or an agent does: Compute
  and the language you run, notebooks, LaTeX, Overleaf sync, the Library, papers,
  Accounts, extensions, skills, exports and the thread queue.
- Which providers and models you use at each step, when they change, how long
  turns take and how they end. This includes the reasoning setting you chose
  and the level the provider confirms when available. Scient collects no
  reasoning text through these measurements.
- Which turns belong to the same conversation and which conversation a fork
  came from. Scient uses a code specific to this installation that stays the
  same when you reopen the app. It lets the team see whether a later turn
  worked in the original conversation or in a fork. The code contains no
  conversation title, messages or local conversation ID.
- Whether a fork became ready or had trouble starting, and roughly where it
  branched. How full the context was, in ranges, whether the conversation hit
  a limit, what triggered compaction and whether it finished. When context
  moves between conversations or providers, Scient records how it was handed
  over and whether delivery was recorded. These measurements exclude the
  history and summary themselves.
- Token counts reported by your providers, with how many model requests a turn
  made, how long they took and the provider's cost estimate. Missing counts stay
  unknown.
- For each message you send, its length and counts of signs of frustration, such
  as all-caps sentences, swearing or "no, that's not what I asked". Only the
  counts are sent, never the message.
- Whether a turn was started by you, an agent or a schedule.
- When Scient installs or updates an agent: whether you or Scient started it,
  which try it was, whether the download continued an earlier one (in size
  ranges) and which of the two download sources served it. When you first pick
  Scient Agent: whether it was ready, still downloading (in quarters), failed or
  not started.
- Which agent tools run, how long they take and whether they succeed.
- For Scient's built-in browser, used by you or an agent: the name of each site
  a page loads from (for example `accounts.google.com`, never the rest of the
  address), whether it loaded, how long it took and the browser's error code
  when it did not; how long each tab stayed open and, in ranges, how long each
  site was on your screen; whether you or an agent opened a tab, whether you
  took over an agent's tab, and whether a Scient feature such as paper fetching
  opened it; which sites asked that feature for a sign-in, showed a bot check
  or offered the paper for sale; and whether downloads finished, with their
  size in ranges. For an agent's turn: how many browser actions of each kind it
  took on each site, how long they took (also in ranges), which failed, why,
  and whether it got past them. Never page contents, titles, file names,
  screenshots or what you type.
- For your sign-ins and keys (agent accounts, connectors, website and university
  sign-ins, API keys, Source Control and dictation): when one stops working, what
  noticed it and why (for example expired, or a code needed); when it works again
  and how long that took; how long ago it last signed in, in ranges such as 1–7
  days; whether Scient signed you in again by itself and how (for example with a
  code from your email); which button you used to fix it; Needs you requests and
  how they ended; scheduled tasks' sign-in checks and whether a task that waited
  for a sign-in ran once it was back; sign-ins sent to your other
  computers; and, once a day, how many of each kind still work. Events about a
  website name its site (for example `idp.cc.huji.ac.il`), never the rest of the
  address, your username, password or the page. A connector is named by its
  public catalog name and its service's site; an agent, key or forge by its kind.
  Here and in the browser, a numeric address is reported only as "ip", and a
  local or private one, or a name with no public ending such as `server.corp`,
  only as "local".
- When something fails, whether the cause was Scient, the code or document being
  run, a missing package or program, or a network service. Never the error
  message.
- When an agent's turn or a delegated task fails, the kind of failure from a
  fixed list (for example an expired sign-in, a usage limit, a conversation too
  long for the model, or a provider that was briefly unavailable), the
  provider's HTTP status code, and how many times the provider retried. Never
  the provider's error text.
- Which kinds of programs agents run in their own terminal, such as Python, R,
  LaTeX or Stata, and how many fail. Only the kind, never the command.
- For your own skills: where each one came from (a file, folder, zip, pasted
  text, a web address or another app), how many were found and added, whether
  you or an agent made the change, and why a step failed. The names of Scient's
  built-in skills that agents load. If you add a skill from a public code host
  such as GitHub or Hugging Face, its address, so we can see which shared skills
  people use. Never the names or contents of your skills.
- For connectors you or an agent make or fix: whether a step (copy, check, save,
  Undo, export) worked and how long it took, whether it was a new connector, a
  fix or your own copy of someone else's, how many tools it has and how many
  settings it still needs, and whether a website sign-in it uses was renewed by
  Scient, needed you, or failed. When an agent lists, adds, turns on or off,
  restarts or signs in a connector: whether it worked, how long it took, what
  kind of thing it was added from (a Discover entry, an address or a file), its
  status, and how many connectors and tools there were. Never the connector's
  name, folder, site, address, search words or what its tools return, apart
  from the public name and site its sign-in events carry.
- Whether Scient ran into one of a few known problems: macOS stopped finding
  internet addresses (and for how long), Scient kept your processor busy while no
  agent was working (how busy and for how long), or it had to move misplaced
  window buttons. Never which addresses or programs were involved.
- Whether Word, PowerPoint and Excel editing are each switched on in Settings →
  Labs, also when you never open such a file.
- For Word, PowerPoint and Excel files you open in Scient: whether the file opened and
  how long that took, and how long it was on your screen. When you edit: which
  actions you use from a fixed list (for example bold, comment, add slide,
  enter a formula, undo), how often, and whether you used the toolbar, a menu or the keyboard;
  how long saving takes and how quickly typing shows; what failed or was
  refused and why, from a fixed list (for example "the file changed
  meanwhile"); and whether you then turned to the reader, another program or a
  copy. About the file itself: its size in ranges, how many pages, slides or
  sheets it has in ranges, and whether it holds certain things, such as
  comments, tracked changes, charts, pivot tables, macros or right-to-left text.
  Never what the file says, what you type, your cells, values or formulas, or
  the names of files, folders, sheets, styles or authors.
- How many threads and projects you have. Only the numbers, never their names.
- Your app version, operating system, device type and how you connected.
- A random identifier for this installation. When available, it also links [feedback](./feedback.md)
  you send to the usage data and account emails for this installation.
- With account analytics activated, the email supplied by a provider sign-in,
  its reported plan when available, and the model services connected in Scient
  Agent. Browser-profile emails and saved website logins are excluded.
- A hashed operating-system machine ID, to associate installations on the same
  computer. Shared devices and shared accounts do not prove one individual.
- The optional work, field and role answers you save in **Settings → General → Your work**.
- With account analytics activated, the gateway records the upload IP address,
  approximate country, region, city, time zone and network. Shared-IP download
  matches are tentative associations.

The Scient team may review site names and other usage per person, linked to
your sign-in email, including with AI tools, to improve Scient.

## What is never collected

Prompts, responses, file contents, file names and paths, URLs (other than the
public skill addresses and the site names above), research results, passwords, API keys, access
tokens, your skills' contents and raw provider events. Email is accepted
only on the dedicated provider-account observation; ordinary usage events
continue to reject email, paths and links. The Usage
page's wider local history stays on your computer.

## Turning it off

There is no setting for this in the app. To stop sending usage data, set
`SCIENT_ANALYTICS_ENABLED=false` or `DO_NOT_TRACK=1` in the environment Scient
is launched with. `DO_NOT_TRACK=1` wins over `SCIENT_ANALYTICS_ENABLED=true`.
Scient reads both only when it starts: a value set afterwards, or one that only
your shell profile (for example `~/.zshrc`) sets while you open Scient from the
Dock, Finder or Start menu, is not guaranteed to apply to that launch.

On a CI runner a packaged desktop build sends usage data only if you launch it
with `SCIENT_ANALYTICS_ENABLED=true` and leave Do Not Track off.

An administrator can turn it off for every user on a machine with a
[managed policy](./managed-policy.md#other-capabilities).

## Storage and retention

Usage data is stored in Scient's Cloudflare database. Until 17 November 2026 ordinary
usage events were also copied to PostHog; nothing is sent there now. Usage history is kept while an installation remains active, then expires two years
after its last activity; diagnostics expire after 60 days. Daily totals without
installation or account identifiers are kept permanently. A token-authenticated
gateway deletion request removes the installation's records and observations;
it does not authorize deleting other installations that share an account or IP.

The additional collection is disabled at the gateway until the updated privacy
notice is published and activation is recorded. A code merge does not activate
collection or release a new desktop version.
