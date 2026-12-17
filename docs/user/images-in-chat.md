# Images in chat

Images in chat let you inspect plots, figures, diagrams, microscopy, and other
visual project outputs in the context of the conversation that produced or
discussed them.

Scient displays supported project images directly in a completed chat message
when the message uses ordinary Markdown image syntax:

```markdown
![Residuals by treatment group](results/residuals.svg)
```

In chat, the path is resolved relative to the current project. When previewing
a Markdown file, image paths are relative to that file's folder.

Standalone paragraph images use the same image card for PNG, SVG, JPEG, WebP,
GIF, AVIF, and ICO files. While an answer is still streaming, these figures
wait to load until the answer settles. Inline badges and images with authored
sizes or alignment keep their layout instead of being placed in a card.

The resolved file must remain inside the current workspace. An absolute path,
an outside-workspace traversal, or a path in another environment is not granted
workspace-file authority merely because it appears in Markdown.

Images from the web are not downloaded automatically. Loading one would tell
its site that, and when, you opened the conversation, and an agent misled by
content it read could hide private data in an image address. Instead, chat,
plans, and read-only Markdown previews show a small link card with the image's
description and shortened address; hover to see the full address, click it to
open it in your browser, or choose **Load image** to show that image in place.
Loading lasts while the message stays on screen and is not saved. A web image
inside a link shows the same card, and the link still opens its own address.
Project and attached files, and pull request media that Scient fetches through
your GitHub sign-in, are shown as before. Images in the editable Markdown
document view still load directly. For the same reason, links in chat show a
generic globe (or the GitHub mark) instead of downloading each site's icon.

In an agent's response, select an inline or loaded web image to open a larger preview. Keyboard
users can focus the image and press Enter or Space. An image that is itself a
link keeps opening that link instead.

The image card lets you:

- expand and zoom the figure;
- open the source file in Scient;
- copy the displayed image as PNG;
- download the unmodified original file;
- copy its project-relative path;
- refresh it after the file is regenerated; and
- switch among automatic, light, and dark inspection backgrounds.

The same file and image actions remain available after you expand the figure.

The compact card fits around the image, with controls at its top-right corner.
Open **More image actions** to see the image title, file path, and format. The
controls remain available without hovering, including with a keyboard or touch.

Drag the dotted corner or empty toolbar space to move the controls within the
image; action buttons keep their normal behavior. Click the corner grip or
press Home while it is focused to restore the default position. Arrow keys
also move it (hold Shift for finer movement); Escape cancels an active drag.
The position belongs only to the current card and is not saved as a setting.

Use SVG for vector plots, diagrams, and publication figures when the producing
tool supports it. Use PNG for pixel data, screenshots, microscopy, heatmaps,
and broad compatibility. Alternative text should name what the figure shows;
the surrounding response should still explain its important conclusion.

Scient reads SVG through the browser's image pipeline rather than treating it
as an HTML document. The file keeps its vector quality, while scripts and
document-level interaction are not part of this static figure view. Use an
interactive chart format or the integrated browser when the content itself
needs controls or application behavior.

Scient keeps its own copy of each image an agent looked at or answered with, up
to 25 MB per image. The image stays in the chat after its file is moved,
deleted, or removed with its worktree. An image the agent looked at always
shows what it saw, even if the file was overwritten later. An image in an
answer follows its file while the file exists, so a regenerated figure updates
in place. Deleting the chat deletes its copies, unless a fork of the chat still
shows them. Videos are not copied, and images whose files were already gone
before Scient kept copies cannot be recovered.

Missing, incomplete, or undecodable images produce a local recovery card. The
rest of the message remains readable, and you can retry after repairing or
regenerating the file.
