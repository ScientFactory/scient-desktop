# Chrome extensions in Scient's browser

The desktop app can run a few Chrome extensions, one browser profile at a time. Everything is off
until someone turns an extension on from the Browser's **⋯** menu. Private tabs, the hosted browser
and connected Chrome never get them; connected Chrome keeps its own.

Electron loads an extension and runs its content scripts and worker, but leaves out most of what
Chrome provides around a page: tabs, windows, the toolbar button and its popup.
[`electron-chrome-extensions`](https://github.com/samuelmaddock/electron-browser-shell) (MIT)
supplies those, and Scient answers for the browser's own state.

## Who owns what

| Part                                     | Owner                                                                                                                                |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Profiles, sessions, tabs, windows, focus | Scient. `multiWindow/previewTabs.ts` is the one list of tabs.                                                                        |
| Request listeners of a session           | `preview/sessionWebRequest.ts`. Electron keeps one listener per event, so everything that reads or changes requests registers there. |
| What an extension may do                 | `catalog.ts`. A request for more is refused.                                                                                         |
| The library                              | `browserExtensions/chromeApi.ts`, the only file that names it or its private parts.                                                  |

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

## Packages

A catalog entry pins one package by address, size and SHA-256, and lists the permissions its
manifest must have, no more and no fewer. Scient downloads it when it is first turned on, checks it,
adds the store's public `key` so it keeps its Chrome Web Store id, and unpacks it to
`browser-extensions/<id>/<version>` in the app's state folder. Nothing ships inside the app. Which
profile has what is in `scient-browser-extensions.json` beside it.

A copy that is missing or damaged is downloaded again by itself, once per app run. If that fails, the
menu shows **Did not start**, pages open as usual, and choosing the extension tries again.

To add or update one:

1. Take the package from the publisher's own release and compare it with the Chrome Web Store package
   of the same version. Differences other than `update_url` and `_metadata` need an explanation.
2. Read the licence. Scient does not redistribute the package, but must be allowed to run it.
3. Change the version, address, size, hash and permissions in `catalog.ts`. New permissions need a
   person's decision.
4. Test it in a dev app: turn on, reload, popup, two windows, restart, off, remove.

After the release, the first page of a profile with the extension on downloads the new version. A
page that opened before it arrived changes after a reload. Settings stay, because the id does.

To withdraw one, set `withdrawn: true` and release. It stops loading, and people who had it can only
remove it. There is no switch that works without a release.

## Limits

|                                                    |                             |
| -------------------------------------------------- | --------------------------- |
| Keyboard shortcuts of an extension                 | Never fire.                 |
| Optional permissions                               | Always refused.             |
| Native messaging (password managers' desktop apps) | Not available.              |
| `webRequest.onHeadersReceived`                     | Never fires for extensions. |
| `declarativeNetRequest` blocking                   | Unproven on Electron.       |
| Side panel, tab groups, sync between computers     | Chrome only.                |
