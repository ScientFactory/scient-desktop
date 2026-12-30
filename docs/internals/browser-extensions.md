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

- An extension's own pages open in small windows of their own, not as Scient tabs: its options
  page, and a link from its popup or page to another page of its own. Its links to web pages open
  as tabs of the same profile. `windows.getAll` lists those windows as `popup` and Scient's as
  `normal`, and keeps to the kinds asked for. A popup an extension asks for on a web page
  (`windows.create` with `type: "popup"`, as Mendeley's sign-in does) is such a window too, goes on
  to any web page, and has the site's address in its title, as it has no address bar. Asked for
  any other way, a web page opens as a tab. An extension has twenty such windows at most, so a
  page that opens itself as it loads stops; a window whose page never came closes.
- In a narrow panel the toolbar shows the extension buttons that fit, whole; the rest are hidden
  until the panel is wider, and take no key meanwhile. The address keeps 80 px and the menu stays
  in reach.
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
- A toolbar icon an extension draws itself (`action.setIcon` with `imageData`, as Adblock Plus does
  on every tab) is sent to the library as pictures: the library drops the pixels, and the button
  would be blank. Icons go in the order they were set, each as it was given then: the details are
  copied when the call is made, pixels included. A tab's own icon that still can't be drawn shows
  the one every tab has.
- An icon's file is named as a page names any file: from the folder the page is in (or the one
  its `<base>` names), or by its whole `chrome-extension://` address, which is how Zotero names
  its own. The library takes a path from the package's top, so the preload makes each one of those.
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

- A call must come from a page or worker of the extension it names. So must a request to hear
  its events, or to stop hearing them.
- Cookies need the `cookies` permission and the site. A list holds only its sites' cookies, and it
  hears only their changes.
- A tab's address, title and icon show with `tabs`, with the site, or with `activeTab` after the
  person pressed the extension's button on that tab. That lasts until the tab shows another site
  or an error page, and coming back does not restore it. `action.openPopup()` is no press: for an
  extension without a popup it does nothing.
  Without one of them a tab comes without those fields, and can't be found by address or title.
- A site the extension has is the whole site: the path of a host pattern means nothing, as in
  Chrome, and a pattern that names no port takes every port.
- `webNavigation`, `contextMenus` and `notifications` need their permission, for calls and events.
- A page hears events only while it is the main page of its window and of that extension. A window
  of an extension goes on only to that extension's pages, unless it is a popup for a web page.
- `tabs.update` sends a tab only to a web page, and an extension's window only to its own pages.
  A popup set to any other address (`action.setPopup`) counts as no popup.

A refused call answers nothing: the library logs the error in the extension's console and gives
`undefined`.

Electron gives an extension the optional permissions and sites of its manifest from the moment it
loads, so "has" means named in the manifest, as needed or as optional. `permissions.contains` and
`getAll` say so, and `remove` answers false, because nothing is taken back. `nativeMessaging` as an
optional permission is the exception: it is never granted. `getAll` also names the sites its content
scripts run on, as Chrome does.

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
  `chrome.storage.sync` and `.managed`, as the preload does in the extension's own pages, and adds
  `chrome.extension`. Synced settings are kept in the local area under a prefix that area does not
  show (`storageAreas.ts`). The two are apart, as in Chrome: LibKey Nomad moves a setting from one
  to the other, and lost it while they were one. Nothing is managed.
- An extension that can add scripts to pages later (`scripting`) gets the page script in every
  page, because those scripts share its world.
- Each of its HTML pages starts with the page script: pages it shows inside a web page get no
  preload.

The store's own manifest is kept in `<version>.json` beside the copy.

The page script of a copy is replaced by today's before the copy runs, so an update of Scient never
leaves pages and workers with different ideas of where settings are.

The page script also keeps an offscreen document from cameras and microphones. Electron answers
such a page through a check written for Chrome apps, and stops the whole browser when it asks which
devices there are. There the list is empty and the request is refused; the extension's other pages
ask the person as a web page does. A page counts as an offscreen document when it has no size or
lacks `runtime.getContexts`; in Electron 44 such a document has neither.

In extension pages and workers the preload also:

- makes `browser` the completed `chrome`;
- leaves `chrome` open, as Chrome does; the library would freeze it, and extensions that add to it
  or wrap it fail as they start;
- keeps each API of `chrome` in its place (not configurable, still writable). Whenever another
  extension loads, Chromium gives every open page and worker its own `chrome.tabs` again, which
  knows nothing of Scient's tabs or of the checks above; it can't replace a property kept so;
