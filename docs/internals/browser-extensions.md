# Chrome extensions in Scient's browser

The desktop app runs Chrome extensions from the Chrome Web Store, one browser profile at a time.
A profile has none until someone adds one, from the Browser's **⋯ > Extensions** menu or from the
store's own page in a tab. Private tabs, the hosted browser and connected Chrome never get them;
connected Chrome keeps its own.

Electron loads an extension and runs its content scripts and worker, but leaves out most of what
Chrome provides around a page: tabs, windows, the toolbar button and its popup.
[`electron-chrome-extensions`](https://github.com/samuelmaddock/electron-browser-shell) (MIT)
supplies those, and Scient answers for the browser's own state.

## Who owns what

| Part                                     | Owner                                                                                         |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| Profiles, sessions, tabs, windows, focus | Scient. `multiWindow/previewTabs.ts` is the one list of tabs.                                 |
| A session's requests                     | `preview/sessionWebRequest.ts`: Scient's listeners, or its extensions. See below.             |
| Packages                                 | `crx.ts`, `store.ts`, `package.ts`: fetched from the store, checked, unpacked.                |
| What an extension may have               | `permissions.ts`: what its manifest names, as needed or as optional. Nothing else is granted. |
| What the library answers it              | `access.ts`: Chrome's rules for cookies, tabs and events, by its manifest. See below.         |
| The library                              | `chromeApi.ts`, the only file that names it or its private parts.                             |
| The store's page                         | `storePage.ts` in the page, `storePageAnswers.ts` in the app.                                 |

The rest of the desktop code is in `apps/desktop/src/scient/browserExtensions/`, the menu and
toolbar buttons in `apps/web/src/scient/browserExtensions/`.

- An extension's own pages open in small windows of their own, not as Scient tabs. Its links to web
  pages open as tabs of the same profile.
- A page waits up to 1.5 seconds for its profile's extensions, then opens without them.
- As in Chrome, pages already open change only after a reload. The app offers one.
- **Clear cookies** spares running extensions: clearing an extension's address stops its worker for
  good.
- Clearing a profile's data moves it to a new session and keeps the old one for Undo. On, off and
  remove hold for all of them. Deleting a profile stops its extensions before its data goes.
- Removing an extension deletes its settings and needs no connection.
  Each settings folder goes whole or not at all: Windows refuses while a file in it is open, and
  a database that lost some of its files would break the extension when it is added again.
  What stayed is deleted when the extension is next added, before it starts; if it still can't be,
  adding it fails and says so.
- A page of an extension that Scient opens for its own work (clearing storage, setting rules) gets
  ten seconds. An extension whose process crashed never answers.

## Requests

Electron sends a session's requests to its extensions only while the session has no `webRequest`
listener of its own, decided for each page as it opens. One listener, of any kind, and blockers see
nothing.

Scient has three standing uses of those listeners: client hints on page loads, Electron's user
agent on Google's sign-in page, and the loopback tunnel's redirect of `0.0.0.0`. Each also says
what it does as `declarativeNetRequest` rules (`preview/sessionRequestRules.ts`).

- A session with no extension keeps its listeners, exactly as before.
- When the first extension loads, the session drops every listener and gets the rules instead,
  through a small extension of Scient's own (`requestRules.ts`, named "Scient", no code). When the
  last one unloads, the listeners return.
- What only a listener can do is refused there: Accounts' check that a new password was accepted
  (`watchBeforeRequest`) answers "unclear", and the person says whether it worked.
- The listeners stay until the rules in force are the ones of that moment, so nothing is
  unanswered while they change hands.
- If the rules can't be set, the listeners come back, Scient's extension unloads and the session's
  extensions lose requests. The app logs it, and tries again when the next extension loads there.

## What an extension can reach

The library checks no permission: it answers whichever page calls a handler by name, and tells
every listener every event. Before these checks an extension with no permissions read and set any
site's cookies and saw every tab's address. `chromeApi.ts` stands in front of it, with Chrome's
rules by the manifest (`access.ts`):

- A call must come from a page or worker of the extension it names.
- Cookies need the `cookies` permission and the site. A list holds only its sites' cookies, and it
  hears only their changes.
- A tab's address, title and icon show with `tabs`, with the site, or with `activeTab` after the
  person pressed the extension's button or menu item on that tab, until the tab leaves that site.
  Without one of them a tab comes without those fields, and can't be found by address or title.
- `webNavigation`, `contextMenus` and `notifications` need their permission, for calls and events.

Electron gives an extension the optional permissions and sites of its manifest from the moment it
loads, so "has" means named in the manifest, as needed or as optional.

Electron's own APIs (`scripting`, `tabs.sendMessage`, `declarativeNetRequest`, storage) check for
themselves.

## Packages

Every extension comes from the Chrome Web Store's update service, by id. A package is accepted when
it carries a proof by the key its id is made from and every proof in it verifies. Scient adds that
key to the manifest so the unpacked copy keeps its store id, and unpacks it to
`browser-extensions/<id>/<version>` in the app's state folder. Nothing ships inside the app. Which
profile has what is in `scient-browser-extensions.json` beside it.

Only Manifest V3 extensions are taken. Themes and apps are refused.

Unpacking changes three things, all so the extension finds what Chrome would give it where no
preload of Scient's runs:

- A page script (`scient-page.js`) goes first in each of its content script entries. It gives
  `chrome.storage.sync` and `.managed` the local area, as the library does in the extension's own
  pages, and adds `chrome.extension`.
- An extension that can add scripts to pages later (`scripting`) gets the page script in every
  page, because those scripts share its world.
- Each of its HTML pages starts with the page script: pages it shows inside a web page get no
  preload.

The store's own manifest is kept in `<version>.json` beside the copy.

The page script also keeps an offscreen document from cameras and microphones. Electron answers
such a page through a check written for Chrome apps, and stops the whole browser when it asks which
devices there are. There the list is empty and the request is refused; the extension's other pages
ask the person as a web page does.

In extension pages and workers the preload also:

- makes `browser` the completed `chrome`;
- leaves `chrome` open, as Chrome does; the library would freeze it, and extensions that add to it
  or wrap it fail as they start;
- gives an API the manifest requires and Electron lacks (`identity`, `tabGroups`) an object whose
  events never fire and whose calls fail, so a worker that listens to it as it starts still runs.

A package is refused when it is not the version the store named, when it holds one file name twice
as a disk without case sees it, or when it is larger than 200 MB packed or 256 MB and 20,000 files
unpacked. Downloads are counted as they arrive and must come from Google's hosts.

A copy that is missing or damaged is downloaded again by itself, once per app run. If that fails, the
menu shows **Did not start**, pages open as usual, and choosing the extension tries again.

**Updates.** Two minutes after the app starts, then every six hours, Scient asks the store for
newer versions of what people have. A newer one unpacks beside the running copy and is used from
the next time the extension starts. The older copies are deleted once a copy runs and no other
profile holds one. A newer copy that Electron won't load leaves the older to run, and is not
fetched again while the app runs. Settings stay, because the id does.

Removing an extension that ran since the app started clears its storage in the copy that ran, never
in a newer one that has not run yet.

**Recommended.** `recommended.ts` is a short list of names and ids the menu offers before anything
is added. It grants nothing and pins nothing.

**The store's page.** In a tab of a profile that keeps its data, the store's top page gets the API
its buttons use (`chrome.webstorePrivate`, `chrome.management`). **Add to Chrome** adds the
extension to that tab's profile, **Remove from Chrome** removes it. No other page, frame or profile
is answered. The page still shows Google's "Switch to Chrome" banner above the working button.

There is no switch that takes an extension away from people without a release. One that the store
removes stops updating and keeps running.

## Limits

|                                                        |                                                                         |
| ------------------------------------------------------ | ----------------------------------------------------------------------- |
| Manifest V2 extensions                                 | Refused.                                                                |
| Keyboard shortcuts of an extension (`chrome.commands`) | Never fire.                                                             |
| Native messaging (password managers' desktop apps)     | Not available: the library's version leaves desktop apps running.       |
| Camera and microphone in an offscreen document         | Refused; recorders that list devices there see none.                    |
| An API Electron lacks that the manifest requires       | Exists and fails when called.                                           |
| `webRequest.onHeadersReceived`                         | Never fires for extensions.                                             |
| An extension's page shown inside a web page            | Has Electron's own APIs and storage, not the library's (tabs, windows). |
| `storage.onChanged` for `sync`                         | Reports the area as `local`.                                            |
| Accounts' new-password check, in a profile with any on | Asks the person instead.                                                |
| Side panel, tab groups, sync between computers         | Chrome only.                                                            |
