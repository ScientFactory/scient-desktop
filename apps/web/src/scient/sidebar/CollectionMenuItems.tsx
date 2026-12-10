import { T } from "gt-react";
import { AudioLinesIcon, LibraryIcon, PodcastIcon } from "lucide-react";
import { MenuItem } from "~/components/ui/menu";

export function CollectionMenuItems({
  onLibrary,
  onSessions,
  onPodcasts,
}: {
  onLibrary: (() => void) | undefined;
  onSessions?: (() => void) | undefined;
  onPodcasts: (() => void) | undefined;
}) {
  return (
    <>
      <MenuItem disabled={!onLibrary} onClick={onLibrary}>
        <LibraryIcon />
        <T>Library</T>
      </MenuItem>
      {onSessions && (
        <MenuItem onClick={onSessions}>
          <AudioLinesIcon />
          <T>Sessions</T>
        </MenuItem>
      )}
      <MenuItem disabled={!onPodcasts} onClick={() => onPodcasts?.()}>
        <PodcastIcon />
        <T>Podcasts</T>
      </MenuItem>
    </>
  );
}
