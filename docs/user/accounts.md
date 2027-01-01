# Accounts & secrets

**Settings → Accounts & secrets** holds what agents need to get past a login: website and
university sign-ins, API keys, databases, command-line logins and browser profiles. Choose the
computer whose accounts you are editing at the top.

Search by name, website, username, database host, secret identifier or the feature that uses
a key. Search also finds apps and connected GitHub accounts. Browser profiles are listed
separately. Search stays on this device and skips secret values and notes. Open **Saved passwords**
or **API keys** to see the matches. Clearing the search in either list shows all its entries.

## Personal details

On desktop, open **Settings → Accounts & secrets → Personal details**. Select **Add detail** and choose a type. Save an email, phone number, address or any other detail once. Give it a short label and an optional note describing when to use it.

- Choose **By type** to see all your emails, phone numbers or IDs together, including those without a profile.
- Choose **By profile** to see what belongs together. A phone number can belong to Personal and University. Inside University you can give one email the role Research and another Teaching. Choose **Unassigned** for details that stand alone.
- Select a profile and choose **Add detail** to link an existing item or save a new one. To start a profile, add or edit a detail and choose **Add to profile**. You can also link a browser profile separately to help with website suggestions.
- Editing a value updates every profile that uses it. Removing a role keeps the detail under the parent profile. Removing a profile leaves the original detail and its access settings intact. Deleting a detail removes it from all profiles.

Choose **Custom text** for a sign-off or reference. Use **Private note**, **ID number** or **Signature image** for items that agents cannot look up. Scient stores a resized PNG for a signature. Choose **Show** to see it or save a copy. Keep passwords in Accounts and link the sign-in to the detail if useful.

Details start private on this computer. Under **Agent access**, choose the projects whose agents can read an ordinary detail. They can read the value, label, profile names, roles, use note and links available to them. This includes scheduled tasks and subagents in those projects. Editing a shared note or adding a profile changes what these agents can see. A note helps an agent choose. Use access settings to enforce a restriction. Removing access stops future lookups. It cannot recall earlier answers or chat history.

### Check connections and outstanding requests

Open **Used by** in Accounts to see known connections on this computer. Search for a project or account to find linked details, task sign-ins, keys and browser preferences. Open the relevant item to make a change. A running program may need restarting. A file or another device may retain a copy.

**Needs you** brings together pending requests, including Library sign-in. Where available, open a waiting task from the request. **Connections to review** lists repairs separately. A Google check applies to the addresses in that browser profile. A failed check cannot tell you whether the account is signed out.

### Fill a form in the Scient browser

1. In a regular profile on this computer, click an empty field on an HTTPS page or use Tab to reach it. The list opens near the field. Type normally or press Escape to dismiss it.
2. Check the site and the reason beside the suggestion. For instance, a field labelled “Invoice email” can bring a detail marked “Billing” to the top. A generic email field may use the form heading, your linked sign-in or browser profile instead. If several choices fit, pick the one you want.
3. Select a detail to fill this field. The site can read the answer immediately. Check the form before submitting it yourself.

Select **Remember for this field and profile** to remember a manual choice for the site, browser profile, project, field and form section. It still takes a click. The option is hidden for indistinguishable repeated fields. It does not choose an agent's answer. If an older choice no longer matches, choose it again. You can clear a detail's choices with **Forget remembered fields**.

For **ID number** or **Signature image**, review the destination, field and masked ID or marked thumbnail, then choose **Fill once** or **Attach once**. Cancel leaves the field alone. Each use needs approval. Tab to a visible signature upload that accepts PNG to avoid opening the system file chooser. This attaches an image. It cannot draw on a canvas or sign a PDF. Complete the form yourself after filling a detail that isn't shared with this project. Agent access to the tab stops until you close it.

Use **Custom text** with the exact field label for a city, first name, postal code or another separate component. Scient won't guess how to split a full name or address. Suggestions are limited to supported fields in the main page. Incognito, recorded tabs, embedded frames, sign-in forms and fields with existing values may have no suggestions. If the page changes or rejects the value, check the field before trying again.

You can ask an agent to use your shared details for a form and leave it open for review. The agent can suggest only details shared with this project. It should ask you when several fit. If you need an ID or a signature, select the field in the browser yourself to approve it.

## Keys and passwords

For a value you need in a script, choose **+ → Add an account… → Secret**. Give it a name and enter
the value in **Secret value**. The optional identifier and note appear in account information,
so keep sensitive text in the value field. Choose **Agent access** before saving. With the
default **Allowed**, an agent can request a private file containing the value as `SCIENT_SECRET`.
Choose **Ask me** for approval or **Off** to prevent agent use. The same store picker lets you
link an existing value or choose where to save a copy. Each secret has its own file. If you
load multiple files into one shell, save the first value under another name before loading
the next one.

**Add account** saves a key or password in Scient's encrypted store, a system keychain or
1Password (connect it under Password stores first), or in several at once. Password stores also
opens the [Secrets](secrets.md) page, where settings read references from a secret provider.
**Remove** acts at once; the note it shows has **Undo** and names what used the key, and
**Removed** at the top of Accounts keeps **Undo** for an hour. A university's rows come back together.
Removing an account leaves its keychain and 1Password copies in place. Passwords also come in from
a password export or a browser import. An import adds to a saved login and never takes anything
away: its two-factor code, other sites and university stay, and a different password replaces
an earlier import only when both password change dates are known and the new one is later.
A refresh leaves corrections made in Scient, working passwords and university shares alone.
Under **Browser profiles**, turn off **Include passwords on refresh** to skip password updates.
Refreshing does not send changes back to your browser.

**Saved passwords** lists one row per login: one username on one site, with the profiles it is
saved in and when it last worked. Click a login to open it in place: its username, password with
**Show** and **Copy**, sites, profiles and whether it worked or was refused, with **Edit** and
**Remove**. **N copies** shows each profile's copy. Usernames like `CC\corcosy` and `cc\corcosy`
are one login. A login saved with and without its domain (`yaacovc`, `cc\yaacovc`) is marked
**Possible duplicate** beside the other, with **Remove**; Scient never merges them.

In a browser tab, the key in the address bar lists the site's logins, the one that last worked
first, each with **Fill** and a menu: **Show password**, **Copy password**, **Edit** and
**Remove**. **Edit in Accounts** opens Saved passwords at that site. When you sign in with a new
password for a saved login and it works, Scient updates the login and its copies by itself and
says **Password updated**, with **Undo**. Another username that works where a saved one was
refused is saved as its own login. A new password saved in
Edit, from the save offer or by an agent reaches every copy; a copy linked to a keychain or
1Password keeps its link. Each copy keeps the password it replaced: Edit shows it as **Previous
password**, and **Show** and **Copy** work for both, on any device. Each use is in the row's
Activity. A login you remove stays removed when a browser profile is refreshed; importing it again
brings it back.

