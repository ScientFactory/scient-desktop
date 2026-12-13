# Scient desktop checks for [PR #1353](https://github.com/ScientFactory/scient-desktop/pull/1353)

December 13, 2026 · macOS · isolated Electron app · candidate `d268aa5e24a` on `ccbf09bc033`  
The original app was `8970e2d9b88`. The zoom and usage comparisons used `1600fe6a35d`, which differs from it only in a browser test. The candidate opened the disposable profile created on the original build.

| What I tried | What happened |
| --- | --- |
| Open the 512-pixel Scient icon in Files and send two Ctrl-wheel inputs, the Electron equivalent of a pinch | The original stayed at 507 pixels. The candidate went from 507 to 787 and back to 507 with Fit. Page scale stayed at 1. [Watch the six-second recording](zoom.mp4). |
| Select Tokens, close Usage, then click Weekly in thread details | The original reopened Tokens. The candidate selected Limits. Images show only the metric controls. |
| Type Hebrew with English terms in thread title instructions and voice vocabulary | Both fields started on the right. English-first text returned to the left. The fields fit at 800 × 660 in both themes. |
| Leave a mixed-language draft, reopen it, edit and reload | The [edited draft](restored-draft.png) returned intact. No message was sent. |

## After review

On `d39e6228c5c`, I repeated the checks above in the isolated app. [Zoom in light](review-zoom-light.png) and [dark](review-zoom-dark.png) produced the same 507 → 787 → 507 result. [Weekly opened Limits](review-metric.png). [Thread titles](review-titles.png) and [voice vocabulary](review-voice.png) switched direction with the text. The [draft](review-draft.png) returned after reload and was cleared. The four files edited after the original recording produced identical executable JavaScript.

## Screenshots

| Area | Before, light | After, light | Before, dark | After, dark |
| --- | --- | --- | --- | --- |
| File preview | ![File preview, before, light](before-zoom-light.png) | ![File preview, after, light](after-zoom-light.png) | ![File preview, before, dark](before-zoom-dark.png) | ![File preview, after, dark](after-zoom-dark.png) |
| Usage | ![Usage, before, light](before-metric-light.png) | ![Usage, after, light](after-metric-light.png) | ![Usage, before, dark](before-metric-dark.png) | ![Usage, after, dark](after-metric-dark.png) |
| Thread titles | ![Thread titles, before, light](before-titles-light.png) | ![Thread titles, after, light](after-titles-light.png) | ![Thread titles, before, dark](before-titles-dark.png) | ![Thread titles, after, dark](after-titles-dark.png) |
| Voice vocabulary | ![Voice vocabulary, before, light](before-voice-light.png) | ![Voice vocabulary, after, light](after-voice-light.png) | ![Voice vocabulary, before, dark](before-voice-dark.png) | ![Voice vocabulary, after, dark](after-voice-dark.png) |

Narrow views for [titles in light](narrow-titles-light.png) and [dark](narrow-titles-dark.png), and [vocabulary in light](narrow-voice-light.png) and [dark](narrow-voice-dark.png).

The desktop checks used synthetic files and text, with input sent to the running app over the local debugging connection. They did not exercise real provider conversations, live MCP failures, a physical trackpad, native mobile screens or an installed update. Human visual acceptance remains separate.
