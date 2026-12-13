# Desktop check for #1360 (T3 through 807bfad2907)

Isolated Electron candidate from `b3a27a9` on macOS, with an empty synthetic
state root and a synthetic project folder named `פרויקט ניסוי`. No real
projects or accounts were opened, and no message was sent.

- **Labs** opens directly to its settings. T3's unstable-features warning does
  not appear (owner decision, 2026-12-13).
- **Command palette**: a Hebrew query finds the project; the action, project
  name and path read in order.
- **New thread**: the Hebrew project name reads in order in the breadcrumb and
  project picker; onboarding and the draft page load normally.

| Screen | Light | Dark |
| --- | --- | --- |
| Labs | ![Labs, light](after-labs-light.png) | ![Labs, dark](after-labs-dark.png) |
| Palette | ![Palette, light](after-palette-light.png) | ![Palette, dark](after-palette-dark.png) |
| New thread | ![New thread, light](after-draft-light.png) | ![New thread, dark](after-draft-dark.png) |