The eye appears while you type into an empty password box and hides when you leave the box.
It does not appear for an autofilled password. For a saved password, use **Show password** in the
key's menu when available, or in **Settings → Accounts & secrets → Saved passwords**.

When an agent needs a key you haven't saved, it asks in a private card and keeps your answer here.
A key you give an agent in the chat is kept as it is, with no card. Each one is a new key, even for
a service you already have one for; an agent replaces a key only when it names the one to replace.
The agent gives you a link to the key it kept.
A key a service refuses shows **Key refused**. A code you give an agent once, such as a 2FA or
pairing code, goes to that agent only and isn't kept.

**API keys** is one row on the page and lists every key, one row each: the keys saved here, the
secret variables in agents' settings, Custom models keys, and secrets found in `.env` files and
shell profiles. Each row says what uses it, such as Codex or Custom models. A key that is only in
an agent's settings or a file says **Only in …**; **Keep in Accounts** saves it here, and an agent's
variable then follows it, so changing the key here changes it everywhere it is used. A file stays
as it is. Custom models already keep their keys in Accounts' encrypted store. Removing an agent
keeps the keys you typed into its settings here, and adding that kind of agent again offers them
back.

A key's row names each place that uses it: Custom models, Voice, [text generators](text-generation.md),
connectors, agent variables and the Library, and a file such as `.env` that has its own copy. A
failed use can appear in **Needs you** with **Review key**. Check permissions and service
settings for that use. Success elsewhere leaves the reminder in place. **Replace key** means
the service specifically reported an invalid, revoked or expired key. A successful use of that
same key clears this warning. For a one-time request the agent sees permission and settings
problems in the response. Connectors have their
own repair action. On your phone, **Replace key** accepts a new value privately for a key
held only in Scient. If the key changed elsewhere, the phone leaves that newer version alone.
Use Accounts on the computer for linked stores or copies. These reminders leave the rest of your task running. In the key's editor each use is a link to that
connector, agent, connection or engine. A link to Accounts from those places opens that key.
Every place that picks a key uses the same picker, which shows the keys that fit it, with their
last four characters, projects and state, and one entry for keys saved twice with the same value.
A key saved for a host, such as `api.openai.com`, serves that host's `https://` address in
Custom models, Voice and text generators. A key marked **Only for** a service belongs to that
one connector or text generator: it was typed there before Accounts held keys, and agents
can't see or use it. Keys added from Voice before are listed like any key, **Off** for agents.

Research keys also serve the [Library](sources.md) and paper downloads. With an **OpenAlex**,
**Google Books**, **NCBI / PubMed** or **Semantic Scholar** key saved, Scient's own lookups use it, and
**Unpaywall email** lets Scient ask Unpaywall for a free copy that OpenAlex doesn't list; without
one, Scient uses the Library's contact email (Settings ▸ Documents ▸ Library) if you set it. A key you
turn Off for agents is not used by agents. The Library keeps the key each lookup uses (Settings ▸
Documents ▸ Library): the first time, the one Scient picks, after that the one you choose, so a
newer key never switches your Library. Your own Library uses its chosen key even when it is Off
for agents. The values stay in Accounts and never appear in what agents see.

When you remove several copies together or change their access, Scient reports how many
succeeded if some failed. **Retry** tries only the failed copies. **Undo** restores only the
copies that were removed. If a copy changed, review it before trying again.

## Services

**Services** shows everything Scient can use at one service in one place: each account there, and
every way into it (a saved sign-in, a browser session, a key, a connector, Source Control's GitHub
login), wherever it is kept. Search finds a service, an account or a website.

Scient puts ways with the same username at one service together. That is a guess, for you to look at:
it never signs in as someone on the strength of it. When it's wrong, a way's menu has **Same account
as…** and **Not the same account**. Both move nothing, and the note they show has **Undo**. Once you
have sorted an account, a sign-in you save later joins it only when you say so.

**Turn off for agents**, beside an account with several ways in, turns off every way listed under it
except Source Control's GitHub login, which keeps its own settings, and **Undo** puts each back as
it was. Each way also keeps its own setting. A browser profile where you are signed in stays open to
agents that may use the profile; the way says so.

## What agents may use

Open a saved login to see agent access for its browser profiles. Turning off a saved password
leaves existing browser sessions available under each profile's own rules. **Turn off login and
profile access** affects every site in the listed profiles. It leaves your own sessions open.
Other profiles and separate API keys have their own controls.

**Allowed** lets agents ask Scient to sign in for them. **Allow agents to read password** is a
separate choice. Leave it off to let Scient fill the password without giving agents its value.

Everything you add starts **Allowed**. **Ask me** asks you each time, **Off** keeps agents out, and
scope limits it to some projects; the global switch turns all agent access off. These govern agents
only: your own Sign in, Check, fill and Show always work. Turning something Off, removing it, or
narrowing its scope also takes back what agents already hold: files Scient wrote for them are
deleted, and an agent's variable that follows a key is emptied until the key reaches every project
again, unless you typed another value into it. An agent already running keeps the key it started
with until it restarts: such a key says **Restart to update**. An agent variable that kept its saved
value after its key went says **No longer linked**. When an agent needs something that is Off, its card offers **Turn on for
agents**; no card waits longer than the agent's own call. A login whose copies differ says
**Mixed**, and choosing applies to every copy. An account's
controls cover its saved password, and a profile's controls cover the sign-ins in that profile.
Agents never see a hidden value: Scient types it, sends it or writes it to a private file for them.

| Agent tool                       | Use                                                             |
| -------------------------------- | --------------------------------------------------------------- |
| `scient_accounts_list`           | List accounts and profiles, with why each sign-in stands.       |
| `scient_account_fill`            | Fill one saved field on a page, unseen.                         |
| `scient_account_sign_in`         | Sign in through the browser, codes included.                    |
| `scient_account_credentials`     | Write private credential files for readable accounts.           |
| `scient_account_request`         | Make an HTTPS request with a hidden key.                        |
| `scient_account_find_profile`    | Check which profile and Google account can open pages.          |
| `scient_account_browser_session` | Give scripts a site's browser session.                          |
| `scient_account_add`             | Ask you for a key, password or 2FA key, or to sign in.          |
| `scient_account_check`           | Check an account without changing it.                           |
| `scient_paper_get`               | Save one paper's PDF through open access or your university.    |
| `scient_papers_queue`            | Queue any number of papers.                                     |
| `scient_papers_status`           | See what arrived, what waits for you and what can't be reached. |