- gives an API the manifest requires and Electron lacks (`tabGroups`) an object whose events never
  fire and whose calls fail, so a worker that listens to it as it starts still runs. Of `identity`,
  `getRedirectURL` and `launchWebAuthFlow` work: the sign-in has a window of its own until the site
  sends it to the extension's `chromiumapp.org` address, which is never loaded. Of `sidePanel`, the
  calls that only set it up do nothing and succeed;
- tells a worker once that its extension was installed or updated (`runtime.onInstalled`), which
  Electron never does. The version it was told of is kept beside the session's data
  (`ranVersions.ts`), so a worker stopped before it heard is told at the next start;
- puts the page script first, once, in the files of `scripting.executeScript`: extensions put their
  manifest's scripts into open tabs when installed, and Electron refuses a file named twice;
- answers `connectNative` and `sendNativeMessage` as Chrome does when the desktop app is not there,
  and `chrome.privacy` with settings nobody can change. The library leaves both without an answer,
  and Bitwarden waits for them;
- keeps the listeners of the library's events itself, and gives the library one that calls them.
  The library's own throw at `hasListener` (Zotero asks as it starts, before it sets its icon),
  go on calling a listener that was removed, and call one twice that was added twice.
- completes the tab a message came from (`sender.tab` of `runtime.onMessage` and `onConnect`).
  Electron fills in its id, address and title and nothing else: every tab is in window 0 and none
  is in front, and a popup counts as a tab. Zotero sets its button only for the tab in front, so
  the button never followed the page. Before a listener hears the message, the preload asks the
  main process for the tab as Scient knows it, and waits for the answer: listeners run as the
  message arrives, so the answer can't come later. A popup or background page has no tab, as in
  Chrome. A web page that is not a tab yet keeps what Electron said. One message costs about
  0.06 ms more.

A tab's `index` is its place among its window's tabs, the same in every account of the tab: an
answer, `tabs.onUpdated`, a message's sender. The library has none (-1), and numbered a query's
results by where each came in the answer. The place is the order the tabs were opened in, not the
order on screen: a tab dragged along the strip, or a copy opened beside its original, keeps the
number it had. The main process is not told the order on screen.

The tab in front of its window is `selected` and `highlighted`, and no other is, as in Chrome with
one tab chosen. The library says every tab is selected and none highlighted.

An offscreen document gets none of this, nor the library's APIs: it has no world of its own for
the preload, and Chrome gives it `chrome.runtime` alone.

A package is refused when it is not the version the store named, when two of its names are one
file on a disk (by case, or as `a/./b`), or when it is larger than 200 MB packed or 1 GB and 20,000
entries unpacked. Files go straight to disk as they are unpacked, each as a new file; only the
manifest, the pages and the names are held in memory. The large ad blockers are 350 MB unpacked.

Downloads (`download.ts`) send no cookies, are counted as they arrive, and take five minutes at
most. Each redirect is checked before it is followed: only to Google's hosts, five at most.
`net.fetch` is not used, because it follows any redirect and does not say where it ended.

A copy that is missing or damaged is downloaded again by itself, once per app run. If that fails, the
menu shows **Did not start**, pages open as usual, and choosing the extension tries again.

**Updates.** Two minutes after the app starts, then every six hours, Scient asks the store for
newer versions of what people have. A newer one unpacks beside the running copy and is used from
the next time the extension starts. Once a copy runs and no other profile holds one, the copies
that start chose from are deleted; one that arrived meanwhile stays. A newer copy that Electron
won't load leaves the older to run, and is not fetched again while the app runs. Settings stay,
because the id does.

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
| Native messaging (password managers' desktop apps)     | Answers "not found": the library's version leaves desktop apps running. |
| `identity.getAuthToken`                                | Fails: it is for a person signed in to Chrome itself.                   |
| Camera and microphone in an offscreen document         | Refused; recorders that list devices there see none.                    |
| An API Electron lacks that the manifest requires       | Exists and fails when called; with a callback, the callback runs empty. |
| `fontSettings.getFontList`                             | Answers the six font families every page has.                           |
| An extension's items in the page's right-click menu    | Not shown.                                                              |
| `webRequest.onHeadersReceived`                         | Never fires for extensions.                                             |
| An extension's page shown inside a web page            | Has Electron's own APIs and storage, not the library's (tabs, windows). |
| Accounts' new-password check, in a profile with any on | Asks the person instead.                                                |
| Side panel, tab groups, sync between computers         | Chrome only.                                                            |
