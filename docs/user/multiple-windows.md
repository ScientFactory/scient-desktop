# Multiple windows

Scient Desktop can show several full app windows at once, for example two
conversations side by side. Every window is a complete Scient window with its
own sidebar, conversation, composer and side panel. All windows share the same
projects, threads, settings and connections, because they talk to the same
Scient server.

## Open a window

- **File > New Window** (`Cmd+Option+Shift+N` on macOS, `Ctrl+Alt+Shift+N`
  on Windows and Linux) opens a new window beside the current one.
- On macOS, right-click Scient's icon in the Dock and choose **New Window**.
  This works even when no Scient window is open.
- **Open in new window** in a thread's menu (right-click the thread in the
  sidebar, or use the menu in the conversation header) opens that conversation
  in its own window. Right-click a draft in the sidebar for the same command.
- **Open in new window** in a side panel tab's menu (right-click the tab) opens
  a window that shows the conversation with that tab filling the window. Pages
  with a menu of their own list it there too: the device, Files, PDF and LaTeX
  **⋯** menus, the Markdown editor's **Document** menu, a pull request's actions
  menu, and Compute's session menu while a session runs. A browser tab's **⋯**
  menu calls it **Open in new Scient window**, to tell it apart from **Open
  separate preview window**, which shows only the page.
- Drag along the tab bar to reorder tabs. Drag away from the bar until the
  floating tab appears, then release to move it into a new window. This also
  works in a maximized window. Drop on another Scient window’s exposed tab bar
  to move the tab there. Return to the bar to reorder, or press Escape to cancel.

A new window opens slightly offset from the window you were using, or under the
pointer when you drag a tab out. Move or resize it like any other window. Close
it with its window controls; the other windows stay open.

Each window keeps its own sidebar project filter, so one window can show one
project's threads while another shows a different project or all projects. A
new window, and Scient after a restart, starts with the filter you chose last.

## What windows share

- **Threads and conversations.** A message sent in one window appears in every
  window that shows that thread.
- **Drafts.** Windows share drafts. Edits to different parts of a message combine.
  If two edits overlap or add text at the same spot, check both versions in
  the composer before sending. If you add or replace an attachment while another window
  sends the message, the attachment stays in a new draft with your new text.
- **Files and tabs.** Windows share saved files. Each window keeps its own
  tabs, tab order, active view and panel size. You can read a PDF in one
  window and edit Markdown in the other. Showing the file list or resizing it
  changes only the window you’re using.
- **Settings and connections.** Changing a setting in one window applies it in
  the others. A newly added saved environment appears in other windows after
  they reload.
- **Notifications.** Sounds, system notifications and the app icon badge come
  from the window you used most recently, so each plays once, not once per
  window.

## Browser tabs

Moving a browser tab keeps its live page, including form input and navigation
history. The page can reflow when the new window has a different width. If a
page is already in another window, **Show here** brings it to this one.

Browser tabs stay open when Scient restarts or updates. A page loads again when
you show its tab or an agent uses it, so text you had typed there but not sent
is lost. Incognito tabs, empty tabs, tabs an agent keeps hidden, files opened
from your computer and pop-up windows don't come back.

## Reopen a closed tab

Press **Cmd+Shift+T** on Mac or **Ctrl+Shift+T** on Windows and Linux. Repeat
to reopen older tabs. You can also right-click a tab and choose **Reopen
closed tab**, or pick a specific entry under **Recently closed**.

The tab opens in the window you’re using, even if you closed it in a different
window. Reopening a closed browser tab loads its address again. Moving a tab
leaves this history alone. Incognito entries stay in the original window’s
memory and disappear when you close or reload that window.

## Close the last window

With **Settings → General → Keep Scient running in the background** on,
closing the last window leaves Scient running with no window, so agents and
sign-ins keep working. It is on by default on macOS and Windows. On Linux,
Scient checks at launch whether your desktop has a tray area and starts with it
on only if it does; stock GNOME, for example, has none, and there it starts off.
Once you change it, your choice stays. A change takes effect
the next time Scient starts. Open Scient again, or
click its Dock icon on macOS, to bring a window back. On Windows and Linux,
while the switch is on, Scient's tray icon has **Open Scient** and **Quit
completely**; on macOS, **Quit Scient** (`Cmd+Q`) quits completely. Quitting
stops the server and everything it runs. Quit asks first while Compute runs or
analysis runs are still going or waiting; with the switch on it also asks when
it cannot check. It does not count agent turns, which Quit stops too.

Scient does not start by itself when you log in. After a restart, it runs
again once you open it.

With the switch off, closing the last window quits on Windows and Linux. If
Quit then asks and you keep Scient running, the window opens again. With the
switch off on macOS, Scient stays in the Dock with no window, as before.

## Limits

- When you quit and reopen Scient, one window opens, where you last moved or
  resized a window.
- Each window's title in the Window menu is the app name.
- The Windows taskbar and Linux launcher menus do not offer **New Window**.
- Additional windows keep their own tabs across a reload. Only the original
  window saves its tab layout for the next launch.