## Browser profiles and Main

A browser profile is one set of sign-ins, like a profile in Chrome. **Import from a browser…**
copies profiles with their sign-ins and, where available, passwords and pictures. Quit the
browser first unless you’re using Chrome or Edge on Windows. Refresh to bring in later changes.
Each profile's row says how many sites it is signed in to;
open it to see them, each with its agent access and status, **Imported** until Scient sees it
working.

**Let agents click verification checkboxes** is on by default for local profiles. To turn it off
for one profile, open its **…** menu in **Settings → Accounts & secrets → Browser profiles**.
Scient tells an agent it may click a simple verification checkbox once in a visible tab it controls
when both the site and the agent’s rules allow it. You still handle human-only checks, puzzles and
repeat requests. The setting doesn’t apply to private sign-in tabs, scheduled tasks or background
paper downloads.

On Windows, Chrome and Edge keep their sign-ins from other apps, so Scient asks the browser itself
to hand them over. The first import walks you through turning on **Allow remote debugging for this
browser instance** at `chrome://inspect/#remote-debugging` (`edge://inspect/#remote-debugging` in
Edge), once. The browser then asks **Allow remote debugging?**: click **Allow**. Scient opens a tab
in that profile, copies its sign-ins, closes the tab and disconnects; one Allow covers every profile
of one import, and Refresh asks again. The browser can stay open. Saved passwords stay in the
browser there. You can turn the setting off again on the same page; Scient then can't refresh from
that browser until it's back on. A computer managed by your organisation may block the setting.

**Main**, Scient's own profile, gets a copy of every sign-in from your other profiles, so it can open
everything. On first start Scient fills Main once and opens new tabs in it; **Use for new tabs**
changes it. Copies show **Copied** until seen
working, and only fill a site Main has nothing for or was signed out of. **Sign out** in Main is
remembered. Your university signs in in Main by default. Signing in through Google, your university or another
sign-in service adds that site to the profile, with Undo.

Only a profile agents may use in every project gives Main its sign-ins. Turn a profile **Off** or
**Ask me**, or limit it to some projects, and Scient takes out of Main what that profile's copies
wrote there. A sign-in Main already had, or one that changed in Main since, stays. Allow the
profile again and its next sign-in is copied again.

**Profiles made in Scient merge into Main, once.** After Main is filled, each profile you made in
Scient that agents may use in every project is merged into Main and hidden, not deleted: its rows,
its project and conversation choices, the new-tab default and its shortcuts move to Main, and its
own sign-ins stay where they were. Imported profiles, Incognito and limited profiles stay. So does
a profile Main can't take whole: another person signed in on one of its sites, a copy that failed,
or a site you signed out of in Main. For a week, Browser profiles names what was merged, with
**Undo** to bring those profiles back. Merged profiles still count toward the 24-profile limit. A
site that keeps its sign-in only in page storage asks you to sign in once in Main.

