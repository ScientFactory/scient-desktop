# Desktop review for Scient #1384

I used two isolated macOS Electron builds with the same synthetic project and two archived threads. The baseline is `2349cd74fb3`. I checked search and image editing on `a64868387c8`, then the updated header and usage display with the source at `7e0ccc55c6a`. Usage figures are masked. No messages were sent.

## Archive

[Watch the search and clear sequence](archive-search.mp4). Typing “coastal” left one result. “rainfall” showed the empty state. Clearing the search restored both threads. I also checked the Clear button.

| Appearance | Before | After |
| --- | --- | --- |
| Light | ![Archive before](before-archive-light.png) | ![Archive with search](after-archive-light.png) |
| Dark | ![Archive before](before-archive-dark.png) | ![Archive with search](after-archive-dark.png) |

## Draft image

I attached the [filtered view](after-filter.png), reloaded, drew the red arrow, saved and reloaded again. The preview retained the annotation. Confirming removal removed the image and its reference after another reload. The rest of the draft remained.

![Reopened image](after-draft.png)

## Thread details

Expanding Codex showed the weekly usage link. Collapsing it hid the link.

| Appearance | Before | After |
| --- | --- | --- |
| Light | ![Usage](before-limits-light.png) | ![Expanded provider](after-limits-light.png) |
| Dark | ![Usage](before-limits-dark.png) | ![Expanded provider](after-limits-dark.png) |

## Manual updates

The baseline shows the normal header. For the candidate I supplied a synthetic AppImage manual offer to the running renderer. The control opened below the header, showed Open downloads and Dismiss, and restored the brand name on dismissal. The browser tests cover the header and footer and a later version after dismissal. I did not run a native Linux updater.

| Appearance | Before | With an offer |
| --- | --- | --- |
| Light | ![Brand](before-update-light.png) | ![Update notice](after-update-light.png) |
| Dark | ![Brand](before-update-dark.png) | ![Update notice](after-update-dark.png) |

