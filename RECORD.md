# T3 alignment through 7f400a70bd2

The isolated macOS desktop app ran against synthetic data. The baseline is Scient `2c08a3d83e9` and the integration is `a0cdbaa7763`. The desktop build regenerated the annotation stylesheet identically to the official parent. Settings captures show the dialog area.

In Chat settings I turned image resizing off, moved to Shortcuts, returned to Chat, checked that the switch stayed off, and returned it to the default on position. I attached a 2410 × 1540 sample image to the draft without sending it. Both versions displayed the thumbnail. This checks interaction and persistence. It does not measure bytes received by a provider.

[Watch the resizing switch and navigation](resizing.mp4)

## Chat preferences

| Before · light | After · light |
| --- | --- |
| ![Before Chat in light](before-Chat-light.png) | ![After Chat in light](after-Chat-light.png) |

| Before · dark | After · dark |
| --- | --- |
| ![Before Chat in dark](before-Chat-dark.png) | ![After Chat in dark](after-Chat-dark.png) |

## Image attachment

| Before · light | After · light |
| --- | --- |
| ![Before image in light](before-image-light.png) | ![After image in light](after-image-light.png) |

| Before · dark | After · dark |
| --- | --- |
| ![Before image in dark](before-image-dark.png) | ![After image in dark](after-image-dark.png) |

## Voice and transcription

| Before · light | After · light |
| --- | --- |
| ![Before Voice in light](before-Voice-light.png) | ![After Voice in light](after-Voice-light.png) |

| Before · dark | After · dark |
| --- | --- |
| ![Before Voice in dark](before-Voice-dark.png) | ![After Voice in dark](after-Voice-dark.png) |

## Shortcuts

| Before · light | After · light |
| --- | --- |
| ![Before Shortcuts in light](before-Shortcuts-light.png) | ![After Shortcuts in light](after-Shortcuts-light.png) |

| Before · dark | After · dark |
| --- | --- |
| ![Before Shortcuts in dark](before-Shortcuts-dark.png) | ![After Shortcuts in dark](after-Shortcuts-dark.png) |

## Voice settings at 800 px

| Before · light | After · light |
| --- | --- |
| ![Before voice-narrow in light](before-voice-narrow-light.png) | ![After voice-narrow in light](after-voice-narrow-light.png) |

| Before · dark | After · dark |
| --- | --- |
| ![Before voice-narrow in dark](before-voice-narrow-dark.png) | ![After voice-narrow in dark](after-voice-narrow-dark.png) |

## Files at 800 px

| Before · light | After · light |
| --- | --- |
| ![Before files-narrow in light](before-files-narrow-light.png) | ![After files-narrow in light](after-files-narrow-light.png) |

| Before · dark | After · dark |
| --- | --- |
| ![Before files-narrow in dark](before-files-narrow-dark.png) | ![After files-narrow in dark](after-files-narrow-dark.png) |

At 800 px the Files overlay covers part of the central draft in both versions. No change to this inherited layout is claimed. Live microphones, OS speech services, authenticated provider work, native Windows and Linux apps, and mobile devices were outside this visual run.

## Selection actions and restored drafts

On the isolated Mac app at `66e275ecfcb`, I selected three lines of synthetic TypeScript. **Ask in chat** opened the citation editor, **Quote** added the correct three lines to the draft, and **Comment** [opened the inline form](comment.png). I cancelled the comment. Nothing was sent. I also chose **Right to left**, typed English text, switched to another draft, and returned. The draft and paragraph both retained RTL. I restored **Automatic** afterward.

At `f7c6defbf3a` I repeated the small selection and quoted it, then selected a second file containing over 8,000 characters. It retained the line actions. Clicking **Quote** [added lines 1–110](large-quoted.png) to the draft.

| Light | Dark |
| --- | --- |
| ![Source toolbar in light](source-light.png) | ![Source toolbar in dark](source-dark.png) |
| ![Restored RTL draft in light](rtl-light.png) | ![Restored RTL draft in dark](rtl-dark.png) |

Editing live modules twice triggered a development reload error about SidebarProvider. A full reload restored the app. The clean reload and the file interactions above succeeded. Cross-window quote routing and grouped subagent disclosure were checked in browser tests. I did not use an authenticated conversation to exercise them.

## Final desktop check

At `f5a8401eda1` I opened the synthetic project on a fresh launch. In both themes I selected all three lines of summary.ts with the keyboard, then clicked **Quote**. Each click added one L1–L3 file excerpt. Neither the shared menu nor its fallback remained visible immediately after the click or after the editor settled. The screenshot pair in dark mode starts with the excerpt added in light mode. No messages were sent. The isolated app was stopped afterward.

| Selection | After Quote |
| --- | --- |
| ![Selected in light mode](final-light.png) | ![One excerpt in light mode](final-quoted-light.png) |
| ![Selected in dark mode](final-dark.png) | ![Second excerpt in dark mode](final-quoted-dark.png) |