**Which profile a tab opens in.** A site you switched to another profile in this conversation stays
there. Otherwise the conversation's profile, then the project's (**Use … in this project** in the
tab's profile menu), as long as it has a sign-in for the site; if it has none, Main. With neither,
the profile for new tabs. The profile menu says why. If an agent reaches a
sign-in page, Scient can use a matching saved login. On a new Scient tab
without a chosen account or profile, it can also try up to eight other
Allowed profiles. When you choose a profile, the agent stays there.
For supported Google pages, a link can specify the exact address to use.
On a new tab with no profile selected, Scient can look for that address in
other allowed Scient profiles. It checks which account the page shows again
when it opens. A successful retry leaves your default profile alone. If only you
can get past a sign-in or "Verify it's you", Scient shows the tab in the browser
panel and the agent waits for you to finish there.

To check a page in specific profiles, ask the agent to try them in order, for example
“Check the journal in University, then Lab. Leave my other profiles alone.” The agent can
check up to eight Allowed profiles per call. A page can open for several accounts, so
check the signed-in identity before making changes.

### Sign in from another browser

When a sign-in is waiting on this computer, you can still finish it in Scient.
For a server browser tab, you can also copy a sign-in link from the card. Open
it in your other browser and confirm the eight digits on the original card.
Approve only a browser you opened. Revoke the link to disconnect it.

To start with an empty profile, open **Browser profiles** and choose the
sign-in link option under **Add profile**. Enter the public HTTPS sign-in
address and copy the link. Links need Scient Connect, under **Settings → Sharing
& access**, and this computer running. A link expires after three minutes.

The person opening a new profile link should check the computer and site.
Choosing **Finish** lets the computer keep the website's cookies in a separate
profile. Agent access starts off. Return to Browser profiles to choose its access.
Sites that require popups or keep sign-in only in page storage may need a
regular sign-in instead.

## Use Chrome profiles

Scient uses its own browser by default. Once you share a Chrome profile, agents can
open a fresh tab there to use your sign-ins or work in an existing tab when its
current state matters. You can name a profile, for example “Download the paper in
a new tab in my University Chrome profile.”

1. Open **Settings → Accounts & secrets → Browser profiles → Connect Chrome** on
   the computer running Scient Desktop.
2. Open the Chrome profile you want to use. If it isn't listed, choose **Prepare
   extension** or **Add another profile**. In `chrome://extensions`, turn on
   **Developer mode**, choose **Load unpacked** and select the folder Scient shows.
3. Choose **Set up in Chrome**. Check which profile Chrome opened, give it a
   recognizable name and choose **Allow access**.

Shared profiles appear alongside Scient profiles. Each starts at **Allowed**.
Choose **Ask me** or **Off** for an individual profile, or use **Available in**
to limit its projects. The global agent access switch and task limits still
apply. Changing these settings in Desktop leaves the standalone Agent relay's
own access unchanged.

Chrome uses the sign-ins it already has. Passwords and codes saved in Accounts
are used only in Scient's own browser.

Agents can see titles and addresses of open web tabs in shared profiles, read
and change pages, and transfer files using your sign-ins. Private windows and
discarded tabs stay separate. The relay trusts processes on this computer.

You can watch or move the pointer without interrupting the agent in Chrome
or Scient. Click or type to pause it on that tab. It waits one second
after a click, or three seconds after your last edit if the cursor stays in
a text field. It waits while you compose text. Leave the tab to end the
pause immediately.

On an agent’s tab, **Take over** (on a phone, **Take control**) also ends automatically
when you pause or leave. **Hand back** lets the agent continue right away. After a
longer interaction or a page change, the agent looks again before acting. A page
you opened yourself in Scient stays yours until you hand it over. Chrome tabs
you used stay open, even if the agent opened them.

To take back a tab for good, cancel debugging in Chrome. To stop sharing a profile, choose
**Connect Chrome → Manage in Chrome → Turn off access**. Sharing lasts until you
turn it off. Share again to let an agent use a stopped tab.

## Staying signed in

Scheduled work runs in the open Scient window on the computer running it, with
the same sign-ins you use there. With no window open, for example on a remote
computer, it uses that computer's own copy of the profile. Scient signs in there
with the saved password, or you may need to sign in there once.

You stay signed in across restarts and updates, on this computer and on remote ones. The server
looks at one sign-in every ten minutes, each about once a day, in its own profile, and signs back in
with the saved password and 2FA key when it finds you signed out. A university whose session has
ended is moved ahead when Scient can sign in there by itself. It runs with no window open,
never makes a burst of visits, never signs back in where you used **Sign out**, and stops at the
first lockout, rate-limit or CAPTCHA page. A login saved in several profiles is paused in all of
them when a sign-in in one fails, until that clears. It ticks "Remember me" beside saved sign-ins, so codes
come back less often. While you're away from every Scient window, it signs back in by itself
where nothing reaches you: sites that asked for no code last time, or whose only code comes from
the saved 2FA key. Sites that text, mail or push a code only get a look while you're away, and
sign back in once you're back. Before signing in by itself where a code might come, **Needs you**
says "Signing in · a code is coming". If a site sends a code anyway, **Needs you** says "That code
is Scient signing in to _site_" at once, and Scient tries the code it can read itself. To keep
Scient from signing in by itself at all, turn off **Renew sign-ins automatically** in Settings →
Accounts; it then only looks. Only your own **Sign in** and **Check** sign in then; a scheduled task, or
an agent's request, that needs a sign-in waits for you in **Needs you**, and a sign-in page in a
tab is filled but left for you to submit. Connectors' own sign-ins are refreshed ahead once a day, so one that has
ended says **Sign in** before an agent needs it.

Microsoft work, school and personal accounts stay signed in the same way: Scient answers "Stay
signed in?" with Yes and visits the account page now and then, which keeps Microsoft's session
going. When your organization only lets you in from a managed computer, **Needs you** says **Sign
in in Microsoft Edge**: only Edge on an enrolled computer can pass that check.

Some sites keep one session per account, so signing in anywhere signs you out everywhere else.
Turn on **Sign in only when I ask** in the row's menu (or ask an agent to) and Scient never signs in
there by itself: when its session ends, it asks you in **Needs you** instead of signing you out of
your own browser. A sign-in page for it in a Scient tab, in any profile, is filled but not
submitted, so a session in another profile keeps going until you press the button.

A row that's signed out, or whose last sign-in didn't go through, shows **Sign in** whenever
Scient won't sign it back in by itself; point at its status to see why, such as "Scient waits for
a password that works" or when it tries again.

A scheduled task can run as one account. Choose it under **Runs as** when you edit the task, or ask
an agent to pin the task. **Any account** leaves the choice to the task.
Choosing an account limits the whole run to one browser profile and one saved website login,
even if the task visits several sites. Other sessions may already be open in that profile. Before each run Scient
checks that the sign-in you chose still works in its profile on this computer, signing back in by
itself when it can. When it doesn't work, the run uses another saved sign-in into the same account,
if one is signed in and you allow agents to use it and its profile. That is the same username at the
same site saved in another profile, or a sign-in you marked **Same account as…**, never a guess. A Google
session kept without a password isn't switched to: only Google can say who it is. If you also keep another account with
that username at the same site, such as one for each organization, only the sign-in you chose is used, until you say they are one account.
**Only** one sign-in keeps the task to that one. A sign-in or profile set to **Ask me** isn't used,
because nobody is there to answer: allow it for the task's project, or everywhere. If the sign-in check shows another person, the task stops.
When a page names a different account at that site, Scient refuses the browser action.
A page that hides its account can still be ambiguous. Use a separate profile for those sites.
Scient also refuses a Source Control connector reporting a different username there. The run also can't use a connector you said is another account there, or one you sorted
and then signed in again or gave another key: choose **Same account as…** for it once more. **Services** lists the tasks under
the account they run as.

For Google sessions it uses Google's report for that address. On other sites it
checks which user the site shows. If the site doesn't show a username, Scient can recognize
an unchanged session it started with the pinned username and password. Otherwise the task
waits for you. An existing pin may need a fresh sign-in with the saved login in that profile.
If the site hides your username and changes its session on every visit, Scient may never
be able to verify the pin. Choose a login the site can identify. A blocked task tells you
whether you were signed out, access was denied, the site was unreachable or the account
couldn't be verified. A signed-out run asks you once in **Needs you** and waits. Sign in from
**Needs you**, on the computer or the phone, and the task runs at once, once for that sign-in. A run
that couldn't reach the site or couldn't check waits too, with the task named once in **Needs you**;
its **Sign in** tries the site from here. Scient looks at the site again, usually within about
twenty minutes, then about every hour while the task waits, and runs the task once as soon as it
sees the sign-in working on this computer. With several tasks waiting it looks at one site at a
time, so a look can come later, and once a few looks in a row couldn't reach the site, the next
comes about an hour later. If that run still can't reach the site, the task keeps waiting for the
next time Scient sees the sign-in work. A run that went through settles the wait, so nothing
replays it after that. A paused task waits, even one you pause just as it was about to run; turned
back on, it runs at once if its sign-in was seen working meanwhile. If Scient can't open your saved
sign-ins at all, tasks still run, but none of them can use a saved sign-in or browser profile until
it can.

Saved sign-ins fill login forms as they appear, without replacing what you type, and submit by
themselves only to sign you back in where they worked before. The toolbar chip picks another.
Where a page already shows your username and asks only for the password, as Microsoft's often does,
Scient fills the password saved for that username and leaves it for you to submit.
Incognito never fills, and an agent's tab gets only the sign-ins that agent may use. After you
submit a new or changed password, Scient offers to save it. On the web and the phone, a tab Scient's
server runs has the same key: Scient signs you in there, and the password never reaches that device.
**Don't ask for this site** is remembered for all your devices; the login's menu offers **Offer to
save again**. A sign-in waiting for you offers **Use saved** when Scient didn't type the password.

On the phone, each computer's settings have **Accounts & secrets**: the agent switch, your saved
logins and keys, each with **Check** and **Turn on/off for agents**.

**When a sign-in doesn't go through**, Scient waits before trying that login by itself again: an
hour after a failure, then a day; an hour after the site limits access from your network, for every
login there; until you're back when it needs you. Scient's own sign-ins to other logins on the same
site go on, but for that hour a sign-in page on the site in a tab is filled for any of them and left
for you to submit. A refused password, or a refused code from the saved 2FA key, waits for a new
value. If the password form comes back without saying why, Scient shows **Sign-in failed**
and keeps the saved password. After two such attempts, Scient waits for you to sign in with
that password or change it. The row says **Sign-in failed**, **Needs you**, **Password rejected** or
**Code rejected**, with a **Sign in** button; a sign-in that waited for you when Scient quit, or
whose Needs you entry you dismissed, says **Interrupted**. **Can't reach** means Scient couldn't
reach the site from this computer (the network, a VPN, the site down): it says nothing about the
sign-in, and Scient doesn't sign in again because of it. Papers waiting on it show "N papers
wait for you to sign in to …" in the Library. Your own **Sign in** or **Check my accounts** always runs, and
saving a new password lets Scient try again. Each failed sign-in in the row's Activity names the
page it ended on and what that page said on screen, with long numbers, email addresses and your
username blanked out. Those words are kept by the computer that ran the sign-in and shown only in
your own Scient windows, never to agents or telemetry: agents see only the site.

**Needs you** at the top of Accounts lists every approval and sign-in waiting for you, each with
**Open chat**, and the Accounts & secrets item in Settings shows a dot. A sign-in waiting for you
says what to do next, and **Password refused** once the site turned down the password tried in its
tab, whoever typed it. Saved passwords says how
many need you. A notice names the account and what to do, once, and goes when the wait ends; one
with no chat opens Accounts. On the phone, what waits with no chat shows at the top of the thread
list and of Accounts & secrets, and a sign-in there has **Sign in**: Scient types what it may, and
you approve the push or pick the code on the phone. When an agent's question goes unanswered, it waits here instead of
holding up the agent: a sign-in with **Sign in**, an approval or a key or password an agent asked you
to save with **Open chat**, where you can answer the agent again. A refused key and a connected
service that lost its sign-in or key are listed here too, once each, with **Replace key**,
**Sign in** or **Manage**; the work that met them carries on without waiting.

When you connect a website, Scient opens the site's sign-in in a dialog. For universities, the
dialog opens only if Scient needs your help. It closes on success and keeps you signed in to the
same browser profile. Close it before signing in, and a new account that holds nothing yet goes too.
If you started signing in while browsing, continue in that tab. Scient fills what it can and you
finish any remaining steps, such as a push notification or a passkey. The password you type is
kept once the site lets you in.
A CAPTCHA or passkey needs the desktop. A page that stays blank says **Page didn't load**;
**Open in browser** shows it in the browser.

### Verification codes

Open **Verification codes** to see each current code and how long it lasts. The codes refresh
automatically and stay visible when you switch windows. Choose **Copy** to paste a code yourself.
For HUJI, only the rotating digits appear. Close the dialog when you're done.

### Codes from messages and mail

Codes come from, in order: the saved 2FA key; **Codes from this Mac**, Messages and Mail on the
computer Scient's server runs on; a code an agent reads from your own mail; and you. **Codes from
messages and mail** shows each app’s status on that computer. **Not set up** means Scient couldn’t find a local
message database. Open Messages or Mail on that Mac and check that the messages are there.
**Couldn't check** means Scient couldn’t determine the status. You can still enter the code
yourself. If you see **Access denied**, select **Open Full Disk Access** on that Mac.
Drag Scient from the helper into the list. If Scient is already listed, turn on its switch.
When you return, Scient checks access again. Restart only if
prompted. On another computer, the dialog names the Mac where you need to allow access. It's on unless you turn it off. Texts reach
the Mac through Text Message Forwarding on your iPhone.

While you wait, the sign-in prompt tells you if a source timed out, was unavailable,
or found no matching code. If several codes arrive, choose the one for this sign-in. You can
always enter the code yourself.

If a text or email arrived just before Scient noticed the code field, it can still offer a
matching code from the last minute on the first step. Check the sender and choose the code
you just requested. A new code step clears the old offers. If messages are missing, check
that they reached this Mac or the connected service and that its switch is on.

Scient can also take codes from a mailbox you connected in **Settings → Extensions** and from
WhatsApp linked in Scient, on any computer. Each has its own switch in **Codes from messages and mail**, off until
you turn it on: **Use this mailbox for sign-in codes**, **Use WhatsApp for sign-in codes**. This is
separate from what agents may use: Scient reads only the code, agents never see the mail or the
code, and the message's text stays on the computer that read it. For a mailbox Scient asks only for
mail from the site's own domain, sent to your login's address, since the sign-in asked. Codes are
matched to the login's own sites: a university login's code sent from a shared provider's domain,
such as `microsoft.com`, isn't offered. From WhatsApp it reads only recent one-to-one chats, and
only codes whose message names the service, showing who sent each. Codes from WhatsApp and from
Outlook are always one click, never typed by Scient alone: neither says which address a message
was sent to. Turning a source off stops its codes, including one already shown in a sign-in.

Scient reads codes from an Outlook connector that has Outlook's mail search, such as Outlook MCP.
It searches every folder, Junk Email included. Other connected mailboxes, and Outlook connectors
without that search, show **Scient can't read codes from this mailbox yet**; if you had turned one
on, its switch stays until you turn it off. Gmail can't be reached
this way: the Gmail an AI app offers belongs to that app, not to Scient, so Scient can't read it. Reading Gmail would need a Gmail
connector added to Scient itself, or IMAP access with an app password. On a Mac, Mail with your
Gmail account already counts under **Codes from this Mac**.

A code goes into the page by itself, for your own sign-ins, agents' and Scient's own, only when
Scient is sure: the one new code that arrived after the sign-in asked, with no other sign-in on
that site under way, and either a text that ends with the page's own address (`@example.com
#123456`), or a message that names that service alone, from a sender whose code the site accepted
before (remembered across restarts), mailed to your login's address when it is mail. The first
code from a sender, and one
from a sender many services share, is one click. A text bound to another site, or a card
payment's code, is never offered for a sign-in.
Scient shows a suggestion such as **From Messages 314159** inside the code box when it fits.
For a tight box or several codes, look below or above the box. If the suggestion would cover
a button or link in both places, use the browser toolbar. Click the suggestion to insert the code.
It disappears when you type. The site sees the digits only after insertion. **Insert code** is also in **Needs you** and on the phone, and while the
box is out of view, in the browser toolbar and on the chat card; there the digits aren't shown. A code
mailed to another of your addresses is never offered. Scient types at most one found code by
itself for each code the site asks for; if the site refuses it, the next one waits for your click.
If a code Scient typed can't be cleared from the page, the tab stays with you, out of agents'
reach, until you clear it or the tab closes. Scient never types a code while the site shows a limit or a CAPTCHA. Where nothing arrives, a private card asks you on
any of your devices, phone included; agents never see a code Scient found.

The same holds when you sign in by hand in any Scient tab, or autofill signs you in, on a site with
one saved login: when the site asks for a sign-in code, the code shows in the box,
and **Insert code** in **Needs you** and on the phone, and a code Scient is sure of goes in by itself, unless you've
started typing in the box, the login keeps one session, you signed out of it on purpose or
**Renew sign-ins automatically** is off; then it waits for your click. Scient types nothing else
there and leaves the page where it is. If the site rejects a message code, you can pick a new
one in the same tab when it arrives. After the first message code, Scient waits for your click
on any further code during that sign-in, even when the site shows a new box.
While it waits for the code, agents can't see that tab. A checkout's ZIP, card security code, promo or
gift card box is not a sign-in code, and Scient leaves it alone.
When the login has a saved two-factor key and the page asks for an authenticator's code,
**Authenticator code** shows there too; it types the key's current code into that box, and
never into one that says the code was texted or mailed. In your own tab, after Scient types any
code there, the tab goes back to agents only once nothing on the page shows that code, in any form
or frame; if the page still shows it, or Scient can't tell, the tab stays with you, out of agents'
reach, until it doesn't. Scient never closes that tab: going on to a page that doesn't show the
code, or closing the tab yourself, ends the wait. Two numbers that happen to read as the code side
by side hold it the same way. Going **Back** to that page later counts too: the browser may show
it again with the code in the box, so the tab is out of agents' reach again until Scient has
cleared the code there or sees the page doesn't show it. A code a site shows only as a picture
(an image, a video or a drawing on the page) isn't covered.

On an Android phone, the Scient app reads a texted code for you, whatever computer Scient's server
runs on, Windows and Linux included. While a sign-in waits for a code and the app is open, Android
shows the next text that holds a code and asks whether Scient may read that one message; **Allow**
sends its code to that sign-in, and the text stays on the phone. The app needs no permission to
read your texts. It listens unasked only when one sign-in, on any of your computers, waits for a code
sent by text and the app can see every one of your computers; otherwise tap **Read code from text**
on the one the text is for. A text that arrived before the app started listening
isn't offered: send a new code from the site. A text that says its code is for another site, or for
a payment (a bank's card check), never goes into a sign-in: the app says so, and you can still type
the code on the computer.

A sign-in waiting for you names the step, on the chat card, in **Needs you**, in notices and on
the phone: **Approve on your phone · 42**, **Use your passkey**, **Touch your security key**,
**Enter the code sent to your phone**. While a phone approval waits, Scient keeps watching the page,
even with nobody at the computer, so the sign-in goes on once you approve.

**Check my accounts** opens your browser sign-ins one at a time and marks each signed in, signed
out, needs you or rejected, and says how many it skipped. It counts as your own press, so it tries a
saved password once more. **Check** in a row's menu does the same for one sign-in. For a key it
asks the key's service with one read-only request: **Works** when the service accepts it, **Key
refused** when it refuses it, and **Value readable** for a service Scient has no check for (OpenAI,
Anthropic, OpenRouter, Google AI, Mistral, Groq, xAI, DeepSeek, Together, ElevenLabs, Deepgram and
Zotero have one) or when the service doesn't answer.
A profile that didn't come from a browser offers **Import from a browser…** instead. When a site's
sign-in doesn't work in Main but works in another profile, the site's row in Main says which
profile is used; for Google it offers **Copy from** that profile.

**Apps and connectors** lists connections you sign in to or give a key: Claude, Codex, Droid,
Source Control, [Extensions](extensions.md), Overleaf and ChatGPT dictation. An agent you turned on
that reports no sign-in shows as **Signed out** with **Reconnect**, which opens its sign-in right
there. One that stopped working stays, with **Reconnect** and what it needs, and opens where it is
repaired. Signed-out ChatGPT dictation offers **Reconnect** for the agent it uses. A
connector reported by two agents signed in to the same account is one row. Each GitHub login is one
row, with its own chip for Source Control and for the GitHub connector. When GitHub no longer
accepts a login the GitHub CLI still holds, its Source Control chip says **Sign in again**.

### Two-factor, new passwords and backup codes

When a site shows its two-factor setup in a Scient tab, Scient reads the QR code (or the setup
link) from the page itself, puts the current code in the box, and once the setup page is gone keeps
the key on that site's login: **Two-factor saved**, with **Undo**. From then on Scient types the
codes; an authenticator app you also scanned keeps working. To bring keys over from Google
Authenticator, choose **Import passwords…** and pick photos or screenshots of its export QR
codes: each key goes on its login, and the note names any it couldn't place. Microsoft
Authenticator can't export its keys; set each one up again in Scient's browser.

On a sign-up or change-password form, **Fill a strong password** in the address bar puts a
password the form's stated rules accept into it (and your saved password into its current box).
Once the site takes it, Scient saves it: **Password updated** or **Saved**, with **Undo**. A
password the site refuses is never saved.

Saved passwords marks a login whose password was seen in a breach **Leaked**, one used on another
login **Reused**, and a short or common one **Weak**. Breaches are checked with Have I Been Pwned:
only the first five characters of the password's SHA-1 hash leave the computer. On the desktop,
**Fix** opens the site's change-password page and fills it the same way.

Backup codes a site lists are kept on its login: **Backup codes saved**, with **Undo**. When a
sign-in waits for a code, **Use a backup code** types the next one, on the computer or the phone,
and takes it off the list. Scient never uses one by itself, and agents only see how many are left.

### Google

Google decides each sign-in inside the browsers built into apps, Scient's included. It may
let you sign in in the tab as usual, or refuse with "This browser or app may not be
secure". When it refuses, in the tab or in a window a site's **Continue with Google** opened,
Scient explains over the page and offers two ways that work:

- **Sign in in a Chrome window** opens a small window of your own Chrome, Edge, Brave or Chromium,
  with a separate profile that is deleted afterwards. Sign in there and click **Done** (on Linux,
  close the window); the tab's profile gets the sign-in and the tab opens the page again, signed
  in. For **Continue with Google**, the window opens the site you were on: press **Continue with
  Google** there again.
- **Open in my browser** opens Google, or the site you were on, in your usual browser, and you
  carry on there. Nothing comes back into Scient's profile.

A profile already holding a Google sign-in keeps using it: Google's account chooser and other
sites' **Continue with Google** work in it without asking for anything.

If Google asks for a passkey you don't have (on Windows, a **Windows Security** window asking for a
passkey, a phone or a security key), cancel it and choose **Try another way** on Google's page.
Google then offers your password or another way it knows, such as a phone prompt. You don't need
an authenticator app for this.

A Google sign-in copied into Scient can stop working while Chrome is still signed in.
Scient checks with Google at startup, when you return to the app, after a sign-in and
when you check your accounts. If Google does not answer, Scient marks the check as inconclusive.
When an address first appears to be signed out, Scient checks that profile again
after a minute before reporting the sign-out. While it checks, you can still recover
other addresses already confirmed as signed out.

If an address stops working, go to **Settings → Accounts & secrets → Browser profiles**
and choose **Check Google sign-in**. Scient shows which addresses still work in that profile.
If Google doesn’t answer, choose **Check again**. If another Google account is still active,
choose **New profile** if available to keep that account signed in.

- To use the original Chrome session, choose **Connect Chrome** if available. Share the profile
  you want and ask your agent to use that profile. You can also use a profile you already shared.
- To restore a copy in Scient, choose **New Google sign-in** or refresh from the source browser
  when offered. Refresh from this dialog includes the profile’s other sign-ins and leaves saved
  passwords alone. Google can decline a copy even when the refresh finishes.

## Other computers

Scient copies this computer's sign-ins to the computers it connects to, such as a lab server over
SSH, so agents there are signed in too. **Send sign-ins to other computers**, under Other computers
in Accounts, turns it off.

Each profile goes to its namesake there (Main to Main), for the sites you have in Accounts
only. Profiles that are Off, limited to projects or kept from scripts stay here, and their copies
leave. Passwords, two-factor keys and your university's sign-in never go. If a site refuses a copy,
press **Sign in there** once. Copies leave when you remove that computer here while it is connected,
press **Forget this computer** there, or this computer stays away 30 days. A sign-in that was
already there when a copy arrived is that computer's own: sign out there to remove it. Programs running as you
on that computer can read them.

## Papers behind a subscription

On campus, a journal may recognise your university network. For off-campus access, choose
**Connect your university** beside the Library's title. Search by university name or email
domain. Once connected, the university crest takes the place of the button. **Get PDF** and
agents you allow can then try your university's subscriptions in the same browser profile.
If the directory is unavailable or your university isn't listed, paste the secure link from your
library's website and choose **Continue**. An OpenAthens link (`go.openathens.net/redirector/…`) signs in
through OpenAthens and takes your university's name. An article you open at a journal
may reload once through your university. Being on campus never counts as signed in, and scripts can't
take your university sign-in's session.

**University access** chooses where Scient opens journal articles through the university.
Choose it before selecting a university or change it later in **Accounts & secrets → Edit**.
New connections include Main and a single browser profile whose imported email matches the
university login. **Selected profiles** lets you choose additional profiles. **All browser profiles**
includes future profiles and excludes private browsing. Existing connections keep their sign-in
profile until you change the setting. A university that allows only one session stays in that profile.

If the university's session has ended when you open an article and its status says **Ready**, Scient
signs back in first, in the background, then reloads the article through the university. If that takes more
than a minute, or you've moved on, the page stays as it is and the next article uses the new session.
If you're already signing in there yourself, Scient waits for that instead. A journal it brought you
into in the last six hours isn't reloaded again: it usually still knows you.
A university turned **Off** for agents isn't signed in to this way.

Each profile signs in separately when you open an article. Scient can use an existing session or
try a saved password when automatic renewal is on. You may still need to finish a university
challenge. Changing the selection leaves existing sessions and password autofill alone.
**Get PDF** and permitted agents keep using the connection's sign-in profile.

Opening the crest shows the last known status immediately. Scient checks quietly in the background.
The menu lists each university once, however many ways in it has: an old library link and
its directory entry are one university with two routes, and a student and a staff username are two
memberships of it. Each line says where the university stands, from the computer that runs it, on
every window: **Signing in…** while a sign-in runs, then how it ended (signed in, needs you,
cancelled, failed or timed out), and **Couldn't check** when a quick look couldn't tell. A
university whose session has ended says **Ready · Signs in when needed** while Scient can sign you
in again by itself, the moment a paper or an article you open needs it. You don't need to do anything;
**Sign in now** in the menu signs in at once. This requires **Renew sign-ins automatically**, a saved password or a
tested HUJI PIN and code, and no pause on sign-in. Any extra step must be one Scient can complete
with a saved 2FA key. If the last sign-in failed, **Ready** says so. If you need to help, the menu
says **Sign in needed**.

When you connect from the Library, Scient shows **Signing in…** while it checks the session. The browser
opens if you need to enter something or approve a step. The university may use a journal
to start the sign-in. You don't need an account with that journal.

Scient tries your saved password once. If the university asks again, the page stays open for you.
Check your username and password there, submit the form yourself and finish any verification.
**Continue sign-in** brings you back to the same tab. If you cancelled, choose **Sign in manually**
or **Edit saved login**. When the university confirms the sign-in for the same username on a
known sign-in page, Scient updates its saved password. Choose **Undo** to restore the previous one.
If the sign-in page is new or the username is missing, Scient may ask whether to update the login.
If you tried several passwords, use **Edit saved login** to update it yourself. A password linked
to an external store stays there. Open the saved login to review password health. Hover over
**Signed in** in Accounts to see how recently Scient confirmed the session.

**Signed in** means the library session works. A separate **Password updated** notice confirms
that Scient saved your correction. If Scient couldn’t tell which password worked, edit the
university entry in **Settings → Accounts & secrets**.

To use one password for a university and a matching website login, edit the university entry.
Select **Share password** for the website login, check the listed profiles, enter the current
password and save. This replaces the password in every listed profile. Later password edits
work both ways. Each profile keeps its own session. Only matching logins saved in Scient on
the university’s sign-in site are eligible. If the login changes or gains a profile, sharing
with it pauses. Stop sharing with the changed login and select it again to approve the new list.
Uncheck a login and save to stop sharing.

If a university or one of its linked logins rejects the password, Scient pauses automatic
use there and keeps your chosen password. To restore an earlier version, open **Edit**,
check the list of affected logins and choose **Use this one**. If sharing needs review,
resolve it in the university entry first. A shared restore updates all listed passwords together.
Choose **Undo** to put each one back.

In **Settings → Accounts & secrets**, choose **Connect university** if needed. Use **+ → Add university**
to add another. Choose **Sign in automatically** beside Hebrew University of Jerusalem.
If you’ve already set it up, choose **Manage sign-in**. If a code was refused, choose **Fix sign-in**.

- Choose **Continue with HUJI**, confirm your university email and enter your nine-digit
  **ID number (ת״ז)**. Scient suggests the HUJI email it knows from this login or your connected
  browser profiles. After a successful setup, it fills in the saved email and ID for this
  login. You can edit both before continuing. Select **Continue**.
  On HUJI’s page, select **Send verification code**. Enter the code sent to your phone or email.
  If your device suggests a code, you can select it. On a Mac, **Open Messages** switches to Messages.
  Return to HUJI to enter the code yourself. Scient doesn’t search your inbox during setup.
  Scient reads the setup and tests one sign-in automatically in a fresh private browser.
  On a connected desktop this uses Scient’s built-in browser. You don’t need Python or Compute.
  If the page fails to load before a code was sent, choose **Try again** once in the guide.
  Keep the QR and PIN safe if the test fails. HUJI may already have replaced the old setup.
  You can reuse the same setup for up to ten minutes before submission. After an uncertain
  submission, check the result before starting again. Scient does not silently send another code.
  If the QR stays hidden, scroll down and choose **Show QR**. You don’t need to scan it. If Scient can’t read the PIN, note it on the page and choose **Continue** to enter it.
  On success, setup closes and **Automatic sign-in is ready** appears briefly on the university row. To leave the
  HUJI window, choose **×** or press **Escape**. Closing it won’t undo a test already underway.
- **Use existing setup** accepts the original QR image, a Google Authenticator export of just
  the HUJI entry, or the original key under **Advanced → Enter setup key**. If the timing is
  missing, Scient asks for a current code from that entry. A changing code on its own cannot set up
  another authenticator. If that is all you have, keep your entry and sign in manually. Enrolling again may replace it at HUJI.

Your university session can expire. With automatic renewal enabled, Scient can use a verified setup
to sign in again when needed. If you sign out yourself, choose **Sign in** to reconnect.

Scient tests one private sign-in before saving the setup. A failed test leaves your previous
setup in Scient intact. Changes at HUJI are separate. To remove the ID, PIN and key from
Scient, choose **Edit → Turn off automatic sign-in** and save. Your email password stays separate.

You can use HUJI codes without saving a regular password. Scient marks this method ready only
after it has signed in with the saved ID, PIN and code. An open session alone cannot confirm
the setup. If HUJI rejects the code, automatic attempts pause. Check the setup and choose
**Sign in** to try again. Editing your email or regular password leaves the pause in place.
For new or rejected HUJI codes, **Check** and **Check my accounts** only check the session.

If the connection is unclear, **Check again** checks library access without submitting a password.
A confirmed sign-in lets waiting papers continue. Your university may provide access to only some
articles. Check the result beside **Get PDF** to see whether the PDF was saved. A publisher
asking you to sign in affects that paper. You stay connected to your university.

When Google closes the connection during sign-in, the tab offers the Chrome window, and the sign-in continues once you're back.

**Sign out** in the menu, or on the university's row in **Settings → Accounts & secrets**, signs
you out of the university's own sites in the sign-in profile and currently enabled profiles, and out of OpenAthens
where it signs in through OpenAthens, never out of Google or Microsoft. A library link on a
vendor's site signs out of that address alone, never the vendor's other sites. A sign-in already
under way finishes first, and a paper waiting to go through the university doesn't. Until every
site is cleared the line reads **Sign-out unfinished**, or **Couldn't fully sign out** with the
address a vendor's shared sign-in still reaches, with Sign out there to press again. Signing in
again ends that sign-out. Scient then never signs you
back in by itself, nor keeps the session in use, for papers, checks or copies into Main, until you
choose **Sign in** again. **Remove** removes the university with all its
routes. **Add university** connects another one.

**Get PDF** attaches a source's paper; **Get missing PDFs** fetches a project's whole list, and
agents queue any number. One queue runs every paper, one at a time per publisher, and pauses a
publisher that refuses several in a row. If the article page has no usable link, Scient can try
the PDF address the publisher registered with Crossref. A missing link affects only that article.
If the connection to your university drops, Scient tries the paper again for a few minutes before
it says the page couldn't be opened.
If the university asks you to choose a login while you're signed in, Scient checks the session
before asking you to sign in again. A sign-in or a publisher's check asks you once, then every
paper waiting on it continues, even after a restart; so does connecting your university after an
agent asked. What an agent's papers may use is decided each time one is tried, from that
conversation's access in **Settings → Accounts & secrets**: a university it may not use is
skipped, and its papers say "this conversation may not use …" until you allow it there. Many university licences forbid systematic
downloading, so how many papers you fetch is your call. Scient saves only a PDF that is the paper,
in the project's `papers` folder. By default, agents with permission to change your
[Library](sources.md) also attach the PDF to its source, adding the source if needed.
Ask for files only to skip the Library.

A paper tries the university that last delivered from that publisher, else the one you signed in to
most recently, and at most one other. **Get PDF** says at the button how it went: attached (naming
the university it came through), or what it waits for. Papers waiting for your university offer
**Sign in** when it is already connected. Papers no route reached can be retried with **Retry**, or
put away with the dismiss button, which every window remembers.

If a publisher asks for verification, choose **Verify** in **Library → Activity**.
Complete the check in the page that opens. A second **Get PDF** for the same paper
returns to that check while its tab is available. For terms, choose **Review terms**
and accept only if you agree. Scient keeps the page for up to 30 minutes and resumes
downloads waiting on that check in the same browser profile. A publisher can ask again.

## What Accounts doesn't protect against

Hidden values stay out of agent conversations, but not away from a malicious program running as
you. On Windows and Linux, other programs running as you can read keychain items.

In **Settings → Accounts & secrets → Password stores**, the **Scient** row shows where Scient keeps
the encryption key for your saved accounts. If it’s in a local file, anyone who can read both
that file and the saved accounts can decrypt them. To move the key, open this page in the
desktop app on that computer and choose **Move protection to keychain**. Scient verifies the
new copy before removing its key file. If the row still shows a local file, check that your
keychain is unlocked and try again.

If Accounts cannot open, keep the original data folder and keychain intact. Use the original
operating system account and folder location. Unlock the keychain and reopen Scient. Restoring
encrypted data alone cannot recover a lost key. Never paste a key or key file into chat.
