# Scient Desktop visual review for #1385

I compared isolated macOS Electron builds at `668798a3d7b` and `69e3c3640bb`. I used a separate dev profile and masked device names. The Raw audio switch started off, stayed on while I changed pages and turned off again. I checked the effort shortcuts in Settings, opened Limits, switched to Spend, selected seven days and confirmed the choice survived closing and reopening Usage. No recording was sent and no reset was redeemed. I left account readings out of the screenshots here.

[Raw audio switch and navigation](voice.mp4) recorded during the first corrected build. I repeated the interaction on the integrated candidate.

| Screen | Before | After |
| --- | --- | --- |
| Voice and transcription, light | ![Before](before-voice-light.png) | ![After](after-voice-light.png) |
| Voice and transcription, dark | ![Before](before-voice-dark.png) | ![After](after-voice-dark.png) |
| Spend, light | ![Before](before-usage-light.png) | ![After](after-usage-light.png) |
| Spend, dark | ![Before](before-usage-dark.png) | ![After](after-usage-dark.png) |

## Effort shortcuts

![Light](after-shortcuts-light.png)
![Dark](after-shortcuts-dark.png)

## Mobile welcome artwork

[Light and dark animation preview](launch-preview.mp4) rendered from the shared motion function and bundled images. The two images below are the launch assets. The simulator and emulator inventory was empty, so the native transition remains unverified.

![Light](scient-light.png)
![Dark](scient-dark.png)

## After integrating #1219

I checked the isolated macOS Electron app at `73ea0f5f62d`. The composer kept its attachment, model, dictation and send controls. Voice & Transcription showed one Raw audio switch alongside the narration and recording settings. I switched Raw audio on, left the page, changed the theme and returned to confirm it stayed on. I then restored both settings. I cropped the captures to omit the account and machine panels and masked device names.

| Screen | Light | Dark |
| --- | --- | --- |
| Input | ![Raw audio off](input-light-panel.png) | ![Raw audio on after navigation](input-dark-panel.png) |
| Composer | ![New chat](composer-panel.png) | ![New chat in dark mode](composer-dark-panel.png) |
