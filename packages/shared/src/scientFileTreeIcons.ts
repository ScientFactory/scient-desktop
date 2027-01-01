// Scient's additions to the shared file-tree icons: the podcast script icon.

export const SCIENT_FILE_ICON_SYMBOLS = `
  <!-- Lucide Podcast icon, ISC license. -->
  <symbol id="t3-file-icon-podcast" viewBox="0 0 24 24">
    <g fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M13 17a1 1 0 1 0-2 0l.5 4.5a0.5 0.5 0 0 0 1 0z" fill="currentColor" />
      <path d="M16.85 18.58a9 9 0 1 0-9.7 0M8 14a5 5 0 1 1 8 0" />
      <circle cx="12" cy="11" r="1" fill="currentColor" />
    </g>
  </symbol>`;

export const SCIENT_FILE_ICONS_BY_EXTENSION: Readonly<Record<string, string>> = {
  "podcast.md": "t3-file-icon-podcast",
};
