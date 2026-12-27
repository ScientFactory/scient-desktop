# Multiple app windows

Scient Desktop can show several full app windows at once. Each window is its own
renderer, with its own React tree, router and stores, loaded from the same
origin and session as the others and talking to the same backend. Windows share
no memory. They share state only through the backend (authoritative for
threads, projects and settings), `localStorage`, BroadcastChannel, Web Locks, and change notices
the main process broadcasts. All of these work because every window has the
same origin and session partition; giving a window its own partition would break
them.

User guide: [Multiple windows](../user/multiple-windows.md).

## Main process

`ElectronWindow` keeps the app windows in most-recently-focused order. The head
is the main window, so upstream's "main window" now means the window the user
used last; menu commands, zoom and DevTools act on it. Closing it promotes the
next window. `DesktopWindow.createWindow` builds every window the same way. An
additional window loads the app URL with `#<route>` (the renderer uses hash
history), opens 28px down and right of the window it was opened from (wrapping to
the work area's corner at the edge), and does not open a second detached DevTools
in development.

`openNewWindow(route, { atCursor })` serves **File > New Window**
(`CmdOrCtrl+Alt+Shift+N`; the renderer already uses Mod+N, Mod+Shift+N and
Mod+Alt+N), **New Window** in the macOS Dock icon's menu
(`ElectronMenu.setDockMenu`), and the bridge method behind every **Open in new
window** (`scient/multiWindow/ipc.ts` and `preloadBridge.ts`). With no window
open, the new window takes the saved main window bounds. With `atCursor` the
window opens under the pointer instead of cascading, kept inside that display's
work area (`windowBoundsAtPoint`).
It accepts only an in-app path (`parseAppWindowRoute`); anything else opens the
default route. It refuses while the app quits, and while the backend is not yet
confirmed (it reveals the splash instead): a window opened before then can be
stranded on a failed auth bootstrap.

IPC handlers that checked for the main window's renderer now accept any app
window (`appWindowForSender`) and act on the sender's own window: window
controls, zoom, full screen, SnapShot, spelling, accounts and the unread badge.
Browser previews and other guest renderers are still refused. Each window's
renderer reports when it is ready (`ReadyRenderers`). App activation requests go
to the most recently focused ready window (`activationRenderers.ts`). Opened
links wait for the main window to be ready, as they did with one window
(`webLinkRenderers.ts`). Development launch control needs any ready window.

The main process persists client settings and the connection catalog. After a
window writes either, it sends a change notice to every other app window
(`notifyOtherWindows.ts`), which then reads the value again. Each window saves
its own bounds as it moves, to the same setting, so a relaunch opens one window
at the bounds saved last.

The preview manager accepts browser preview guests from any app window. It
records each tab's host window when its guest registers
(`previewHostWindows.ts`). Closing a window ends picture-in-picture and
recordings only for the tabs it hosted; closing the last window keeps upstream's
shutdown behavior.

## Persisted renderer state

A zustand store that persists its whole state lets the last window to save erase
other windows' changes. The stores that matter merge instead
(`scient/multiWindow/crossWindowMerge.ts`). Browser tabs of the web client share
localStorage the same way, so the merge applies between them too:

- Each window remembers the stored value its memory last matched. Whatever
  differs from it is this window's unsaved change.
- A save keeps this window's changes and the stored value for everything else.
- On a `storage` event, the window adopts the stored value except where it has
  an unsaved change, which goes out with its next save.
- Records merge per entry, so two windows editing different threads never
  collide. When two windows change the same entry, the later save wins.

This applies to composer drafts (per draft), the prompt stash, UI state
(`uiStateSync.ts`; a thread visit keeps the later timestamp of the two windows,
unless this window marked the thread unread; the sidebar's project scope belongs
to the window: adopting never changes it, and a save writes it only when this
window chose a new one, so storage holds the latest choice for new windows and
the next launch), compute context bindings, and the
web client’s per-thread panel state (`rightPanelSync.ts`). With one window, the stored
value always equals the window's own, so each store writes exactly what it wrote
before. Another window's save is readable before its `storage` event arrives, so
stashing, taking a stashed prompt and saving its images first adopt what is
stored, and act on that. Other persisted preferences already follow `storage`
events or hold state where the last save is harmless. Check a new persisted
store against this before several windows rely on it.

On desktop, the original window persists its panel in local storage. Additional
windows use session storage. Each owns its whole tab list, including the preview
slot, selection, order and navigation requests. A shared browser session
snapshot can update a tab but only explicit opens and agent reveals add one.
Window preferences take their initial value from saved settings. An existing
window keeps its own file list, dimensions and reading controls.

Closed tabs use a shared Web Lock to read, update and persist history, and a
second lock to serialize restores. The time of the close request determines
order even if a browser finishes closing late. Incognito entries remain local.

Settings writes hold a Web Lock and re-read on the change notice. Connection
catalog edits run under an exclusive Web Lock and invalidate the cached catalog
on the notice. A saved environment added in one window connects in the others
after they reload.

## Notifications

Windows elect one presenter with a Web Lock (`notificationPresenter.ts`).
Focusing a window makes it the presenter; when the presenter closes, a waiting
window takes over. Only the presenter plays sounds, shows system notifications
and sets the app icon badge. On Windows, each window paints the badge on its own
taskbar button. In-app toasts appear only in the focused window. A presenter
that has not had a user gesture may be unable to play sound until it gets one.

## Browser preview tabs

An Electron guest webview can be attached to only one window. Web Locks keyed by
the tab's runtime id decide which window mounts it
(`scient/multiWindow/previewHostOwnership.ts`, `PreviewWindowHost.tsx`):

- The holder of an exclusive host lock mounts the webview.
- Windows that display the tab also hold a shared "shown" lock. A window that
  displays the tab takes over from a host that does not.
- A window in the background (unfocused or hidden) waits 500 ms before its first
  claim on a new tab, unless it displays the tab. Every window learns of a new
  tab, often a background one first, and the window that opened it would take
  the page back, creating it twice.
- Other windows that display the tab show **This browser tab is open in another
  window** with **Show here**, which steals the host lock.
- A shared presence lock (`previewTabPresence.ts`) keeps one window's release
  from closing a tab that another window still uses, and orders creation after
  a pending close.

Each live guest stays attached to a sandboxed document in a WebContentsView.
The main process reparents that view when the host changes. It checks the
sender and mount token on updates so cleanup from the old host cannot hide
the new one. The guest uses the existing partition checks and preload. Input,
context menus and account requests resolve the current app window. The renderer
supplies the clipped viewport and can show the last frame while a menu or
drag preview covers the native view.

That document and its guest are hidden until the guest has attached. On Windows
Chromium runs a hidden page's process at idle priority, and on a busy computer
a new tab then missed the server's 10-second attach limit and opened in the
server browser. The document therefore stays unthrottled, and the guest runs
unthrottled until its first page is ready, or for 15 seconds
(`nativePreview.ts`). A tab that has not been shown yet is throttled from then
on, as a tab behind another one is. Work that needs frames from a tab nobody
sees asks for them (`acquireBrowserSurfaceActivity`), as recording and the PDF
export of an HTML document do.

## A side panel tab in its own window

The menu and drag actions wait for pending file saves. A drop on another
window’s exposed tab bar offers it the tab at the indicated position. Otherwise
the app opens the conversation with a one-use `panelMove` ticket and maximizes
the panel. The renderer strips the ticket before starting its router. The tab
travels over a same-origin BroadcastChannel. Only the selected receiver can
acknowledge the move, after it displays the tab and registers any live guest.
A failed open or expired ticket leaves the source entry in place. The sender
checks object identity before removing it, without closing the underlying
resource or adding a history entry.

`ChatView` gives the page in the active tab a way to open that tab
(`PanelTabNewWindowItem.tsx`), so pages with their own menu offer **Open in new
window** as well. The PDF reader's bar leaves it out when LaTeX hosts the bar,
because the LaTeX surface lists it in its own menus, and Compute results
embedded in a file's page leave it out. The project file list beside a tab is
outside the provider.

dnd-kit reports only the movement its modifiers allow, which stays inside the
tab strip, so `useTabDragOut` (`tabDragOut.ts`) follows the window's pointer
events during a tab drag. A vertical threshold detaches the tab. Returning close to
the bar restores reordering. Desktop placement uses the release point, even if
the pointer moves while the app waits for a save.

## Known limits

- Every window's title is the app name, because upstream pins the title.
- A relaunch restores one window.
- Two windows that save different changes within the moment a save takes to
  reach the other window (about a millisecond) can lose one of them. Each window
  merges with the stored value it can see, and localStorage has no transaction
  across windows. A Web Lock would order the saves, but it makes them
  asynchronous, while upstream saves drafts synchronously as a window closes and
  the stash must know at once that its save landed. Typing in one window at a
  time does not cause it.
- Only macOS offers **New Window** from the app icon. The Windows taskbar would
  need a jump list task that relaunches the app with an argument the primary
  instance handles in `second-instance`; Linux would need a desktop entry
  action.

## Verification

Node tests cover the window registry and its focus order, routes, cascading and
placement under the pointer, an additional window's bounds and the saved bounds
with no window open, opening a window and its refusals, the bridge's sender
check, ready renderers and where activation requests and opened links go,
preview hosting per window (including a host window closing after the tab moved
away), each store's merge (with negative controls for merge-on-save and
adoption, and a UI state save after a failed write), each window's own side
panel view, the side panel tab request from opener to new window, settings and
catalog notices, the notification election, and preview host ownership. Browser
tests drag a tab out of the window and back in, move a browser tab to the window
opened for it, and open the shown tab from the PDF reader's menu except when
LaTeX hosts that menu. A macOS check with synthetic input moved a live page to a new
window and moved a tab into an existing strip. The page kept its Chromium
identity, typed input and navigation state. An earlier check covered drafts,
settings, the browser placeholder and **Show here**. It also read the Dock menu and ran its **New Window** item
through the main process's inspector, with one window open and with none.
**Open in new window** from the Files, PDF, Markdown, LaTeX (Source, PDF and
Visual) and browser page menus opened that tab maximized in a new window; the
device, pull request and Compute menus were not reached live. The native **New
Window** menu item, choosing the Dock menu item with the pointer, window close
button, the context menus and a drag with a real pointer need manual review.
